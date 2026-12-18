import { container } from '@sapphire/framework';
import {
  AttachmentBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type Message,
  MessageFlags,
} from 'discord.js';
import type { AntinukeMode } from '../../db/schema.js';
import { addBotText } from '../install/index.js';
import { logConfig, logMod } from '../logs/send.js';
import { serverPrefix } from '../settings/prefix.js';
import { accents, card, cardReply, messageErrorReply, withFiles } from '../ui/index.js';
import { antinukeLimits, antinukePermissions } from './config.js';
import { nukeTracker } from './detect.js';
import { type AntinukeHealth, antinukeHealth, antinukeProblems } from './health.js';
import { alertSelfRestore, clearAntinukeProtection, seedAntinukeProtection } from './protection.js';
import { antinukeSettingsText, permissionNames, type RoleRef } from './report.js';
import {
  canRestoreSelf,
  isHighestRoleAdmin,
  type RestoreResult,
  restoreQuarantine,
} from './restore.js';
import { antinukeRoleWrite } from './role-lock.js';
import {
  type AntinukeSettings,
  antinukeSettings,
  isQuarantined,
  pendingQuarantines,
  quarantinedUsers,
  quarantineRefusal,
  setAntinukeSettings,
  trust,
  trustedIds,
  untrust,
} from './store.js';
import { forgetNukeActor } from './tracker.js';

export const antinukeAccessDenied =
  'Only the server owner or an administrator holding the server’s highest role can use `/antinuke`.';

type Reply = (accent: number, text: string, attachment?: AttachmentBuilder) => Promise<unknown>;

const roleList = (roles: RoleRef[]) => {
  const shown = roles.slice(0, antinukeLimits.rolesShown).map(({ id }) => `<@&${id}>`);
  const more = roles.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
};
function userList(ids: string[], limit = ids.length): string {
  if (!ids.length) return 'none';
  const shown = ids
    .slice(0, limit)
    .map((id) => `<@${id}>`)
    .join(', ');
  return ids.length > limit ? `${shown} and ${ids.length - limit} more` : shown;
}

/** The `/antinuke status` text: settings, whether it works, and what to fix. */
function antinukeStatusText(
  settings: AntinukeSettings,
  health: AntinukeHealth,
  trusted: string[],
  quarantined: string[],
  inProgress: string[],
  interrupted: string[],
): string {
  const problems = antinukeProblems(settings, health);
  const lines = ['## Anti-nuke'];
  if (!settings.enabled) {
    lines.push('**Off.** Turn it on with `/antinuke enable`.');
  } else {
    const effective = health.known && health.viewAuditLog;
    lines.push(
      `**On:** ${antinukeSettingsText(settings)}.`,
      effective
        ? problems.length === 0
          ? '**Protection is effective.**'
          : '**Protection works, with gaps:**'
        : '**Protection is not effective:**',
      ...problems.map((problem) => `⚠️ ${problem}.`),
    );
  }
  lines.push(
    `**View Audit Log:** ${health.viewAuditLog ? 'yes' : 'missing'} · **Manage Roles:** ${health.manageRoles ? 'yes' : 'missing'}`,
  );
  if (health.above.length > 0) {
    lines.push(
      `**Moderator roles at or above mine** (can't be quarantined): ${roleList(health.above)}`,
    );
  }
  if (health.managed.length > 0) {
    lines.push(
      `**Bot and integration roles with moderator permissions** (only kicking that bot removes them; trust bots you rely on): ${roleList(health.managed)}`,
    );
  }
  lines.push(
    `**Trusted** (alert only): ${userList(trusted)}`,
    `**Quarantined:** ${userList(quarantined, antinukeLimits.quarantinesShown)}`,
  );
  if (inProgress.length) {
    lines.push(
      `**Role removals in progress:** ${userList(inProgress, antinukeLimits.quarantinesShown)}.`,
    );
  }
  if (interrupted.length) {
    lines.push(
      `⚠️ **Unfinished role removals from an interrupted quarantine or failed save:** ${userList(interrupted, antinukeLimits.quarantinesShown)}. I won't retry, and only roles with a recorded attempt can be given back.`,
    );
  }
  lines.push(
    "-# Counts bans, kicks, member prunes, channel deletes and role deletes per actor while I'm online. The owner and Tincazz are never counted. Deleted channels and roles are not restored.",
  );
  return lines.join('\n');
}

function restoreRoleLines(guild: Guild, result: RestoreResult, inCard: boolean) {
  const describe = (id: string) => {
    const role = guild.roles.cache.get(id);
    if (!role) return `Role ${id} (current permissions unavailable)`;
    const permissions = permissionNames(role.permissions.bitfield & antinukePermissions);
    const name = inCard ? `<@&${id}>` : `${role.name} (${id})`;
    return `${name} (${permissions.join(', ') || 'no moderator permissions'})`;
  };
  const label = (text: string) => (inCard ? `**${text}:**` : `${text}:`);
  return [
    ...result.added.map((id) => `${label('Given back')} ${describe(id)}`),
    ...result.held.map((id) => `${label('Already held')} ${describe(id)}`),
    ...result.skipped.map(({ id, why }) => `${label('Not given back')} ${describe(id)} — ${why}`),
  ];
}

/**
 * Refreshes the guild and bot, then answers unless the caller owns the server or is an
 * administrator holding its highest role (`canRestoreSelf` decides for `selfRestore`). Returns that
 * fresh guild and bot member.
 */
async function authorizedAndBot(
  guild: Guild,
  userId: string,
  selfRestore: boolean,
  reply: Reply,
): Promise<{ guild: Guild; bot: GuildMember } | undefined> {
  const fresh = await guild.fetch().catch(() => undefined);
  if (!fresh) {
    await reply(
      accents.error,
      "I couldn't check this server's current owner and roles. Try again.",
    );
    return undefined;
  }
  const bot = await fresh.members
    .fetch({ user: guild.client.user.id, force: true })
    .catch(() => undefined);
  if (!bot) {
    await reply(accents.error, "I couldn't check my own permissions here. Try again.");
    return undefined;
  }
  if (fresh.ownerId !== userId) {
    const member = await fresh.members.fetch({ user: userId, force: true }).catch(() => undefined);
    if (!member) {
      await reply(accents.error, "I couldn't check your roles and permissions. Try again.");
      return undefined;
    }
    // Ranking people needs all of them; without the full list, every role above them counts.
    if (selfRestore && !canRestoreSelf(fresh, userId)) {
      await fresh.members.fetch().catch(() => undefined);
    }
    const allowed = selfRestore ? canRestoreSelf(fresh, userId) : isHighestRoleAdmin(fresh, member);
    if (!allowed) {
      await reply(accents.error, antinukeAccessDenied);
      return undefined;
    }
  }
  return { guild: fresh, bot };
}

/** Ends a quarantine the caller may end, and answers with what came back. */
async function restore(
  guild: Guild,
  { actorId, userId }: { actorId: string; userId: string },
  reply: Reply,
) {
  const self = actorId === userId;
  const result = await restoreQuarantine(guild, userId, { self });
  switch (result) {
    case 'busy':
      return reply(
        accents.error,
        `A quarantine or restore for <@${userId}> is still running. Try again once it finishes.`,
      );
    case 'none':
      return reply(accents.error, `<@${userId}> isn't quarantined.`);
    case 'owner-changed':
      return reply(
        accents.error,
        'Server ownership changed. The restore stopped and the quarantine remains; earlier role writes may already have gone through.',
      );
    case 'access-lost':
      return reply(
        accents.error,
        'You are no longer the highest administrator here. The restore stopped and the quarantine remains; earlier role writes may already have gone through.',
      );
    case 'unknown':
      return reply(
        accents.error,
        `I couldn't read <@${userId}>'s roles. Nothing changed; try again.`,
      );
  }
  // Trying again without getting anything back changes nothing, so it can't flood the owner.
  if (!result.kept || result.added.length) {
    void logMod(guild.id, { type: 'antinuke_restored', actorId, userId, ...result }, Date.now());
    if (self && guild.ownerId !== userId) alertSelfRestore(guild, userId, result);
  }
  const lines = [
    result.kept === 'stopped'
      ? 'You are still quarantined: the server’s owner or your place as its highest administrator changed, so the restore stopped.'
      : result.kept
        ? "You are still quarantined: I couldn't give back a role that makes you the highest administrator. Fix what is listed below and try again, or ask the server owner."
        : `<@${userId}> is no longer quarantined; their staff actions through Tincazz work again.`,
  ];
  if (!result.inServer) lines.push("They aren't in the server, so no roles were given back.");
  const details = restoreRoleLines(guild, result, true);
  if (!details.length && result.inServer) lines.push('No roles needed giving back.');
  const text = [...lines, ...details].join('\n');
  const accent = result.skipped.length ? accents.gold : accents.win;
  if (text.length <= 3800) return reply(accent, text);
  return reply(
    accent,
    [...lines, 'The role list and current permissions are attached.'].join('\n'),
    new AttachmentBuilder(Buffer.from(restoreRoleLines(guild, result, false).join('\n')), {
      name: 'antinuke-restore.txt',
    }),
  );
}

/** What the prefix form does, with the server's prefix. */
export const antinukePrefixHint = (prefix: string) =>
  `\`${prefix}antinuke restore\` ends your own quarantine. Everything else is in \`/antinuke\`.`;

/**
 * `?antinuke restore`: ends the sender's own quarantine, nothing else. Discord hides `/antinuke`
 * from anyone without Administrator, which is often what the quarantine took.
 */
export async function antinukePrefixCommand(message: Message, words: readonly string[]) {
  const { guild } = message;
  if (!guild) return;
  if (words.length !== 1 || words[0]?.toLowerCase() !== 'restore') {
    return message.reply(messageErrorReply(antinukePrefixHint(serverPrefix(guild.id))));
  }
  const userId = message.author.id;
  // Before any request to Discord: anyone can send this.
  if (!isQuarantined(container.db, guild.id, userId)) {
    return message.reply(messageErrorReply("You aren't quarantined."));
  }
  const reply: Reply = (accent, text, attachment) => {
    const display = card(accent, text);
    return message.reply({
      ...cardReply(attachment ? withFiles(display, attachment) : display),
      allowedMentions: { parse: [], repliedUser: false },
    });
  };
  const context = await authorizedAndBot(guild, userId, true, reply);
  if (!context) return;
  return restore(context.guild, { actorId: userId, userId }, reply);
}

/** `/antinuke`: every subcommand requires the owner or a highest-role administrator. */
export async function antinukeCommand(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply: Reply = (accent, text, attachment) => {
    const display = card(accent, text);
    return interaction.editReply(cardReply(attachment ? withFiles(display, attachment) : display));
  };
  if (!interaction.guild) return reply(accents.error, addBotText);
  const actorId = interaction.user.id;
  const sub = interaction.options.getSubcommand();
  const selfRestore =
    sub === 'restore' &&
    interaction.options.getUser('user', true).id === actorId &&
    isQuarantined(container.db, interaction.guild.id, actorId);
  const context = await authorizedAndBot(interaction.guild, actorId, selfRestore, reply);
  if (!context) return;
  const { guild, bot } = context;
  const { db } = container;
  const now = Date.now();
  const health = () => antinukeHealth(guild, bot);
  // A quarantined admin who passed the access check may end their own quarantine, or a server whose
  // owner is away could never lift it. Until then they change nothing else, other quarantines
  // included. The owner can always act; `status` only reads.
  if (sub !== 'status' && !selfRestore && guild.ownerId !== actorId) {
    const quarantined = quarantineRefusal(db, guild.id, actorId);
    if (quarantined) return reply(accents.error, quarantined);
  }

  switch (sub) {
    case 'enable': {
      const current = antinukeSettings(db, guild.id);
      const next: AntinukeSettings = {
        enabled: true,
        threshold: interaction.options.getInteger('threshold') ?? current.threshold,
        windowSeconds: interaction.options.getInteger('seconds') ?? current.windowSeconds,
        mode: (interaction.options.getString('mode') as AntinukeMode | null) ?? current.mode,
      };
      const same =
        current.enabled &&
        current.threshold === next.threshold &&
        current.windowSeconds === next.windowSeconds &&
        current.mode === next.mode;
      if (!same) {
        setAntinukeSettings(db, guild.id, next, now);
        void logConfig(
          guild.id,
          {
            type: 'antinuke_enabled',
            actorId,
            settings: next,
            ...(current.enabled ? { previous: current } : {}),
          },
          now,
        );
      }
      if (!current.enabled) seedAntinukeProtection(guild, bot);
      const problems = antinukeProblems(next, health());
      return reply(
        problems.length ? accents.gold : accents.brand,
        [
          same
            ? `Anti-nuke is already on: ${antinukeSettingsText(next)}.`
            : `Anti-nuke is on: ${antinukeSettingsText(next)}.`,
          next.mode === 'quarantine'
            ? 'Past the limit, I alert you and the mod log and remove roles with moderator permissions below mine, unless the actor is trusted.'
            : 'Past the limit, I alert you and the mod log; nothing is changed.',
          ...problems.map((problem) => `⚠️ ${problem}.`),
          ...(next.mode === 'quarantine'
            ? [
                `⚠️ The default of ${antinukeLimits.defaultThreshold} actions in ${antinukeLimits.defaultWindowSeconds} seconds can quarantine a non-owner admin responding to a raid.`,
              ]
            : []),
          '-# `/antinuke trust` keeps someone in alert only, and `/antinuke status` shows whether protection is effective.',
        ].join('\n'),
      );
    }
    case 'disable': {
      const current = antinukeSettings(db, guild.id);
      if (!current.enabled) return reply(accents.error, 'Anti-nuke is already off.');
      setAntinukeSettings(db, guild.id, { ...current, enabled: false }, now);
      clearAntinukeProtection(guild.id);
      void logConfig(guild.id, { type: 'antinuke_disabled', actorId }, now);
      const quarantined = quarantinedUsers(db, guild.id).length;
      return reply(
        accents.brand,
        `Anti-nuke is off.${quarantined ? ` ${quarantined} quarantine${quarantined === 1 ? '' : 's'} stay until \`/antinuke restore\`.` : ''}`,
      );
    }
    case 'trust': {
      const user = interaction.options.getUser('user', true);
      if (user.id === guild.ownerId || user.id === bot.id) {
        return reply(
          accents.error,
          'The owner and Tincazz are never counted, so there is no need.',
        );
      }
      const result = trust(db, guild.id, user.id, now);
      if (result === 'already') return reply(accents.error, `<@${user.id}> is already trusted.`);
      if (result === 'full') {
        return reply(
          accents.error,
          `You can trust up to ${antinukeLimits.maxTrusted} users and bots. Remove one with \`/antinuke untrust\` first.`,
        );
      }
      void logConfig(guild.id, { type: 'antinuke_trusted', actorId, userId: user.id }, now);
      return reply(
        accents.brand,
        `Trusted <@${user.id}>: anti-nuke still counts their actions and alerts at the limit, but won't quarantine them. This does not lift a previous quarantine.`,
      );
    }
    case 'untrust': {
      const user = interaction.options.getUser('user', true);
      if (!untrust(db, guild.id, user.id)) {
        return reply(accents.error, `<@${user.id}> isn't trusted.`);
      }
      forgetNukeActor(nukeTracker(), guild.id, user.id);
      void logConfig(guild.id, { type: 'antinuke_untrusted', actorId, userId: user.id }, now);
      return reply(accents.brand, `<@${user.id}> is no longer trusted and can be quarantined.`);
    }
    case 'status': {
      const settings = antinukeSettings(db, guild.id);
      const currentHealth = health();
      const inProgress: string[] = [];
      const interrupted: string[] = [];
      for (const id of pendingQuarantines(db, guild.id)) {
        (antinukeRoleWrite(guild.id, id) === 'quarantine' ? inProgress : interrupted).push(id);
      }
      const text = antinukeStatusText(
        settings,
        currentHealth,
        trustedIds(db, guild.id),
        quarantinedUsers(db, guild.id),
        inProgress,
        interrupted,
      );
      return reply(
        interrupted.length || antinukeProblems(settings, currentHealth).length
          ? accents.gold
          : accents.brand,
        text,
      );
    }
    case 'restore':
      return restore(
        guild,
        { actorId, userId: interaction.options.getUser('user', true).id },
        reply,
      );
    default:
      return reply(accents.error, 'Unknown subcommand.');
  }
}
