import {
  ChannelType,
  type ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  type PermissionsBitField,
  type Role,
} from 'discord.js';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { giveaways } from '../../db/schema.js';
import { quarantineRefusal } from '../antinuke/store.js';
import { gateRoleTaken } from '../gate/checks.js';
import { logMod } from '../logs/index.js';
import { rolePanelRoleTaken } from '../role-panels/store.js';
import { botCannotAssign } from '../settings/autorole.js';
import { memberRoleForbiddenPermissions } from '../settings/config.js';
import { shopRoleTaken } from '../shop/role-store.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import {
  giveaway,
  giveawayAgeHint,
  giveawayBonusHint,
  giveawayClaimHint,
  giveawayCoinsHint,
  giveawayDescriptionHint,
  giveawayDurationHint,
  giveawayRoleListHint,
  giveawayStartInHint,
  giveawayWinnersHint,
} from './config.js';
import {
  parseBonusList,
  parseClaimWithin,
  parseCoinPrize,
  parseGiveawayDescription,
  parseGiveawayDuration,
  parseGiveawayPrize,
  parseGiveawayWinners,
  parseMinAge,
  parseRepeat,
  parseRoleList,
  parseStartIn,
} from './inputs.js';
import {
  coinPrizeRefusal,
  coinRepeatRefusal,
  giveawayStaffProblem,
  permissionsIn,
  repeatProblem,
} from './manage.js';
import { giveawayPingRoleProblem, giveawaySettings } from './settings.js';
import {
  type GiveawayKind,
  type GiveawayRoleRules,
  liveGiveawayCount,
  type NewGiveaway,
  queueGiveaway,
} from './store.js';

/**
 * `/giveaway create` and `/giveaway drop`: read and check every option, then queue the giveaway
 * for the runner to post. Kept out of `commands/` so Sapphire does not load it.
 */

type Cached = ChatInputCommandInteraction<'cached'>;

const botNeeds = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
];

/** The channel to post in: the `channel` option, else the one the command ran in. */
function postChannel(interaction: Cached) {
  const picked = interaction.options.getChannel('channel');
  const channel = picked ? interaction.guild.channels.cache.get(picked.id) : interaction.channel;
  if (channel?.type === ChannelType.GuildText || channel?.type === ChannelType.GuildAnnouncement) {
    return channel;
  }
  return picked
    ? 'Pick a text or announcement channel to post the giveaway in.'
    : 'Run this in a text or announcement channel, or pick one with `channel`.';
}

/** A role list option's role IDs, each a role of this server other than @everyone. */
function roleList(interaction: Cached, name: string): string[] | string {
  const input = interaction.options.getString(name);
  if (input === null) return [];
  const ids = parseRoleList(input);
  if (!ids) return `\`${name}\`: ${giveawayRoleListHint}`;
  return roleListProblem(interaction, name, ids) ?? ids;
}

/** Why a role list names a role it can't, or undefined. */
function roleListProblem(interaction: Cached, name: string, ids: readonly string[]) {
  for (const id of ids) {
    if (id === interaction.guildId) return `\`${name}\` can't include @everyone.`;
    if (!interaction.guild.roles.cache.has(id)) {
      return `\`${name}\`: <@&${id}> isn't a role of this server.`;
    }
  }
  return undefined;
}

function bonusList(interaction: Cached): GiveawayRoleRules['bonus'] | string {
  const input = interaction.options.getString('bonus');
  if (input === null) return [];
  const rules = parseBonusList(input);
  if (!rules) return `\`bonus\`: ${giveawayBonusHint}`;
  return (
    roleListProblem(
      interaction,
      'bonus',
      rules.map((rule) => rule.roleId),
    ) ?? rules
  );
}

/** The role rules: required, blocked, bypass and bonus roles, none of them blocked twice over. */
function roleRules(interaction: Cached): GiveawayRoleRules | string {
  const requiredRoleIds = roleList(interaction, 'required-roles');
  if (typeof requiredRoleIds === 'string') return requiredRoleIds;
  const bypassRoleIds = roleList(interaction, 'bypass-roles');
  if (typeof bypassRoleIds === 'string') return bypassRoleIds;
  const blockedRoleIds = roleList(interaction, 'blocked-roles');
  if (typeof blockedRoleIds === 'string') return blockedRoleIds;
  const bonus = bonusList(interaction);
  if (typeof bonus === 'string') return bonus;
  const blocked = new Set(blockedRoleIds);
  const clash = [
    ['required', requiredRoleIds],
    ['bypass', bypassRoleIds],
    ['bonus', bonus.map((rule) => rule.roleId)],
  ] as const;
  for (const [list, ids] of clash) {
    const both = ids.find((id) => blocked.has(id));
    if (both) {
      return `<@&${both}> is both blocked and a ${list} role. A blocked role always keeps members out, so pick one.`;
    }
  }
  return { requiredRoleIds, blockedRoleIds, bypassRoleIds, bonus };
}

/** A minimum age option, or why it is wrong. */
function minAge(interaction: Cached, name: string): number | null | string {
  const input = interaction.options.getString(name);
  if (input === null) return null;
  return parseMinAge(input) ?? `\`${name}\`: ${giveawayAgeHint}`;
}

/** Why the bot or the host can't hand `role` to the winners, or undefined when they can. */
function winnerRoleProblem(interaction: Cached, db: Db, role: Role): string | undefined {
  const { guild, member } = interaction;
  if (role.id === interaction.guildId) return 'Pick a role to give the winners, not @everyone.';
  if (!member.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return 'Giving winners a role needs the Manage Roles permission, as `/role` does.';
  }
  const me = guild.members.me;
  const botProblem = botCannotAssign(
    {
      id: role.id,
      guildId: interaction.guildId,
      position: role.position,
      managed: role.managed,
      permissions: role.permissions.bitfield,
    },
    {
      highest: me?.roles.highest.position ?? 0,
      canManageRoles: me?.permissions.has(PermissionFlagsBits.ManageRoles) ?? false,
    },
  );
  if (botProblem) return `\`winner-role\`: ${botProblem}`;
  if (guild.ownerId !== member.id && role.position >= member.roles.highest.position) {
    return `<@&${role.id}> is at or above your highest role.`;
  }
  if ((role.permissions.bitfield & memberRoleForbiddenPermissions) !== 0n) {
    return `<@&${role.id}> has moderator permissions, so it can't be a giveaway prize.`;
  }
  return (
    gateRoleTaken(db, interaction.guildId, role.id, 'a giveaway winner role') ??
    rolePanelRoleTaken(db, interaction.guildId, role.id, 'a giveaway winner role') ??
    shopRoleTaken(db, interaction.guildId, role.id, 'a giveaway winner role')
  );
}

/** Where the giveaway goes: the channel and the host's and the bot's permissions in it. */
interface PostTarget {
  channelId: string;
  member: Readonly<PermissionsBitField> | null;
  bot: Readonly<PermissionsBitField> | null;
}

/**
 * The role the giveaway pings: the `ping` option, else the server's default ping role when it
 * can be pinged. A role not everyone can mention also needs the host to have Mention Everyone in
 * the channel, as pinging it themselves would. `note` says why a default role is skipped.
 */
function pingRole(
  interaction: Cached,
  post: PostTarget,
  pingRoleId: string | null,
): { roleId: string | null; note?: string } | string {
  const mentionsEveryone = post.bot?.has(PermissionFlagsBits.MentionEveryone) ?? false;
  const picked = interaction.options.getRole('ping');
  if (picked) {
    if (picked.id === interaction.guildId) {
      return 'Giveaways never ping @everyone. Pick a role members opt into.';
    }
    if (!picked.mentionable && !post.member?.has(PermissionFlagsBits.MentionEveryone)) {
      return `Not everyone can mention <@&${picked.id}>, so pinging it needs Mention Everyone in <#${post.channelId}>. Pick a role anyone can mention.`;
    }
    const problem = giveawayPingRoleProblem(picked, mentionsEveryone);
    return problem
      ? `I can't ping <@&${picked.id}>: ${problem}, then try again.`
      : { roleId: picked.id };
  }
  if (!pingRoleId) return { roleId: null };
  const problem = giveawayPingRoleProblem(
    interaction.guild.roles.cache.get(pingRoleId),
    mentionsEveryone,
  );
  return problem
    ? {
        roleId: null,
        note: `-# Not pinging <@&${pingRoleId}>, the giveaway ping role: ${problem}.`,
      }
    : { roleId: pingRoleId };
}

/**
 * The giveaway the options describe, or why one is wrong. `kind` decides which options exist:
 * a drop has no bonus (roles or loyalty), claim window, start time or repeat, and runs a day unless told otherwise.
 */
function giveawayRequest(
  interaction: Cached,
  db: Db,
  where: {
    kind: GiveawayKind;
    post: PostTarget;
    defaultPingRoleId: string | null;
    defaultLoyalty: boolean;
    now: number;
  },
): { details: NewGiveaway; note?: string } | string {
  const { kind, post, now } = where;
  const { options } = interaction;
  const classic = kind === 'classic';

  const prize = parseGiveawayPrize(options.getString('prize', true));
  if (!prize) return `Enter a prize of 1 to ${giveaway.maxPrizeLength} characters.`;
  const durationInput = options.getString('duration', classic);
  const durationMs =
    durationInput === null ? giveaway.dropDurationMs : parseGiveawayDuration(durationInput);
  if (durationMs === null) return giveawayDurationHint;
  const winnerCount = parseGiveawayWinners(options.getInteger('winners') ?? giveaway.minWinners);
  if (winnerCount === null) return giveawayWinnersHint;
  const descriptionInput = options.getString('description');
  const description = descriptionInput === null ? null : parseGiveawayDescription(descriptionInput);
  if (descriptionInput !== null && !description) return giveawayDescriptionHint;

  const roles = roleRules(interaction);
  if (typeof roles === 'string') return roles;
  const match = options.getString('role-match');
  if (match !== null && roles.requiredRoleIds.length === 0) {
    return '`role-match` only applies with `required-roles`.';
  }
  const minAccountAgeMs = minAge(interaction, 'min-account-age');
  if (typeof minAccountAgeMs === 'string') return minAccountAgeMs;
  const minMemberAgeMs = minAge(interaction, 'min-server-time');
  if (typeof minMemberAgeMs === 'string') return minMemberAgeMs;

  const claimInput = classic ? options.getString('claim-within') : null;
  const claimWithinMs = claimInput === null ? null : parseClaimWithin(claimInput);
  if (claimInput !== null && claimWithinMs === null) {
    return `\`claim-within\`: ${giveawayClaimHint}`;
  }

  const coins = options.getInteger('coins');
  if (coins !== null) {
    if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
      return coinPrizeRefusal;
    }
    if (parseCoinPrize(coins, winnerCount) === null) return giveawayCoinsHint;
    if (claimWithinMs !== null) {
      return 'Coin prizes are paid automatically at the draw, so leave out `claim-within`.';
    }
  }

  const ping = pingRole(interaction, post, where.defaultPingRoleId);
  if (typeof ping === 'string') return ping;
  const winnerRole = options.getRole('winner-role');
  const winnerRoleIssue = winnerRole ? winnerRoleProblem(interaction, db, winnerRole) : undefined;
  if (winnerRoleIssue) return winnerRoleIssue;
  const sponsor = options.getUser('sponsor');
  if (sponsor?.bot) return "A bot can't sponsor a giveaway.";
  if (sponsor?.id === interaction.user.id) {
    return 'You already host it: pick someone else as the sponsor, or leave it out.';
  }

  const startInput = classic ? options.getString('start-in') : null;
  const startIn = startInput === null ? null : parseStartIn(startInput);
  if (startInput !== null && startIn === null) return `\`start-in\`: ${giveawayStartInHint}`;
  const repeatInput = classic ? options.getString('repeat') : null;
  const repeatEveryMs = repeatInput === null ? null : parseRepeat(repeatInput);
  if (repeatInput !== null && !repeatEveryMs) return 'Pick daily, weekly or monthly for `repeat`.';
  if (repeatEveryMs && coins !== null) return coinRepeatRefusal;
  const repeatIssue = repeatEveryMs ? repeatProblem(repeatEveryMs, durationMs) : undefined;
  if (repeatIssue) return repeatIssue;

  return {
    details: {
      creationId: interaction.id,
      guildId: interaction.guildId,
      channelId: post.channelId,
      hostId: interaction.user.id,
      prize,
      durationMs,
      description,
      kind,
      winnerCount,
      sponsorId: sponsor?.id ?? null,
      startsAt: startIn === null ? null : now + startIn,
      pingRoleId: ping.roleId,
      winnerRoleId: winnerRole?.id ?? null,
      coinPrize: coins,
      minAccountAgeMs,
      minMemberAgeMs,
      boostersOnly: options.getBoolean('boosters-only') ?? false,
      requireAllRoles: match === 'all',
      loyalty: classic && (options.getBoolean('loyalty') ?? where.defaultLoyalty),
      claimWithinMs,
      repeatEveryMs,
      roles,
    },
    ...(ping.note ? { note: ping.note } : {}),
  };
}

/** `/giveaway create` (`classic`) and `/giveaway drop` (`drop`). */
export async function giveawayCreateCommand(
  interaction: Cached,
  db: Db,
  kind: GiveawayKind,
  now = Date.now(),
) {
  const reject = (text: string) => interaction.reply(errorReply(text));
  const channel = postChannel(interaction);
  if (typeof channel === 'string') return reject(channel);
  const permissions = permissionsIn(interaction, channel);
  const settings = giveawaySettings(db, interaction.guildId);
  const refusal =
    giveawayStaffProblem(settings.managerRoleId, interaction.member, {
      id: channel.id,
      permissions: permissions.member,
    }) ?? quarantineRefusal(db, interaction.guildId, interaction.user.id);
  if (refusal) return reject(refusal);
  if (!permissions.bot?.has(botNeeds)) {
    return reject(
      `I need View Channel, Send Messages and Read Message History in <#${channel.id}>.`,
    );
  }
  const request = giveawayRequest(interaction, db, {
    kind,
    post: { channelId: channel.id, ...permissions },
    defaultPingRoleId: settings.pingRoleId,
    defaultLoyalty: settings.loyalty,
    now,
  });
  if (typeof request === 'string') return reject(request);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  // From here to the queue nothing awaits, so two creates can't both pass the live limit. A
  // retried interaction finds the giveaway it queued the first time, and is not refused by it.
  const queued = db
    .select({ id: giveaways.id })
    .from(giveaways)
    .where(eq(giveaways.creationId, interaction.id))
    .get();
  if (!queued && liveGiveawayCount(db, interaction.guildId) >= giveaway.maxLivePerServer) {
    const full = `This server already has ${giveaway.maxLivePerServer} giveaways scheduled or running. End or cancel one first.`;
    return interaction.editReply(cardReply(card(accents.error, full)));
  }
  const row = queueGiveaway(db, request.details, now);
  if (!queued) {
    void logMod(
      interaction.guildId,
      {
        type: 'giveaway_created',
        actorId: interaction.user.id,
        giveawayId: row.id,
        prize: row.prize,
        channelId: row.channelId,
        kind: row.kind,
        winnerCount: row.winnerCount,
        endsAt: (row.startsAt ?? now) + (row.durationMs ?? request.details.durationMs),
        startsAt: row.startsAt,
        coinPrize: row.coinPrize,
        repeatEveryMs: row.repeatEveryMs,
        sponsorId: row.sponsorId,
      },
      now,
    );
  }
  const name = row.kind === 'drop' ? 'Drop' : 'Giveaway';
  const start = row.startsAt === null ? null : Math.floor(row.startsAt / 1000);
  const text =
    start === null
      ? `${name} #${row.id} queued: it will open in <#${row.channelId}> in a moment.`
      : `${name} #${row.id} scheduled for <t:${start}:F> (<t:${start}:R>) in <#${row.channelId}>.`;
  return interaction.editReply(
    cardReply(card(accents.brand, ...(request.note ? [text, request.note] : [text]))),
  );
}
