import { container } from '@sapphire/framework';
import type { ChatInputCommandInteraction, Guild } from 'discord.js';
import { gateChannelTaken, isGateChannel } from '../gate/store.js';
import { logConfig } from '../logs/send.js';
import { rolePanelChannelTaken } from '../role-panels/store.js';
import { fetchCaller, manageServer } from '../roles/commands.js';
import type { SettingsDeps } from '../settings/deps.js';
import { accents, card, cardReply } from '../ui/index.js';
import { clearAppealsBlocked } from './alerts.js';
import { type AppealsChannelLike, appealsChannelProblem } from './checks.js';
import {
  appealsChannelId,
  appealsPingRoleId,
  countOpenAppeals,
  setAppealsChannel,
} from './store.js';

/**
 * The `/settings appeals` subcommands. Kept out of `commands/` so Sapphire does not load them. Both
 * need Manage Server, read from a freshly fetched member.
 */

const done = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.brand, text)));
const refuse = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.editReply(cardReply(card(accents.error, text)));

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Why this role can't be pinged for new appeals, or undefined when it can. */
function pingRoleProblem(guild: Guild, roleId: string): string | undefined {
  if (roleId === guild.id) return 'Pick a staff role to ping, not @everyone.';
  const role = guild.roles.cache.get(roleId);
  if (!role) return "I can't find that role.";
  if (role.managed) {
    return `<@&${roleId}> belongs to a bot or integration. Pick a staff role to ping.`;
  }
  // The bot has no Mention Everyone, so only a mentionable role pings anyone.
  if (!role.mentionable) {
    return `I can't ping <@&${roleId}>. Turn on **Allow anyone to @mention this role** in its settings (Server Settings > Roles), then try again.`;
  }
  return undefined;
}

/**
 * Turns ban appeals on in `channelId`, or moves them there, pinging `pingRoleId` for each new
 * appeal (null pings nobody): the checks, the change and its config log line. The caller has
 * checked that the actor may manage the server.
 */
export async function applyAppealsChannel(
  guild: Guild,
  actorId: string,
  channelId: string,
  pingRoleId: string | null,
  now: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { db } = container;
  if (isGateChannel(db, guild.id, channelId)) {
    return { ok: false, reason: gateChannelTaken(channelId, 'the appeals channel') };
  }
  const panel = rolePanelChannelTaken(db, guild.id, channelId, 'the appeals channel');
  if (panel) return { ok: false, reason: panel };
  // The cached channel, with its current overwrites.
  const channel = guild.channels.cache.get(channelId) as unknown as AppealsChannelLike | undefined;
  if (!channel) return { ok: false, reason: `I can't see <#${channelId}>.` };
  const me = guild.members.me;
  if (!me) return { ok: false, reason: "I couldn't check my permissions. Try again in a moment." };
  const problem =
    appealsChannelProblem(channel, me, guild.roles.everyone) ??
    (pingRoleId === null ? undefined : pingRoleProblem(guild, pingRoleId));
  if (problem) return { ok: false, reason: problem };
  const ping = pingRoleId ?? undefined;
  // Running it again, even unchanged, re-arms the config log alert (its card says so).
  clearAppealsBlocked(guild.id);
  if (appealsChannelId(db, guild.id) === channelId && appealsPingRoleId(db, guild.id) === ping) {
    const pinging = ping ? ` and ping <@&${ping}>` : '';
    return { ok: false, reason: `Appeals already go to <#${channelId}>${pinging}.` };
  }
  const previous = setAppealsChannel(db, guild.id, channelId, now, ping);
  void logConfig(
    guild.id,
    {
      type: 'appeals_set',
      actorId,
      channelId,
      ...(previous && previous !== channelId ? { previousChannelId: previous } : {}),
      ...(ping ? { pingRoleId: ping } : {}),
    },
    now,
  );
  return { ok: true };
}

/** `/settings appeals set channel [ping-role]` */
export async function appealsSetCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  const channelId = interaction.options.getChannel('channel', true).id;
  const roleId = interaction.options.getRole('ping-role')?.id ?? null;
  if (!(await fetchCaller(interaction, guild, manageServer))) return;
  const previous = appealsChannelId(db, guild.id);
  const applied = await applyAppealsChannel(
    guild,
    interaction.user.id,
    channelId,
    roleId,
    Date.now(),
  );
  if (!applied.ok) return refuse(interaction, applied.reason);
  // Open appeals stay where they were posted; only say so when the channel moved away from some.
  const left = previous && previous !== channelId ? countOpenAppeals(db, guild.id, previous) : 0;
  return done(
    interaction,
    [
      `Ban appeals are on: they are posted in <#${channelId}>, where members with **Ban Members** accept or deny them.`,
      ...(roleId ? [`Each new appeal pings <@&${roleId}>.`] : []),
      'Ban DMs are now sent by default and carry an **Appeal** button (staff can still pass `notify:false`). A banned user can appeal each ban once.',
      ...(left > 0
        ? [
            `${plural(left, 'open appeal')} ${left === 1 ? 'stays' : 'stay'} in <#${previous}> and can still be decided there.`,
          ]
        : []),
      '-# Keep the channel staff-only: appeals show ban reasons and what the banned user wrote.',
    ].join('\n'),
  );
}

/** `/settings appeals clear` */
export async function appealsClearCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  if (!(await fetchCaller(interaction, guild, manageServer))) return;
  const current = appealsChannelId(db, guild.id);
  if (!current) return refuse(interaction, 'Appeals are already off.');
  const now = Date.now();
  setAppealsChannel(db, guild.id, undefined, now);
  clearAppealsBlocked(guild.id);
  const open = countOpenAppeals(db, guild.id);
  void logConfig(
    guild.id,
    { type: 'appeals_cleared', actorId: interaction.user.id, channelId: current, open },
    now,
  );
  return done(
    interaction,
    [
      "Ban appeals are off: new ban DMs have no Appeal button, and old ones can't start an appeal.",
      ...(open > 0
        ? [
            `${plural(open, 'open appeal')} can still be accepted or denied where ${open === 1 ? 'it was' : 'they were'} posted.`,
          ]
        : []),
    ].join('\n'),
  );
}
