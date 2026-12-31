import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  type ContainerBuilder,
  type Guild,
  type MessageActionRowComponentBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { messageLogsModes, type TicketMode, ticketModes } from '../../db/schema.js';
import { gateAgeText } from '../gate/cards.js';
import { missingBotPermissions } from '../install/permissions.js';
import {
  messageLogsChoiceNames,
  messageLogsLabels,
  type SettingsView,
  settingsSections,
} from '../settings/cards.js';
import {
  type LogRoute,
  type LogSettingsResult,
  messageLogCoverageText,
} from '../settings/log-settings.js';
import { buildSettingsView } from '../settings/view.js';
import { quickStartPanel, ticketModeText } from '../tickets/index.js';
import { accents, card, longCard } from '../ui/index.js';
import { appealsChannelTypes, ticketPanelChannelTypes } from './apply.js';
import {
  type AppealsDraft,
  encodeSetupId,
  type QuickDraft,
  type SetupGroup,
  type SetupOrigin,
  type SetupPage,
  setupPages,
  setupRoutes,
  type TicketsDraft,
} from './custom-ids.js';
import { type BotStanding, botStanding, permissionLines } from './preflight.js';
import { quickCard } from './quick.js';

export const setupNeedsManageServer = 'You need the Manage Server permission to use `/setup`.';
export const setupNeedsServer = 'Run `/setup` in a server where Tincazz is available.';

export interface SetupState {
  page: SetupPage;
  draft?: { route: LogRoute; channelId?: string };
  /** The quick page's choices; none: nothing chosen yet. */
  quick?: QuickDraft;
  /** The tickets page's quick start choices; none: nothing chosen yet. */
  tickets?: TicketsDraft;
  /** The moderation page's appeals choices; none: the current settings. */
  appeals?: AppealsDraft;
}

const logRoutes = {
  all: { label: 'All logs', description: 'Send all three logs to one channel' },
  mod: { label: 'Mod log', description: 'Staff actions, enforcement and optional message logs' },
  config: {
    label: 'Config log',
    description: 'Settings changes and warnings about features that cannot run',
  },
  economy: { label: 'Economy log', description: 'Coin adjustments, jackpots and economy notices' },
} satisfies Record<LogRoute, { label: string; description: string }>;

const ticketModeChoices = {
  thread: {
    label: 'Private threads in the panel channel',
    description: 'Each ticket is a private thread under the panel',
  },
  channel: {
    label: 'Private channels',
    description: 'Each ticket gets its own channel (needs Manage Channels)',
  },
} satisfies Record<TicketMode, { label: string; description: string }>;

/** Ticket problems the tickets page lists before pointing at `/settings show` for the rest. */
const ticketWarningsShown = 3;

const groups = settingsSections.filter(({ id }) => id !== 'logs');

const actionButton = (origin: SetupOrigin, page: SetupPage, label: string, style: ButtonStyle) =>
  new ButtonBuilder()
    .setCustomId(encodeSetupId(origin, { kind: 'page', page }))
    .setLabel(label)
    .setStyle(style);

function navigation(origin: SetupOrigin, page: Exclude<SetupPage, 'quick' | 'done'>) {
  const index = setupPages.indexOf(page);
  const row = new ActionRowBuilder<ButtonBuilder>();
  const back = setupPages[index - 1];
  const next = setupPages[index + 1];
  if (back) row.addComponents(actionButton(origin, back, 'Back', ButtonStyle.Secondary));
  if (next && next !== 'done') {
    row.addComponents(
      actionButton(
        origin,
        next,
        page === 'messages' ? 'Optional settings' : 'Next',
        ButtonStyle.Primary,
      ),
    );
  }
  if (page !== 'logs')
    row.addComponents(actionButton(origin, 'done', 'Finish', ButtonStyle.Secondary));
  return row;
}

function logsCard(
  view: SettingsView,
  origin: SetupOrigin,
  draft: SetupState['draft'],
  preflight: string[],
  notice?: LogSettingsResult,
) {
  const route = draft?.route ?? 'all';
  const channelId = draft?.channelId;
  const controls = new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(encodeSetupId(origin, { kind: 'channel', route }))
      .setPlaceholder('Choose a text or announcement channel')
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
  );
  const text = [
    '## Setup · 1. Logs',
    ...preflight,
    ...(['mod', 'config', 'economy'] as const).map((kind) => {
      const log = view.logs[kind];
      return `**${logRoutes[kind].label}:** ${log.channelId ? `<#${log.channelId}>` : 'not set'} — ${logRoutes[kind].description}${log.problem ? ` ⚠️ ${log.problem}` : ''}`;
    }),
    `**Join and leave log:** ${view.joinLogs ? 'on, in the mod log' : 'off'} — change it with \`/settings logs joins\``,
    'Choose all logs for one destination, or set each route separately. Choose a channel, then press the button to apply. Keep the mod log staff-only: case cards carry reasons.',
    '-# To turn off an existing route, use `/settings logs clear`.',
    ...(channelId
      ? [`**Selected:** ${logRoutes[route].label} → <#${channelId}> (press the button to apply).`]
      : []),
  ].join('\n');
  const body = card(
    notice && !notice.ok ? accents.error : accents.brand,
    text,
    ...(notice ? [notice.text] : []),
  );
  body.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(encodeSetupId(origin, { kind: 'route' }))
        .setPlaceholder('Choose which logs to set')
        .addOptions(
          setupRoutes.map((value) => ({ ...logRoutes[value], value, default: value === route })),
        ),
    ),
  );
  body.addActionRowComponents(controls);
  if (channelId) {
    body.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeSetupId(origin, { kind: 'apply', route, channelId }))
          .setLabel(
            `Set ${route === 'all' ? 'all logs' : logRoutes[route].label.toLowerCase()} to this channel`,
          )
          .setStyle(ButtonStyle.Primary),
      ),
    );
  }
  return body;
}

function messagesCard(view: SettingsView, origin: SetupOrigin, notice?: LogSettingsResult) {
  const mode = view.messageLogsMode;
  const coverage =
    mode === 'off' || notice?.ok
      ? ''
      : messageLogCoverageText(view.logs.mod.channelId, view.moderation.coverage);
  return card(
    notice && !notice.ok ? accents.error : accents.brand,
    [
      '## Setup · 2. Message logging',
      `**Current mode:** ${messageLogsLabels[mode]}.${coverage}`,
      'Choose a mode to apply it, or skip this step. Message logs go only to the mod log. Tincazz skips channels if mod log readers cannot already view the source and read its history. Keep the mod log staff-only.',
    ].join('\n'),
    ...(notice ? [notice.text] : []),
  ).addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(encodeSetupId(origin, { kind: 'mode' }))
        .setPlaceholder('Choose a message logging mode to apply')
        .addOptions(
          messageLogsModes.map((value) => ({
            label: messageLogsChoiceNames[value],
            value,
            default: value === mode,
          })),
        ),
    ),
  );
}

interface SetupDetail {
  description: string;
  state?: string;
  command?: string;
  warnings?: (string | undefined)[];
}

/**
 * What each optional page says about a feature, keyed by the command of its `/settings show` line
 * (`settingsSections`); `test/setup-cards.test.ts` checks every line has one.
 */
export function groupDetails(view: SettingsView, group: SetupGroup): Record<string, SetupDetail> {
  const missing = view.moderation.missingPermissions;
  const roles = missing?.some(({ name }) => name === 'Manage Roles');
  const bans = missing?.some(({ name }) => name === 'Ban Members');
  const audit = missing?.some(({ name }) => name === 'View Audit Log');
  switch (group) {
    case 'moderation':
      return {
        '/settings logs messages': {
          description:
            'Log deleted messages, and optionally edits with their text, in the mod log. The Message logging page sets it.',
        },
        '/settings logs joins': {
          description:
            'Log who joins (account age, earlier cases) and who leaves in the mod log, with one summary for a burst.',
          warnings: [
            view.joinLogs && !view.logs.mod.channelId
              ? 'No mod log is set, so nothing is posted'
              : undefined,
            view.joinLogs && audit
              ? 'Without **View Audit Log**, kicks and bans made outside the bot show as leaves'
              : undefined,
          ],
        },
        '/settings moderation dm': {
          description: 'Choose whether punished members get a DM and see the reason.',
        },
        '/settings appeals set': {
          description:
            'Let banned members appeal their bans from a DM, in a staff-only channel. Choose it below, or use',
          warnings: [
            bans
              ? '**Ban Members** is needed to check bans, so no appeal gets through without it'
              : undefined,
            view.moderation.appeals.problem,
            view.moderation.appeals.pingProblem
              ? `Ping role <@&${view.moderation.appeals.pingRoleId}>: ${view.moderation.appeals.pingProblem}`
              : undefined,
          ],
        },
        '/settings escalation add': {
          description: 'Apply an action when a member reaches a configured warning count.',
        },
      };
    case 'protection':
      return {
        '/settings honeypot set': {
          description:
            'Softban members who post in a trap channel and delete their last hour of messages.',
          warnings: [
            bans ? '**Ban Members** is needed to softban' : undefined,
            view.honeypot.problem,
          ],
        },
        '/settings gate set': {
          description:
            'Give a role from a Verify panel. You still set channel permissions in Discord.',
          state:
            view.gate.channelId && view.gate.roleId
              ? `<#${view.gate.channelId}> gives <@&${view.gate.roleId}>`
              : 'off',
          warnings: [
            roles ? '**Manage Roles** is needed to give the verification role' : undefined,
            view.gate.problem,
          ],
        },
        '/antinuke enable': {
          description:
            'Watch for destructive staff actions and optionally quarantine the actor. Owner or highest-role administrators only.',
          command: '`/antinuke enable` or `/antinuke status`',
          warnings: view.antinuke.settings.enabled
            ? view.antinuke.problems
            : [
                audit
                  ? '**View Audit Log** is needed to detect actions outside Tincazz'
                  : undefined,
                roles ? '**Manage Roles** is needed to quarantine' : undefined,
              ],
        },
      };
    case 'members': {
      const { member, bot } = view.autoRoles;
      return {
        '/settings autorole add': {
          description: 'Give roles when people or bots join.',
          warnings: [
            roles
              ? '**Manage Roles** is needed to assign roles'
              : [...member, ...bot].find(({ problem }) => problem)?.problem,
          ],
        },
        '/settings alwaysrole add': {
          description: 'Give roles to current and future members and restore them if removed.',
          warnings: [
            roles
              ? '**Manage Roles** is needed to give and restore roles'
              : view.alwaysRoles.find(({ problem }) => problem)?.problem,
          ],
        },
        '/rolepanels panel create': {
          description:
            'Post a panel members pick their own roles from, any number or one at a time.',
          command: '`/rolepanels panel create`, then `role add`',
          warnings: [
            roles
              ? '**Manage Roles** is needed to give the roles members pick'
              : view.rolePanels.find(({ problem }) => problem)?.problem,
          ],
        },
      };
    }
    case 'community':
      return {
        '/settings prefix set': {
          description: 'Change what prefix commands start with here. Slash commands stay the same.',
          command: '`/settings prefix set` or `/settings prefix clear`',
        },
        '/settings jackpot set': {
          description: 'Award a role to Gamba jackpot winners.',
          warnings: [
            roles ? '**Manage Roles** is needed to award the role' : view.jackpotRole.problem,
          ],
        },
        '/settings shop add': {
          description: 'Sell roles for coins in `/shop`, for good or for a limited time.',
          command: '`/settings shop add` or `/settings shop remove`',
          warnings: [
            roles
              ? '**Manage Roles** is needed to give the roles and take them back'
              : view.shopRoles.find(({ problem }) => problem)?.problem,
          ],
        },
        '/settings games add': {
          description: 'Restrict which channels can play the bot’s games.',
          command: '`/settings games add` or `/settings games reset`',
        },
        '/settings aichat set': {
          description:
            'Answer questions when someone @-mentions the bot or uses `/explain`. Limit it to channels, or give it instructions or a role it always answers.',
          command: '`/settings aichat set`, then `add`, `prompt` or `bypass`',
          warnings: [
            view.aiChat.available ? undefined : 'This bot has no API key, so AI chat never answers',
            view.aiChat.bypassRole?.problem
              ? `Bypass role <@&${view.aiChat.bypassRole.roleId}>: ${view.aiChat.bypassRole.problem}`
              : undefined,
          ],
        },
        '/settings halloffame set': {
          description:
            'Showcase messages that get enough reactions. Allow the channels or categories to copy from: nothing is posted until at least one is allowed.',
          command: '`/settings halloffame set`, then `allow`',
          warnings: [
            view.hallOfFame.problem,
            view.hallOfFame.channelId && view.hallOfFame.allowed.length === 0
              ? 'No channel is allowed, so nothing is posted: use `/settings halloffame allow`'
              : undefined,
          ],
        },
        '/settings giveaways set': {
          description:
            'Let a role host giveaways without Manage Messages, ping a role for new giveaways, DM winners, give a loyalty bonus, or block members and roles from every giveaway.',
          command: '`/settings giveaways set`, then `block` or `blocked`',
          warnings: [
            view.giveaways.managerProblem
              ? `Manager role <@&${view.giveaways.managerRoleId}>: ${view.giveaways.managerProblem}`
              : undefined,
            view.giveaways.pingProblem
              ? `Ping role <@&${view.giveaways.pingRoleId}>: ${view.giveaways.pingProblem}`
              : undefined,
          ],
        },
      };
    case 'tickets': {
      const { panels, problems, missingPermissions = [] } = view.tickets;
      if (panels.length === 0) {
        return {
          '/tickets setup': {
            description:
              'Let members open private tickets with your staff from a panel. Create one below, or use',
            warnings: [
              missingPermissions.length > 0
                ? `I'm missing ${missingPermissions.map((name) => `**${name}**`).join(', ')} at server level. Tickets need ${missingPermissions.length === 1 ? 'it' : 'them'} where they open: grant ${missingPermissions.length === 1 ? 'it' : 'them'} to my role or in those channels`
                : undefined,
            ],
          },
        };
      }
      const more = problems.length - ticketWarningsShown;
      return {
        '/tickets setup': {
          description:
            'Members open private tickets with your staff from your panels. `/tickets` changes them;',
          command: '`/tickets panel list` shows each one',
          warnings: [
            ...problems.slice(0, ticketWarningsShown),
            more > 0
              ? `And ${more} more ticket problem${more === 1 ? '' : 's'} in \`/settings show\``
              : undefined,
          ],
        },
      };
    }
  }
}

interface PageControls {
  /** What the controls do, closing the page's text. */
  text: string[];
  rows: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

const row = (component: MessageActionRowComponentBuilder) =>
  new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(component);

/** The tickets page while the server has no panel: its channel, staff role and mode, then create. */
function ticketsQuickStart(
  guild: Guild,
  origin: SetupOrigin,
  draft: TicketsDraft = { mode: 'thread' },
): PageControls {
  const text = [
    '**Create a ticket panel:** choose the channel members open tickets from and the staff role that handles them, then press **Create ticket panel**.',
    `-# It posts a **${quickStartPanel.title}** panel with one **${quickStartPanel.label}** button. \`/tickets\` changes everything later.`,
  ];
  const channel = new ChannelSelectMenuBuilder()
    .setCustomId(encodeSetupId(origin, { kind: 'tkPanel', draft }))
    .setPlaceholder('Choose the channel for the panel')
    .setChannelTypes(...ticketPanelChannelTypes);
  // Selects show the choices still in the server; the text below names them too.
  if (draft.channelId && guild.channels.cache.has(draft.channelId)) {
    channel.setDefaultChannels(draft.channelId);
  }
  const role = new RoleSelectMenuBuilder()
    .setCustomId(encodeSetupId(origin, { kind: 'tkStaff', draft }))
    .setPlaceholder('Choose the staff role that handles tickets');
  if (draft.roleId && guild.roles.cache.has(draft.roleId)) role.setDefaultRoles(draft.roleId);
  const mode = new StringSelectMenuBuilder()
    .setCustomId(encodeSetupId(origin, { kind: 'tkMode', draft }))
    .setPlaceholder('Choose where tickets open')
    .addOptions(
      ticketModes.map((value) => ({
        ...ticketModeChoices[value],
        value,
        default: value === draft.mode,
      })),
    );
  const rows = [row(channel), row(role), row(mode)];
  const { channelId, roleId } = draft;
  if (channelId && roleId) {
    text.push(
      `**Selected:** a panel in <#${channelId}>, handled by <@&${roleId}>, opening ${ticketModeText[draft.mode]}.`,
    );
    rows.push(
      row(
        new ButtonBuilder()
          .setCustomId(
            encodeSetupId(origin, {
              kind: 'tkCreate',
              draft: { mode: draft.mode, channelId, roleId },
            }),
          )
          .setLabel('Create ticket panel')
          .setStyle(ButtonStyle.Primary),
      ),
    );
  }
  return { text, rows };
}

/** The moderation page's ban appeals: a staff-only channel and an optional ping role, then apply. */
function appealsControls(
  view: SettingsView,
  guild: Guild,
  origin: SetupOrigin,
  chosen: AppealsDraft | undefined,
): PageControls {
  const current = view.moderation.appeals;
  // Until something is chosen, the selects start from the current settings still in the server.
  const draft: AppealsDraft = chosen ?? {
    ...(current.channelId && guild.channels.cache.has(current.channelId)
      ? { channelId: current.channelId }
      : {}),
    ...(current.pingRoleId && guild.roles.cache.has(current.pingRoleId)
      ? { roleId: current.pingRoleId }
      : {}),
  };
  const text = [
    current.channelId
      ? '**Change ban appeals:** choose another channel or ping role, then press **Update appeals**. `/settings appeals clear` turns them off.'
      : '**Turn on ban appeals:** choose a staff-only channel and, if you like, a role to ping for each new appeal, then press **Turn on appeals**.',
  ];
  const channel = new ChannelSelectMenuBuilder()
    .setCustomId(encodeSetupId(origin, { kind: 'apChannel', draft }))
    .setPlaceholder('Choose a staff-only channel for appeals')
    .setChannelTypes(...appealsChannelTypes);
  if (draft.channelId && guild.channels.cache.has(draft.channelId)) {
    channel.setDefaultChannels(draft.channelId);
  }
  const role = new RoleSelectMenuBuilder()
    .setCustomId(encodeSetupId(origin, { kind: 'apPing', draft }))
    .setPlaceholder('Optional: a role to ping for each new appeal')
    .setMinValues(0)
    .setMaxValues(1);
  if (draft.roleId && guild.roles.cache.has(draft.roleId)) role.setDefaultRoles(draft.roleId);
  const rows = [row(channel), row(role)];
  const { channelId, roleId } = draft;
  if (channelId && (channelId !== current.channelId || roleId !== current.pingRoleId)) {
    text.push(
      `**Selected:** appeals in <#${channelId}>, pinging ${roleId ? `<@&${roleId}>` : 'nobody'}.`,
    );
    rows.push(
      row(
        new ButtonBuilder()
          .setCustomId(encodeSetupId(origin, { kind: 'apApply', draft: { ...draft, channelId } }))
          .setLabel(current.channelId ? 'Update appeals' : 'Turn on appeals')
          .setStyle(ButtonStyle.Primary),
      ),
    );
  }
  return { text, rows };
}

function featureLine(name: string, state: string, command: string, detail: SetupDetail) {
  return [
    `**${name}:** ${detail.state ?? state}`,
    `-# ${detail.description} ${detail.command ?? `\`${command}\``}`,
    ...(detail.warnings ?? []).flatMap((warning) => (warning ? [`-# ⚠️ ${warning}`] : [])),
  ];
}

function optionalCard(
  view: SettingsView,
  guild: Guild,
  origin: SetupOrigin,
  group: SetupGroup,
  state: SetupState,
  notice?: LogSettingsResult,
) {
  const spec = groups.find(({ id }) => id === group);
  const details = groupDetails(view, group);
  const text = [
    `## Setup · ${spec?.label}`,
    'Optional. Use the command next to anything you want to configure. Open `/settings show` for more detail.',
  ];
  const missing = view.moderation.missingPermissions;
  for (const { name, state, command } of spec?.features(view) ?? []) {
    const detail = details[command];
    text.push(
      ...(detail
        ? featureLine(name, state, command, detail)
        : [`**${name}:** ${state}`, `-# \`${command}\``]),
    );
    if (command === '/settings gate set') {
      text.push(
        ...featureLine('Account age', gateAgeText(view.gate), '/settings gate age', {
          description: 'Kick young accounts when they join or stop them at the Verify button.',
          warnings: [
            view.gate.kickProblem ??
              (missing?.some(({ name }) => name === 'Kick Members')
                ? '**Kick Members** is needed for the kick option'
                : undefined),
          ],
        }),
      );
    }
  }
  if (group === 'moderation') {
    const pending = view.moderation.timedBans;
    text.push(
      ...featureLine(
        'Timed bans',
        pending ? `${pending.toLocaleString('en-US')} waiting to be lifted` : 'none waiting',
        '/ban duration',
        {
          description: 'Ban until a specified time; Tincazz lifts the ban when due.',
          warnings: [
            missing?.some(({ name }) => name === 'Ban Members')
              ? '**Ban Members** is needed to ban and lift timed bans'
              : undefined,
          ],
        },
      ),
    );
    const serverBlockers = missing?.flatMap(({ name, blocks }) => {
      if (name === 'Manage Messages' || name === 'Manage Channels') return [];
      return [
        `-# ⚠️ **${name}** blocks ${name === 'Manage Roles' ? 'auto-roles, always-roles and the jackpot role' : blocks}.`,
      ];
    });
    if (serverBlockers?.length)
      text.push('**Missing server-level bot permissions:**', ...serverBlockers);
    text.push(
      '**Channel moderation:** check the bot’s effective permissions in the target channel; channel overrides can grant or deny them.',
      '-# `/purge` needs **View Channel**, **Read Message History** and **Manage Messages**.',
      '-# `/slowmode` needs **View Channel** and **Manage Channels**.',
      '-# `/lock` and `/unlock` need **View Channel** and **Manage Roles**.',
    );
  }
  if (!missing) text.push("-# ⚠️ I couldn't read my own permissions in this server.");
  const controls =
    group === 'tickets' && view.tickets.panels.length === 0
      ? ticketsQuickStart(guild, origin, state.tickets)
      : group === 'moderation'
        ? appealsControls(view, guild, origin, state.appeals)
        : undefined;
  if (controls) text.push(...controls.text);
  const body = card(
    notice && !notice.ok ? accents.error : accents.brand,
    text.join('\n'),
    ...(notice ? [notice.text] : []),
  );
  for (const controlRow of controls?.rows ?? []) body.addActionRowComponents(controlRow);
  return body.addActionRowComponents(
    row(
      new StringSelectMenuBuilder()
        .setCustomId(encodeSetupId(origin, { kind: 'group' }))
        .setPlaceholder('Jump to another optional group')
        .addOptions(
          groups.map(({ id, label, description }) => ({
            value: id,
            label,
            description,
            default: id === group,
          })),
        ),
    ),
  );
}

/** Problems the finish page lists before pointing at `/settings show` for the rest. */
const finishProblemsShown = 5;

/** The last page: what is on, what still needs attention and what to do next. */
function finishCard(view: SettingsView, { permissions }: BotStanding) {
  const features = settingsSections.flatMap((section) => section.features(view));
  const on = features.filter((feature) => feature.on);
  const off = features.filter((feature) => !feature.on);
  const missing = permissions ? missingBotPermissions(permissions) : [];
  const attention = [
    ...(permissions ? [] : ["I couldn't read my own permissions in this server"]),
    ...(missing.length > 0
      ? [
          `Missing bot permissions: ${missing.map(({ name }) => `**${name}**`).join(', ')}. **More options** in \`/setup\` shows what they block`,
        ]
      : []),
    ...settingsSections.flatMap((section) => section.problems(view)),
  ];
  const lines = [
    '## Setup complete',
    "### What's on",
    ...(on.length > 0 ? on.map(({ name, state }) => `🟢 **${name}:** ${state}`) : ['Nothing yet.']),
  ];
  if (attention.length > 0) {
    lines.push(
      '### Needs attention',
      ...attention.slice(0, finishProblemsShown).map((problem) => `⚠️ ${problem}`),
    );
    if (attention.length > finishProblemsShown) {
      lines.push(`-# And ${attention.length - finishProblemsShown} more in \`/settings show\`.`);
    }
  }
  lines.push('### Next steps');
  if (off.length > 0) {
    lines.push(
      `**Not set up yet:** ${off.map(({ name }) => name).join(', ')}. Each \`/setup\` page names the command that sets it up.`,
    );
  }
  lines.push(
    'Run `/setup` again any time to review or change your choices. `/settings show` lists every setting, and `/help` every command.',
  );
  return longCard(attention.length > 0 ? accents.gold : accents.brand, lines.join('\n'));
}

/** The one private setup card, assembled from the server's current settings. */
export function setupCard(
  db: Db,
  guild: Guild,
  origin: SetupOrigin,
  state: SetupState,
  notice?: LogSettingsResult,
): ContainerBuilder {
  const { page, draft } = state;
  const view = buildSettingsView(db, guild, guild.id, {
    // The finish page lists the same problems as `/settings show`.
    includeCoverage: page === 'done' || (page === 'messages' && !notice?.ok),
  });
  // Bot permissions and role position are read again on every render.
  const standing = botStanding(guild, guild.members.me);
  if (page === 'done') return finishCard(view, standing);
  if (page === 'quick') return quickCard(view, guild, origin, standing, state.quick, notice);
  const body =
    page === 'logs'
      ? logsCard(
          view,
          origin,
          draft,
          permissionLines(standing, guild.client.application.id),
          notice,
        )
      : page === 'messages'
        ? messagesCard(view, origin, notice)
        : optionalCard(view, guild, origin, page, state, notice);
  return body.addActionRowComponents(navigation(origin, page));
}
