import { ChannelType } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  antinukePermissions,
  antinukeProblems,
  permissionNames,
} from '../src/features/antinuke/index.js';
import { hallChannelProblem } from '../src/features/halloffame/index.js';
import { honeypotChannelProblem, honeypotRenameProblem } from '../src/features/honeypot/index.js';
import { missingModerationPermissions } from '../src/features/moderation/permissions.js';
import {
  decodeSettingsSection,
  encodeSettingsSectionId,
  isSettingsSectionId,
  logChannelProblem,
  type SettingsView,
  settingsCard,
  settingsOverviewText,
  settingsSectionIds,
  settingsSectionText,
} from '../src/features/settings/index.js';
import { shopRoles } from '../src/features/shop/config.js';

const id = (n: number) => String(n).padStart(20, '9');
const ids = (count: number, from: number) => Array.from({ length: count }, (_, i) => id(from + i));

const channel = {
  id: id(1),
  type: ChannelType.GuildText,
  isSendable: () => true,
  permissionsFor: () => null,
} as never;
const me = { permissions: { has: () => false } } as never;

const roleProblems = [
  "That role has moderator permissions, so it can't be an auto-role.",
  'That role has moderator permissions',
  'That role is at or above my highest role.',
  'That role is managed by an integration.',
  'I need the Manage Roles permission.',
  "`@everyone` can't be assigned.",
  'role no longer exists',
];

/** The longest kind of ticket problem: a long escaped label and five unpingable staff roles. */
const ticketProblem = (i: number) =>
  `Ticket type **${'\\_'.repeat(80)}**: I can't ping ${ids(5, 2000 + i * 5)
    .map((roleId) => `<@&${roleId}>`)
    .join(
      ', ',
    )}, so new tickets don't notify them. Let anyone mention the role, or turn pings off · \`/tickets category edit\``;

/** Every panel and ticket type a server can have, each with its most staff roles. */
const ticketsWorstCase = (): SettingsView['tickets'] => ({
  panels: Array.from({ length: 10 }, (_, panel) => ({
    title: '*'.repeat(80),
    channelId: id(800 + panel),
    style: 'menu' as const,
    types: Array.from({ length: 25 }, (_, type) => ({
      label: '_'.repeat(80),
      mode: type % 2 === 0 ? ('thread' as const) : ('channel' as const),
      staffRoleIds: ids(5, 1000 + panel * 125 + type * 5),
      questions: 5,
    })),
  })),
  transcriptChannelId: id(6),
  maxOpen: 10,
  autoCloseHours: 720,
  open: Number.MAX_SAFE_INTEGER,
  problems: Array.from({ length: 511 }, (_, i) => ticketProblem(i)),
  missingPermissions: ['Create Private Threads', 'Manage Threads', 'Manage Channels'],
});

function worstCase(problemFor: (index: number) => string): SettingsView {
  const roles = (from: number) =>
    ids(10, from).map((roleId, i) => ({ roleId, problem: problemFor(i) }));
  const log = { channelId: id(1), problem: logChannelProblem(channel, me) };
  return {
    autoRoles: { member: roles(100), bot: roles(200) },
    alwaysRoles: roles(300),
    logs: { economy: log, mod: log, config: log },
    messageLogsMode: 'content',
    joinLogs: true,
    gameChannels: ids(25, 400),
    aiChat: {
      enabled: true,
      channels: ids(25, 700),
      channelContext: true,
      serverInfo: true,
      promptLength: 4000,
      available: false,
      bypassRole: { roleId: id(2), problem: 'role no longer exists' },
    },
    honeypot: {
      channelId: id(1),
      kicks: Number.MAX_SAFE_INTEGER,
      lastCaughtAt: 8_640_000_000_000_000,
      rotation: 'weekly',
      problem: honeypotChannelProblem(channel, me),
      renameProblem: honeypotRenameProblem(channel, me),
      reachGaps: ['View Channel', 'Send Messages', 'Attach Files'],
    },
    jackpotRole: { roleId: id(2), problem: roleProblems[0] },
    shopRoles: Array.from({ length: shopRoles.maxItems }, (_, i) => ({
      roleId: id(i),
      price: shopRoles.maxPrice,
      durationMs: shopRoles.maxDurationMs,
      problem: roleProblems[0],
    })),
    prefix: { custom: '[{]^!', default: '?????' },
    antinuke: {
      settings: { enabled: true, threshold: 50, windowSeconds: 600, mode: 'quarantine' },
      problems: antinukeProblems(
        { enabled: true, threshold: 50, windowSeconds: 600, mode: 'quarantine' },
        {
          known: true,
          viewAuditLog: false,
          manageRoles: false,
          above: [],
          managed: [],
          everyone: permissionNames(antinukePermissions),
        },
      ).concat(Array.from({ length: 2 }, () => 'x'.repeat(10))),
      trusted: 25,
      quarantined: Number.MAX_SAFE_INTEGER,
    },
    gate: {
      channelId: id(1),
      roleId: id(2),
      minAgeDays: 365,
      ageAction: 'kick',
      problem: roleProblems[0],
      kickProblem: "I can't kick young accounts without **Kick Members**",
    },
    hallOfFame: {
      channelId: id(1),
      threshold: 50,
      allowed: ids(50, 500),
      problem: hallChannelProblem(channel, me),
    },
    giveaways: {
      managerRoleId: id(8),
      managerProblem: 'role no longer exists',
      pingRoleId: id(9),
      pingProblem:
        "it can't be mentioned, so giveaways don't ping it: turn on **Allow anyone to @mention this role** in its settings",
      dmWinners: true,
      loyalty: true,
      blockedUsers: 50,
      blockedRoleIds: ids(25, 900),
    },
    moderation: {
      dm: { notify: true, includeReason: false },
      coverage: {
        checked: 500,
        passing: 0,
        whyNone: `<@&${id(3)}> can see the mod log channel but can't read <#${id(4)}> on its own. ${'x'.repeat(300)}`,
      },
      missingPermissions: missingModerationPermissions({ has: () => false }),
      timedBans: Number.MAX_SAFE_INTEGER,
      appeals: {
        channelId: id(5),
        open: Number.MAX_SAFE_INTEGER,
        problem: `Everyone can read <#${id(5)}>. ${'x'.repeat(200)}`,
        pingRoleId: id(7),
        pingProblem:
          "it can't be mentioned, so new appeals don't ping it: turn on **Allow anyone to @mention this role** in its settings",
      },
      escalation: Array.from({ length: 10 }, (_, i) => ({
        warnings: 2 + i,
        action: 'ban' as const,
        durationMs: 365 * 86_400_000,
      })),
    },
    rolePanels: Array.from({ length: 10 }, (_, i) => ({
      title: '*'.repeat(80),
      channelId: id(960 + i),
      mode: 'any' as const,
      roles: 25,
      problem: `25 of its roles can't be given: see \`/rolepanels panel list\``,
    })),
    tickets: ticketsWorstCase(),
  };
}

function emptyView(): SettingsView {
  const unset = {};
  return {
    autoRoles: { member: [], bot: [] },
    alwaysRoles: [],
    rolePanels: [],
    logs: { economy: unset, mod: unset, config: unset },
    messageLogsMode: 'off',
    joinLogs: false,
    gameChannels: undefined,
    aiChat: {
      enabled: false,
      channels: [],
      channelContext: false,
      serverInfo: false,
      promptLength: 0,
      available: false,
    },
    honeypot: { kicks: 0, rotation: 'off' },
    gate: { minAgeDays: 0, ageAction: 'kick' },
    jackpotRole: {},
    shopRoles: [],
    prefix: { default: '?' },
    antinuke: {
      settings: { enabled: false, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
      problems: [],
      trusted: 0,
      quarantined: 0,
    },
    hallOfFame: { threshold: 5, allowed: [] },
    giveaways: { dmWinners: false, loyalty: false, blockedUsers: 0, blockedRoleIds: [] },
    moderation: {
      dm: { notify: true, includeReason: true },
      missingPermissions: [],
      timedBans: 0,
      appeals: { open: 0 },
      escalation: [],
    },
    tickets: { panels: [], maxOpen: 1, open: 0, problems: [], missingPermissions: [] },
  };
}

const sections = settingsSectionIds.filter((section) => section !== 'overview');
const content = (view: SettingsView) =>
  sections.map((section) => settingsSectionText(view, section)).join('\n');

describe('settings sections length', () => {
  it.each([
    ['the same longest warning', () => roleProblems[0] as string],
    ['every kind of warning', (i: number) => roleProblems[i % roleProblems.length] as string],
  ])(
    'fits each section and the overview in a message with every list full and %s',
    (_name, problemFor) => {
      const view = worstCase(problemFor);
      for (const section of sections) {
        expect(settingsSectionText(view, section).length, section).toBeLessThanOrEqual(4000);
      }
      expect(settingsOverviewText(view).length).toBeLessThanOrEqual(4000);
      const text = content(view);
      // Every role and every distinct warning is still there.
      for (const roleId of [...ids(10, 100), ...ids(10, 200), ...ids(10, 300), id(2)]) {
        expect(text).toContain(`<@&${roleId}>`);
      }
      const entries = [...view.alwaysRoles, ...view.autoRoles.member, view.jackpotRole];
      for (const { problem } of entries) expect(text).toContain(problem);
      for (const problem of [
        view.logs.mod.problem,
        view.honeypot.problem,
        view.honeypot.renameProblem,
        view.hallOfFame.problem,
        view.giveaways.managerProblem,
        view.giveaways.pingProblem,
      ]) {
        expect(text).toContain(problem);
      }
      const blockedShown = view.giveaways.blockedRoleIds.filter((r) =>
        text.includes(`<@&${r}>`),
      ).length;
      if (blockedShown < 25) expect(text).toContain(`and ${25 - blockedShown} more`);
      expect(text).toContain('50 members');
      for (const { name } of view.moderation.missingPermissions ?? []) expect(text).toContain(name);
      expect(text).toContain('**Honeypot name:** a new one from the list, weekly');
      expect(text).toContain(
        '`@everyone` lacks View Channel, Send Messages and Attach Files there',
      );
      // Shortened channel lists say how many are left out.
      for (const [from, total] of [
        [400, 25],
        [500, 50],
        [700, 25],
      ] as const) {
        const shown = ids(total, from).filter((c) => text.includes(`<#${c}>`)).length;
        if (shown < total) expect(text).toContain(`and ${total - shown} more`);
      }
    },
  );

  it('keeps the most ticket panels and problems it can, saying how many it leaves out', () => {
    const view = worstCase(() => roleProblems[0] as string);
    const text = settingsSectionText(view, 'tickets');
    expect(text.length).toBeLessThanOrEqual(4000);
    const { panels, problems } = view.tickets;
    const panelsShown = panels.filter(({ channelId }) => text.includes(`<#${channelId}>`)).length;
    if (panelsShown < panels.length) {
      expect(text).toContain(`And ${panels.length - panelsShown} more panels.`);
    }
    const problemsShown = problems.filter((problem) => text.includes(problem)).length;
    expect(problemsShown).toBeGreaterThanOrEqual(3);
    expect(text).toContain(`And ${problems.length - problemsShown} more problems.`);
    // The ticket settings under the panels always fit.
    expect(text).toContain(`**Transcripts:** <#${id(6)}>`);
    expect(text).toContain('**Open tickets per member:** 10');
    expect(text).toContain('**Auto-close:** after 720 hours without a message');
    expect(text).toContain('**Ticket types:** 250 ticket types: 130 in private threads');
  });

  it('states a repeated warning once when it has to compact', () => {
    const problem = roleProblems[0] as string;
    const view = worstCase(() => problem);
    expect(settingsSectionText(view, 'members').split(problem)).toHaveLength(2);
  });

  it('keeps the whole card, menu included, within the limit', () => {
    for (const section of settingsSectionIds) {
      const json = settingsCard(
        worstCase(() => roleProblems[0] as string),
        section,
      ).toJSON();
      const texts = json.components.flatMap((c) => ('content' in c ? [c.content] : []));
      expect(texts.join('').length).toBeLessThanOrEqual(4000);
    }
  });
});

describe('settings overview', () => {
  it('points an unconfigured server at the log channels first', () => {
    const text = settingsOverviewText(emptyView());
    expect(text).toContain('**Start here:** run `/settings logs set type:all`');
    expect(text).not.toContain('Needs attention');
  });

  it('lists problems first, then one line per feature naming its command', () => {
    const view = worstCase(() => roleProblems[0] as string);
    const text = settingsOverviewText(view);
    expect(text.indexOf('Needs attention')).toBeLessThan(text.indexOf('### Features'));
    expect(text).not.toContain('Start here');
    const features = text.slice(text.indexOf('### Features')).split('\n').slice(1, -1);
    expect(features.length).toBeGreaterThanOrEqual(9);
    for (const line of features)
      expect(line).toMatch(
        /^(🟢|⚪) \*\*[^*]+:\*\* .+ · `\/(settings|antinuke|tickets|rolepanels) /u,
      );
  });

  it('sums up what the Hall of Fame skips in one line that links its guide', () => {
    const text = settingsSectionText(emptyView(), 'community');
    const notes = text.split('\n').filter((line) => line.includes('Hall of Fame skips'));
    expect(notes).toEqual([
      '-# What the Hall of Fame skips and why: [the Hall of Fame guide](https://github.com/cazzwastaken/tincazz/blob/main/docs/halloffame.md).',
    ]);
    expect(text).not.toContain('private threads');
  });

  it('flags paused games', () => {
    const view = emptyView();
    view.gameChannels = [];
    expect(settingsOverviewText(view)).toContain('Games are paused');
  });

  it('names the command next to every value in a section', () => {
    const view = worstCase(() => roleProblems[0] as string);
    for (const section of sections) {
      // Tickets are set up with their own command.
      const command = section === 'tickets' ? '`/tickets ' : '`/settings ';
      expect(settingsSectionText(view, section), section).toContain(command);
    }
  });

  it('lists each ticket panel with its ticket types and settings, problems first', () => {
    const view = emptyView();
    expect(settingsOverviewText(view)).toContain('⚪ **Tickets:** off · `/tickets setup`');
    expect(settingsSectionText(view, 'tickets')).toContain('**Tickets:** off · `/tickets setup`');
    view.tickets = {
      panels: [
        {
          title: 'Support *desk*',
          channelId: '80',
          style: 'buttons',
          types: [
            { label: 'Open a ticket', mode: 'thread', staffRoleIds: ['81', '82'], questions: 2 },
            { label: 'Report', mode: 'channel', staffRoleIds: [], questions: 0 },
          ],
        },
      ],
      transcriptChannelId: '83',
      maxOpen: 2,
      autoCloseHours: 48,
      open: 4,
      problems: [
        'Ticket type **Report** has no staff role, so only Manage Server members can handle it · `/tickets category role-add`',
      ],
    };
    const overview = settingsOverviewText(view);
    expect(overview).toContain(
      '🟢 **Tickets:** 1 panel, 2 ticket types, 4 open · `/tickets setup`',
    );
    expect(overview).toContain('⚠️ Ticket type **Report** has no staff role');
    // A panel is set up, so the server is no longer pointed at the log channels first.
    expect(overview).not.toContain('Start here');
    const text = settingsSectionText(view, 'tickets');
    expect(text.indexOf('⚠️ Ticket type **Report**')).toBeLessThan(text.indexOf('**Panel'));
    expect(text).toContain(
      '**Panel Support \\*desk\\*:** <#80> · buttons · 2 ticket types · `/tickets panel edit`',
    );
    expect(text).toContain('- **Open a ticket:** private threads · <@&81>, <@&82> · 2 questions');
    expect(text).toContain('- **Report:** private channels · no staff role · no form');
    expect(text).toContain('**Transcripts:** <#83> · `/tickets config transcripts`');
    expect(text).toContain('**Open tickets per member:** 2 · `/tickets config limit`');
    expect(text).toContain(
      '**Auto-close:** after 48 hours without a message · `/tickets config autoclose`',
    );
    expect(text).toContain('**Open tickets:** 4');
    expect(text).not.toContain('**Tickets:** off');
  });

  it('sums up more than two ticket problems on the overview in one line', () => {
    const view = emptyView();
    view.tickets.problems = ['First ticket problem', 'Second', 'Third'];
    const overview = settingsOverviewText(view);
    expect(overview).toContain('⚠️ First ticket problem');
    expect(overview).toContain('⚠️ 2 more ticket problems: open **Tickets**');
    expect(overview).not.toContain('Second');
    view.tickets.problems = ['First ticket problem', 'Second'];
    expect(settingsOverviewText(view)).toContain('⚠️ Second');
  });

  it('shows message logging coverage and missing permissions in Moderation', () => {
    const view = emptyView();
    view.messageLogsMode = 'metadata';
    view.logs.mod = { channelId: '1' };
    view.moderation.coverage = { checked: 12, passing: 9 };
    view.moderation.missingPermissions = missingModerationPermissions({
      has: (bit) => bit !== 4n,
    });
    const text = settingsSectionText(view, 'moderation');
    expect(text).toContain('9 of 12 text channels pass the privacy check');
    expect(text).toContain('**Ban Members** blocks `/ban`');
    expect(text).not.toContain('Kick Members');
    // A member action permission is listed in Moderation, not raised on the overview.
    expect(settingsOverviewText(view)).not.toContain('Ban Members');
  });

  it('shows appeals with their open count, and raises one that cannot work', () => {
    const view = emptyView();
    expect(settingsOverviewText(view)).toMatch(
      /⚪ \*\*Ban appeals:\*\* off · `\/settings appeals set`/u,
    );
    expect(settingsSectionText(view, 'moderation')).toContain('**Ban appeals:** off');
    view.moderation.appeals = { channelId: '70', open: 3 };
    expect(settingsOverviewText(view)).toContain('🟢 **Ban appeals:** <#70>, 3 open');
    const text = settingsSectionText(view, 'moderation');
    expect(text).toContain('**Ban appeals:** in <#70>, 3 open');
    expect(text).toContain('Ban DMs are sent by default');
    view.moderation.appeals.problem = 'channel no longer exists';
    expect(settingsOverviewText(view)).toContain('Ban appeals');
    expect(settingsOverviewText(view)).toContain('channel no longer exists');
  });

  it('shows the role new appeals ping, and raises appeals that cannot ping or check bans', () => {
    const view = emptyView();
    view.moderation.appeals = { channelId: '70', open: 0 };
    expect(settingsSectionText(view, 'moderation')).toContain(
      '**Appeal pings:** nobody · `/settings appeals set` with `ping-role`',
    );
    view.moderation.appeals.pingRoleId = '71';
    expect(settingsSectionText(view, 'moderation')).toContain('**Appeal pings:** <@&71> · ');
    view.moderation.appeals.pingProblem = 'role no longer exists';
    expect(settingsSectionText(view, 'moderation')).toContain(
      '**Appeal pings:** <@&71> ⚠️ role no longer exists',
    );
    expect(settingsOverviewText(view)).toContain(
      '⚠️ Ban appeals ping <@&71>: role no longer exists · `/settings appeals set`',
    );
    expect(settingsOverviewText(view)).not.toContain('Ban Members');
    // Each appeal checks the ban first, which needs Ban Members.
    view.moderation.missingPermissions = missingModerationPermissions({
      has: (bit) => bit !== 4n,
    });
    expect(settingsOverviewText(view)).toContain(
      "⚠️ Ban appeals are on, but without **Ban Members** I can't check a ban",
    );
    expect(settingsSectionText(view, 'moderation')).toContain(
      "⚠️ I can't check bans without **Ban Members**, so no appeal gets through",
    );
    view.moderation.appeals = { open: 0 };
    expect(settingsOverviewText(view)).not.toContain('Ban Members');
    expect(settingsSectionText(view, 'moderation')).not.toContain('**Appeal pings:**');
  });

  it('shows how many timed bans are waiting to be lifted, and when Ban Members is missing', () => {
    const view = emptyView();
    expect(settingsSectionText(view, 'moderation')).toContain('**Timed bans:** none');
    view.moderation.timedBans = 3;
    expect(settingsSectionText(view, 'moderation')).toContain(
      '**Timed bans:** 3 waiting to be lifted',
    );
    view.moderation.missingPermissions = missingModerationPermissions({ has: () => false });
    expect(settingsSectionText(view, 'moderation')).toContain(
      "3 waiting to be lifted ⚠️ I can't lift them without **Ban Members**",
    );
    // Nothing else says so: a timed ban fails silently, so the overview raises it.
    expect(settingsOverviewText(view)).toContain(
      "3 timed bans are waiting, but I can't lift them without **Ban Members**",
    );
    view.moderation.timedBans = 0;
    expect(settingsOverviewText(view)).not.toContain('timed ban');
  });

  it('shows the join gate on the overview and explains it in Protection', () => {
    const view = emptyView();
    expect(settingsOverviewText(view)).toContain('⚪ **Join gate:** off');
    expect(settingsSectionText(view, 'protection')).toContain('**Join gate:** not set');
    view.gate = { channelId: '70', roleId: '10', minAgeDays: 7, ageAction: 'kick' };
    expect(settingsOverviewText(view)).toContain(
      '🟢 **Join gate:** <#70> · 7 days minimum age (kick)',
    );
    const section = settingsSectionText(view, 'protection');
    expect(section).toContain('the panel in <#70> gives <@&10>');
    expect(section).toContain('accounts younger than 7 days are kicked on join');
    expect(section).toContain('Channel permissions are yours');
    expect(section).toContain('/role add-all');
    expect(section).not.toContain('Auto-roles and always-roles are still given');
    view.alwaysRoles = [{ roleId: '11' }];
    expect(settingsSectionText(view, 'protection')).toContain(
      'Auto-roles and always-roles are still given on join',
    );
  });

  it('shows anti-nuke on the overview and in Protection, with what stops it working', () => {
    const view = emptyView();
    expect(settingsOverviewText(view)).toContain('⚪ **Anti-nuke:** off');
    expect(settingsSectionText(view, 'protection')).toContain('**Anti-nuke:** off');
    view.antinuke = {
      settings: { enabled: true, threshold: 5, windowSeconds: 60, mode: 'quarantine' },
      problems: ['I need **View Audit Log** to see bans'],
      trusted: 1,
      quarantined: 2,
    };
    const overview = settingsOverviewText(view);
    expect(overview).toContain('🟢 **Anti-nuke:** quarantine at 5 actions in 60 seconds');
    expect(overview).toContain(
      'Anti-nuke: I need **View Audit Log** to see bans · `/antinuke status`',
    );
    expect(overview).toContain('Anti-nuke: 2 members quarantined');
    const section = settingsSectionText(view, 'protection');
    expect(section).toContain('1 trusted ID · 2 quarantines');
    expect(section).toContain('The server owner or an administrator holding its highest role');
  });

  it('raises a join gate that cannot work on the overview', () => {
    const view = emptyView();
    view.gate = {
      channelId: '70',
      roleId: '10',
      minAgeDays: 3,
      ageAction: 'kick',
      problem: 'role no longer exists',
      kickProblem: "I can't kick young accounts without **Kick Members**",
    };
    const overview = settingsOverviewText(view);
    expect(overview).toContain("Join gate <#70>: members can't verify: role no longer exists");
    expect(overview).toContain("Join gate: I can't kick young accounts without **Kick Members**");
  });

  it('raises timed bans without a mod log, where their automatic cards would go', () => {
    const view = emptyView();
    view.moderation.timedBans = 2;
    expect(settingsOverviewText(view)).toContain(
      '2 timed bans are waiting but there is no mod log, so nobody sees when they are lifted or fail',
    );
    view.logs.mod = { channelId: '1' };
    expect(settingsOverviewText(view)).not.toContain('no mod log');
  });

  it('raises missing log permissions on the overview only while a mod log is set', () => {
    const view = emptyView();
    view.moderation.missingPermissions = missingModerationPermissions({ has: () => false });
    expect(settingsOverviewText(view)).not.toContain('View Audit Log');
    expect(settingsOverviewText(view)).not.toContain('Needs attention');
    view.logs.mod = { channelId: '1' };
    const overview = settingsOverviewText(view);
    expect(overview).toContain("I'm missing **View Audit Log**, **Manage Server**");
    expect(overview).not.toMatch(/Ban Members|Kick Members|Moderate Members|Manage Roles/);
    const section = settingsSectionText(view, 'moderation');
    for (const { name } of view.moderation.missingPermissions ?? []) {
      expect(section).toContain(`**${name}**`);
    }
  });

  it('points a failed privacy check at channel permissions, not the logging mode', () => {
    const view = emptyView();
    view.messageLogsMode = 'content';
    view.logs.mod = { channelId: '1' };
    view.moderation.coverage = { checked: 3, passing: 0 };
    const problem = settingsOverviewText(view)
      .split('\n')
      .find((line) => line.includes('privacy check'));
    expect(problem).toContain('**Moderation**');
    expect(problem).toContain('channel permissions');
    expect(problem).not.toContain('/settings logs messages');
  });

  it.each([
    ['an auto-role', (view: SettingsView) => view.autoRoles.member.push({ roleId: '5' })],
    ['a bot auto-role', (view: SettingsView) => view.autoRoles.bot.push({ roleId: '5' })],
    ['an always-role', (view: SettingsView) => view.alwaysRoles.push({ roleId: '5' })],
    [
      'the Hall of Fame',
      (view: SettingsView) => Object.assign(view.hallOfFame, { channelId: '6' }),
    ],
  ])('warns when %s is set but no config log receives its alerts', (_name, configure) => {
    const view = emptyView();
    configure(view);
    const problem = '`/settings logs set type:config`';
    expect(settingsOverviewText(view)).toContain(problem);
    expect(settingsOverviewText(view)).toContain('no config log');
    expect(settingsSectionText(view, 'logs')).toContain('only to the config log');
    view.logs.config = { channelId: '1' };
    expect(settingsOverviewText(view)).not.toContain('no config log');
    expect(settingsOverviewText(emptyView())).not.toContain('no config log');
  });

  it('lists a Hall of Fame with no allowed channel as a problem, only once a hall is set', () => {
    const problem = 'Hall of Fame has no allowed channels, so nothing is posted';
    const view = emptyView();
    expect(settingsOverviewText(view)).not.toContain(problem);
    expect(settingsSectionText(view, 'community')).toContain(
      '**Hall of Fame allowed channels:** none (nothing is posted)',
    );
    view.hallOfFame.channelId = '6';
    expect(settingsOverviewText(view)).toContain(`${problem} · \`/settings halloffame allow\``);
    view.hallOfFame.allowed = ['7'];
    expect(settingsOverviewText(view)).not.toContain(problem);
    expect(settingsSectionText(view, 'community')).toContain(
      '**Hall of Fame allowed channels:** <#7>',
    );
  });
});

describe('settings section custom IDs', () => {
  it('opens only known sections from its own menu', async () => {
    expect(isSettingsSectionId(encodeSettingsSectionId())).toBe(true);
    for (const section of settingsSectionIds) {
      expect(decodeSettingsSection(section)).toBe(section);
    }
    await fc.assert(
      fc.property(fc.string(), (text) => {
        const decoded = decodeSettingsSection(text);
        if (decoded !== undefined) expect(settingsSectionIds).toContain(decoded);
        if (text !== encodeSettingsSectionId()) expect(isSettingsSectionId(text)).toBe(false);
      }),
    );
    expect(decodeSettingsSection(undefined)).toBeUndefined();
  });
});
