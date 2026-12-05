import { container } from '@sapphire/framework';
import {
  type ChatInputCommandInteraction,
  escapeMarkdown,
  type Guild,
  type GuildMember,
  MessageFlags,
} from 'discord.js';
import type { AntinukeMode } from '../../db/schema.js';
import { addBotText } from '../install/index.js';
import { logConfig, logMod } from '../logs/send.js';
import { accents, card, cardReply } from '../ui/index.js';
import { antinukeLimits } from './config.js';
import { type AntinukeHealth, antinukeHealth, antinukeProblems } from './health.js';
import { antinukeSettingsText, type RoleRef } from './report.js';
import { restoreQuarantine } from './restore.js';
import {
  type AntinukeSettings,
  antinukeSettings,
  quarantinedUsers,
  setAntinukeSettings,
  trust,
  trustedIds,
  untrust,
} from './store.js';

export const antinukeOwnerOnly = 'Only the server owner can use `/antinuke`.';

type Reply = (accent: number, text: string) => Promise<unknown>;

const roleList = (roles: RoleRef[]) => {
  const shown = roles.slice(0, antinukeLimits.rolesShown).map(({ id }) => `<@&${id}>`);
  const more = roles.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
};
const userList = (ids: string[]) => (ids.length ? ids.map((id) => `<@${id}>`).join(', ') : 'none');

/** The `/antinuke status` text: settings, whether it works, and what to fix. */
export function antinukeStatusText(
  settings: AntinukeSettings,
  health: AntinukeHealth,
  trusted: string[],
  quarantined: string[],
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
    `**Quarantined:** ${userList(quarantined)}`,
  );
  lines.push(
    "-# Counts bans, kicks, member prunes, channel deletes and role deletes per actor while I'm online. The owner and Tincazz are never counted. Deleted channels and roles are not restored.",
  );
  return lines.join('\n');
}

/**
 * Refreshes the guild (so a transferred ownership is seen) and answers unless the caller is the
 * owner. Returns the bot's fresh member, or undefined when it answered.
 */
async function ownerAndBot(
  interaction: ChatInputCommandInteraction,
  guild: Guild,
  reply: Reply,
): Promise<GuildMember | undefined> {
  const fresh = await guild.fetch().catch(() => undefined);
  if (!fresh) {
    await reply(accents.error, "I couldn't check who owns this server. Try again.");
    return undefined;
  }
  if (fresh.ownerId !== interaction.user.id) {
    await reply(accents.error, antinukeOwnerOnly);
    return undefined;
  }
  const bot = await guild.members
    .fetch({ user: interaction.client.user.id, force: true })
    .catch(() => undefined);
  if (!bot) {
    await reply(accents.error, "I couldn't check my own permissions here. Try again.");
    return undefined;
  }
  return bot;
}

/** `/antinuke`: every subcommand is for the server owner only. */
export async function antinukeCommand(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply: Reply = (accent, text) => interaction.editReply(cardReply(card(accent, text)));
  const { guild } = interaction;
  if (!guild) return reply(accents.error, addBotText);
  const bot = await ownerAndBot(interaction, guild, reply);
  if (!bot) return;
  const { db } = container;
  const actorId = interaction.user.id;
  const now = Date.now();
  const health = () => antinukeHealth(guild, bot);

  switch (interaction.options.getSubcommand()) {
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
      void logConfig(guild.id, { type: 'antinuke_untrusted', actorId, userId: user.id }, now);
      return reply(accents.brand, `<@${user.id}> is no longer trusted and can be quarantined.`);
    }
    case 'status': {
      const settings = antinukeSettings(db, guild.id);
      const text = antinukeStatusText(
        settings,
        health(),
        trustedIds(db, guild.id),
        quarantinedUsers(db, guild.id),
      );
      return reply(
        antinukeProblems(settings, health()).length ? accents.gold : accents.brand,
        text,
      );
    }
    case 'restore': {
      const user = interaction.options.getUser('user', true);
      const result = await restoreQuarantine(guild, user.id, bot);
      if (result === 'none') return reply(accents.error, `<@${user.id}> isn't quarantined.`);
      if (result === 'unknown') {
        return reply(
          accents.error,
          `I couldn't read <@${user.id}>'s roles. Nothing changed; try again.`,
        );
      }
      void logMod(
        guild.id,
        { type: 'antinuke_restored', actorId, userId: user.id, ...result },
        now,
      );
      const lines = [
        `<@${user.id}> is no longer quarantined; their staff actions through Tincazz work again.`,
      ];
      if (!result.inServer) lines.push("They aren't in the server, so no roles were given back.");
      else if (result.added.length) lines.push(`**Given back:** ${roleList(result.added)}`);
      else lines.push('No roles needed giving back.');
      for (const { role, why } of result.skipped) {
        lines.push(`**Not given back:** <@&${role.id}> (${escapeMarkdown(role.name)}): ${why}`);
      }
      return reply(result.skipped.length ? accents.gold : accents.win, lines.join('\n'));
    }
    default:
      return reply(accents.error, 'Unknown subcommand.');
  }
}
