import {
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  type PermissionsBitField,
} from 'discord.js';
import type { Db, DbOrTx } from '../../db/index.js';
import { quarantineRefusal } from '../antinuke/store.js';
import { durationText } from '../duration/index.js';
import { logMod } from '../logs/index.js';
import { staffText } from '../moderation/staff-text.js';
import { type ConfirmAction, confirmPrompt, holdConfirm } from '../ui/confirm.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { entrantsCard, type GiveawayListStatus, giveawayInfoCard, giveawayList } from './cards.js';
import {
  giveaway,
  giveawayCoinsHint,
  giveawayDescriptionHint,
  giveawayDurationHint,
  giveawayWinnersHint,
} from './config.js';
import {
  parseCoinPrize,
  parseGiveawayDescription,
  parseGiveawayDuration,
  parseGiveawayPrize,
  parseGiveawayWinners,
  parseRepeat,
  repeatText,
} from './inputs.js';
import { giveawayView } from './interactions.js';
import { withLoyalty } from './loyalty.js';
import { type RerollRefusal, rerollGiveaway } from './reroll.js';
import { giveawaySettings } from './settings.js';
import {
  activeGiveaways,
  cancelGiveaway,
  countEntrants,
  editGiveaway,
  endGiveawayNow,
  entrantsPage,
  type Giveaway,
  type GiveawayEdit,
  getGiveaway,
  removeEntrant,
  requestGiveawayCardRefresh,
  searchGiveaways,
} from './store.js';

/**
 * The `/giveaway` subcommands that act on an existing giveaway (end, cancel, reroll, edit,
 * entrants, remove, info) and `list`, plus the staff check every subcommand shares. Kept out of
 * `commands/` so Sapphire does not load them.
 */

type Cached = ChatInputCommandInteraction<'cached'>;
type CachedAny = Cached | AutocompleteInteraction<'cached'> | ButtonInteraction<'cached'>;

/** What the staff check reads of a member: guild-level permissions and roles. */
export interface GiveawayStaff {
  permissions: Readonly<PermissionsBitField>;
  roles: { cache: { has(roleId: string): boolean } };
}

/** A channel the bot and the member have permissions in. */
export interface PermissionsChannel {
  id: string;
  permissionsFor(member: GuildMember): Readonly<PermissionsBitField> | null;
}

/**
 * The member's and the bot's permissions in `channel`: Discord's own numbers when it is the
 * channel the command ran in, else computed from the cache.
 */
export function permissionsIn(interaction: CachedAny, channel: PermissionsChannel) {
  if (channel.id === interaction.channelId) {
    return { member: interaction.memberPermissions, bot: interaction.appPermissions };
  }
  const me = interaction.guild.members.me;
  return {
    member: channel.permissionsFor(interaction.member),
    bot: me ? channel.permissionsFor(me) : null,
  };
}

/**
 * Why the member can't host or manage giveaways in a channel, or undefined when they can. Staff
 * need Manage Messages at the server level, and View Channel and Manage Messages in the channel
 * (a cached `permissionsFor` keeps Manage Messages even where View Channel is denied); holders of
 * the server's giveaway manager role need only View Channel and Send Messages there. `channel` is
 * null for the server-level check alone, or when the giveaway's channel is gone.
 */
export function giveawayStaffProblem(
  managerRoleId: string | null,
  member: GiveawayStaff,
  channel: { id: string; permissions: Readonly<PermissionsBitField> | null } | null,
): string | undefined {
  const manager = managerRoleId !== null && member.roles.cache.has(managerRoleId);
  const staff = member.permissions.has(PermissionFlagsBits.ManageMessages);
  if (!staff && !manager) {
    const role = managerRoleId ? ` or the <@&${managerRoleId}> role` : '';
    return `Only server staff with Manage Messages at the server level${role} can manage giveaways.`;
  }
  if (!channel) return undefined;
  const { permissions } = channel;
  if (
    staff &&
    permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageMessages])
  ) {
    return undefined;
  }
  if (
    manager &&
    permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])
  ) {
    return undefined;
  }
  return manager
    ? `You need View Channel and Send Messages in <#${channel.id}> to manage giveaways there.`
    : `You need View Channel and Manage Messages in <#${channel.id}> to manage giveaways there.`;
}

/** Why a member without Manage Server can't put coins into a giveaway. */
export const coinPrizeRefusal =
  'Coin prizes need the Manage Server permission, as `/eco give` does.';

/** Why a coin giveaway can't repeat: every run would pay out its coins again. */
export const coinRepeatRefusal =
  "Coin giveaways can't repeat, since each run would pay out again. Start a new one when you want another.";

/** `giveawayStaffProblem` for a giveaway's channel, from the guild's channel cache. */
export function giveawayAccessProblem(
  interaction: CachedAny,
  managerRoleId: string | null,
  channelId: string,
) {
  const channel = interaction.guild.channels.cache.get(channelId);
  return giveawayStaffProblem(
    managerRoleId,
    interaction.member,
    channel ? { id: channel.id, permissions: permissionsIn(interaction, channel).member } : null,
  );
}

const giveawayNumber = /^\s*#?(\d{1,9})\s*$/u;

/** How many prize matches a typed `id` looks through for the one the member can manage. */
const prizeSearchLimit = 100;

/**
 * The giveaway an `id` option names among those `canManage` accepts: its number (`3` or `#3`,
 * what autocomplete fills in), or typed text that matches exactly one prize. A giveaway the
 * member can't manage answers as if it did not exist, so the answer reveals nothing about it.
 */
export function giveawayFromOption(
  db: DbOrTx,
  guildId: string,
  input: string,
  canManage: (row: Giveaway) => boolean,
): Giveaway | string {
  const number = giveawayNumber.exec(input);
  if (number) {
    const row = getGiveaway(db, guildId, Number(number[1]));
    return row && canManage(row)
      ? row
      : `There is no giveaway #${number[1]} you can manage in this server.`;
  }
  const found = input.trim()
    ? searchGiveaways(db, guildId, { text: input, limit: prizeSearchLimit }).filter(canManage)
    : [];
  const [row] = found;
  return row && found.length === 1
    ? row
    : 'Pick a giveaway from the list, or type its number such as `3`.';
}

/**
 * The giveaway the subcommand acts on, otherwise why not. The server-level staff check (and, for
 * a change, the anti-nuke quarantine) comes before the lookup, so a member who may not manage
 * giveaways learns nothing about which ones exist; the channel check is part of the lookup.
 */
function target(interaction: Cached, db: Db, change: boolean): Giveaway | string {
  const { managerRoleId } = giveawaySettings(db, interaction.guildId);
  const problem =
    giveawayStaffProblem(managerRoleId, interaction.member, null) ??
    (change ? quarantineRefusal(db, interaction.guildId, interaction.user.id) : undefined);
  if (problem) return problem;
  return giveawayFromOption(
    db,
    interaction.guildId,
    interaction.options.getString('id', true),
    (row) => !giveawayAccessProblem(interaction, managerRoleId, row.channelId),
  );
}

const done = (text: string) => cardReply(card(accents.brand, text), { ephemeral: true });

/** Why a giveaway that is no longer (or not yet) running can't be changed this way. */
function notRunning(row: Giveaway, verb: 'ended early' | 'cancelled' | 'edited'): string {
  const name = `Giveaway #${row.id}`;
  switch (row.status) {
    case 'ended':
      return verb === 'ended early'
        ? `${name} already ended. Use \`/giveaway reroll\` to draw new winners.`
        : `${name} already ended, so it can't be ${verb}.`;
    case 'cancelled':
      return `${name} was cancelled.`;
    case 'deleted':
      return `${name}'s post was deleted, so it is over.`;
    case 'publishing':
      return `${name} is being posted. Try again in a moment.`;
    case 'scheduled':
      return `${name} hasn't started yet. Cancel it instead.`;
    default:
      return `${name} is drawing its winners right now.`;
  }
}

const facts = (row: Giveaway) => ({
  giveawayId: row.id,
  prize: row.prize,
  channelId: row.channelId,
});

/** When the giveaway ends: its end once posted, else its planned start plus its duration. */
const plannedEnd = (row: Giveaway, now: number) =>
  row.endsAt ?? (row.startsAt ?? now) + (row.durationMs ?? 0);

/** `/giveaway end id`: the runner draws it on its next scan. */
export async function giveawayEndCommand(interaction: Cached, db: Db, now = Date.now()) {
  const row = target(interaction, db, true);
  if (typeof row === 'string') return interaction.reply(errorReply(row));
  const ended = endGiveawayNow(db, row, now);
  if (!ended) return interaction.reply(errorReply(notRunning(row, 'ended early')));
  void logMod(
    interaction.guildId,
    {
      type: 'giveaway_ended',
      actorId: interaction.user.id,
      ...facts(ended),
      winnerCount: ended.winnerCount,
      coinPrize: ended.coinPrize,
    },
    now,
  );
  const draw = ended.kind === 'classic' ? ': its winners are drawn in a moment' : '';
  return interaction.reply(done(`Giveaway #${ended.id} ends now${draw}.`));
}

/** A `/giveaway cancel` waiting for Confirm. */
interface CancelRequest {
  giveawayId: number;
}

const cancellable = (row: Giveaway) =>
  row.status === 'scheduled' || row.status === 'publishing' || row.status === 'open';

/** What the cancel prompt says: which giveaway, who is in it and that it is final. */
export function cancelPromptLines(row: Giveaway, entrants: number): string[] {
  const kind = row.kind === 'drop' ? 'drop' : 'giveaway';
  return [
    `**Cancel ${kind} #${row.id}?**`,
    `**Prize:** ${staffText(row.prize)} · in <#${row.channelId}>`,
    row.status === 'scheduled'
      ? "It hasn't started yet, so nobody has entered."
      : `**Entrants:** ${entrants.toLocaleString('en-US')}`,
    `Nobody wins it, and a cancelled ${kind} can't be reopened.${row.repeatEveryMs ? ' It will not repeat either.' : ''}`,
  ];
}

/** Confirm on the prompt: the staff checks again, then the giveaway is cancelled. */
export const giveawayCancelConfirm: ConfirmAction<CancelRequest> = {
  kind: 'giveaway',
  async run(interaction, { giveawayId }, db) {
    const now = Date.now();
    const { guildId } = interaction;
    const { managerRoleId } = giveawaySettings(db, guildId);
    const problem =
      giveawayStaffProblem(managerRoleId, interaction.member, null) ??
      quarantineRefusal(db, guildId, interaction.user.id);
    if (problem) return { ok: false, text: problem };
    const row = getGiveaway(db, guildId, giveawayId);
    if (!row || giveawayAccessProblem(interaction, managerRoleId, row.channelId)) {
      return {
        ok: false,
        text: `There is no giveaway #${giveawayId} you can manage in this server.`,
      };
    }
    const cancelled = cancelGiveaway(db, guildId, row.id, now);
    if (!cancelled) return { ok: false, text: notRunning(row, 'cancelled') };
    void logMod(
      guildId,
      { type: 'giveaway_cancelled', actorId: interaction.user.id, ...facts(cancelled) },
      now,
    );
    const series = cancelled.repeatEveryMs ? ' It will not repeat.' : '';
    return { ok: true, text: `Giveaway #${cancelled.id} cancelled.${series}` };
  },
};

/**
 * `/giveaway cancel id`: asks first, since `id` also matches prize text and a cancelled giveaway
 * stays cancelled. Confirm cancels it: no winners, the card says it was cancelled.
 */
export async function giveawayCancelCommand(interaction: Cached, db: Db, now = Date.now()) {
  const row = target(interaction, db, true);
  if (typeof row === 'string') return interaction.reply(errorReply(row));
  if (!cancellable(row)) return interaction.reply(errorReply(notRunning(row, 'cancelled')));
  const expiresAt = holdConfirm(
    giveawayCancelConfirm,
    interaction.id,
    { guildId: interaction.guildId, actorId: interaction.user.id, data: { giveawayId: row.id } },
    now,
  );
  return interaction.reply(
    cardReply(
      confirmPrompt('giveaway', interaction.id, {
        lines: cancelPromptLines(row, countEntrants(db, row)),
        label: row.kind === 'drop' ? 'Cancel drop' : 'Cancel giveaway',
        cancelLabel: 'Keep it',
        expiresAt,
      }),
      { ephemeral: true },
    ),
  );
}

/** What a refused reroll tells staff, from the giveaway as it is now. */
export function rerollRefusal(reason: RerollRefusal, row: Giveaway, replace?: string): string {
  const name = `giveaway #${row.id}`;
  switch (reason) {
    case 'not-ended':
      return row.status === 'cancelled' || row.status === 'deleted'
        ? notRunning(row, 'ended early')
        : `Giveaway #${row.id} hasn't ended yet. Use \`/giveaway end\` to close it now.`;
    case 'coins':
      return 'Coin prizes are paid at the draw and cannot be rerolled.';
    case 'drop':
      return 'A drop is won by grabbing it first, so it cannot be rerolled.';
    case 'no-eligible':
      return `Nobody else can win ${name}: every other entrant already won, left or no longer qualifies.`;
    case 'roles-gone':
      return `Nobody can win ${name}: a required role no longer exists in this server.`;
    case 'not-a-winner':
      return `${replace ? `<@${replace}>` : 'That member'} isn't a current winner of ${name}.`;
    case 'busy':
      return row.accessFailures > 0
        ? `I can't reach <#${row.channelId}>: I need View Channel, Send Messages and Read Message History there. The reroll will work once that is fixed.`
        : `The winners of ${name} are changing right now. Try again in a moment.`;
  }
}

/** `/giveaway reroll id [winner]`: every current winner, or only `winner`, is redrawn. */
export async function giveawayRerollCommand(
  interaction: Cached,
  db: Db,
  now = Date.now(),
  clock: () => number = Date.now,
) {
  const row = target(interaction, db, true);
  if (typeof row === 'string') return interaction.reply(errorReply(row));
  const replace = interaction.options.getUser('winner')?.id;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await rerollGiveaway(
    interaction.client,
    row,
    replace ? { replace, now, clock } : { now, clock },
  );
  if (!result.ok) {
    const current = getGiveaway(db, row.guildId, row.id) ?? row;
    const text = rerollRefusal(result.reason, current, replace);
    return interaction.editReply(cardReply(card(accents.error, text)));
  }
  const round = getGiveaway(db, row.guildId, row.id)?.round ?? row.round + 1;
  void logMod(
    interaction.guildId,
    {
      type: 'giveaway_rerolled',
      actorId: interaction.user.id,
      ...facts(row),
      replaced: result.replaced,
      winners: result.winners,
      round,
    },
    now,
  );
  const winners = result.winners.map((id) => `<@${id}>`).join(', ');
  const lines = [
    replace
      ? `${winners} replaces <@${replace}> in giveaway #${row.id}.`
      : `Rerolled giveaway #${row.id}. New winners: ${winners}.`,
  ];
  if (result.winners.length < result.replaced.length) {
    lines.push(
      `-# Only ${result.winners.length} of ${result.replaced.length} places could be redrawn: nobody else can win.`,
    );
  }
  return interaction.editReply(done(lines.join('\n')));
}

/** What `/giveaway edit` read from its options, or why an option is wrong. */
function editChanges(interaction: Cached, now: number): { edit: GiveawayEdit } | string {
  const { options } = interaction;
  const prize = options.getString('prize');
  const winners = options.getInteger('winners');
  const description = options.getString('description');
  const endsIn = options.getString('ends-in');
  const repeat = options.getString('repeat');
  const edit: GiveawayEdit = {};
  if (prize !== null) {
    const parsed = parseGiveawayPrize(prize);
    if (!parsed) return `Enter a prize of 1 to ${giveaway.maxPrizeLength} characters.`;
    edit.prize = parsed;
  }
  if (winners !== null) {
    const parsed = parseGiveawayWinners(winners);
    if (parsed === null) return giveawayWinnersHint;
    edit.winnerCount = parsed;
  }
  if (description !== null) {
    const parsed = parseGiveawayDescription(description);
    if (!parsed) return giveawayDescriptionHint;
    edit.description = parsed;
  }
  if (endsIn !== null) {
    const parsed = parseGiveawayDuration(endsIn);
    if (parsed === null) return `\`ends-in\`: ${giveawayDurationHint}`;
    edit.endsAt = now + parsed;
  }
  if (repeat !== null) {
    const parsed = parseRepeat(repeat);
    if (parsed === null) return 'Pick off, daily, weekly or monthly for `repeat`.';
    edit.repeatEveryMs = parsed || null;
  }
  if (Object.keys(edit).length === 0) {
    return 'Pick at least one thing to change: prize, winners, description, ends-in or repeat.';
  }
  return { edit };
}

/**
 * Why the edit can't apply to this giveaway, or undefined. Only members with Manage Server
 * (`mintsCoins`) can raise what a coin giveaway pays out, and a coin giveaway never repeats.
 */
function editProblem(
  row: Giveaway,
  edit: GiveawayEdit,
  mintsCoins: boolean,
  now: number,
): string | undefined {
  const live =
    row.status === 'scheduled' ||
    (row.status === 'open' && (row.endsAt === null || row.endsAt > now));
  if (!live) return notRunning(row, 'edited');
  if (row.kind === 'drop') {
    if (edit.winnerCount !== undefined && edit.winnerCount !== row.winnerCount) {
      return "A drop's number of winners is fixed once it is set up.";
    }
    if (edit.repeatEveryMs) return "A drop can't repeat.";
  }
  if (row.coinPrize !== null) {
    if (edit.repeatEveryMs) return coinRepeatRefusal;
    if (edit.winnerCount !== undefined) {
      if (edit.winnerCount > row.winnerCount && !mintsCoins) return coinPrizeRefusal;
      if (parseCoinPrize(row.coinPrize, edit.winnerCount) === null) return giveawayCoinsHint;
    }
  }
  const every = edit.repeatEveryMs === undefined ? row.repeatEveryMs : edit.repeatEveryMs;
  // Each repeat runs for the giveaway's duration, which a scheduled one takes from `ends-in`.
  const length =
    row.status === 'scheduled' && edit.endsAt !== undefined
      ? edit.endsAt - now
      : (row.durationMs ?? 0);
  return every ? repeatProblem(every, length) : undefined;
}

/** Why a giveaway running `durationMs` can't repeat every `everyMs`, or undefined when it can. */
export function repeatProblem(everyMs: number, durationMs: number): string | undefined {
  return durationMs < everyMs
    ? undefined
    : `A ${repeatText(everyMs)} giveaway must run for less than ${durationText(everyMs)}, so each run ends before the next starts.`;
}

/** The changes an edit made, as the reply lists them. */
function editSummary(row: Giveaway, edit: GiveawayEdit, now: number): string[] {
  const parts: string[] = [];
  if (edit.prize !== undefined) parts.push('prize');
  if (edit.winnerCount !== undefined) parts.push(`${row.winnerCount} winners`);
  if (edit.description !== undefined) parts.push('description');
  if (edit.endsAt !== undefined) {
    parts.push(`ends <t:${Math.floor(plannedEnd(row, now) / 1000)}:R>`);
  }
  if (edit.repeatEveryMs !== undefined) {
    parts.push(row.repeatEveryMs ? `repeats ${repeatText(row.repeatEveryMs)}` : 'no repeat');
  }
  return parts;
}

/** `/giveaway edit id [prize] [winners] [description] [ends-in] [repeat]` */
export async function giveawayEditCommand(interaction: Cached, db: Db, now = Date.now()) {
  const row = target(interaction, db, true);
  if (typeof row === 'string') return interaction.reply(errorReply(row));
  const changes = editChanges(interaction, now);
  if (typeof changes === 'string') return interaction.reply(errorReply(changes));
  const { edit } = changes;
  const mintsCoins = interaction.member.permissions.has(PermissionFlagsBits.ManageGuild);
  const problem = editProblem(row, edit, mintsCoins, now);
  if (problem) return interaction.reply(errorReply(problem));
  const edited = editGiveaway(db, interaction.guildId, row.id, edit, now);
  if (!edited) {
    const current = getGiveaway(db, row.guildId, row.id) ?? row;
    return interaction.reply(errorReply(notRunning(current, 'edited')));
  }
  const fields = [
    ...(edit.prize !== undefined ? (['prize'] as const) : []),
    ...(edit.description !== undefined ? (['description'] as const) : []),
    ...(edit.winnerCount !== undefined ? (['winnerCount'] as const) : []),
    ...(edit.endsAt !== undefined ? (['endsAt'] as const) : []),
    ...(edit.repeatEveryMs !== undefined ? (['repeat'] as const) : []),
  ];
  void logMod(
    interaction.guildId,
    {
      type: 'giveaway_edited',
      actorId: interaction.user.id,
      ...facts(edited),
      fields,
      ...(edit.prize !== undefined ? { previousPrize: row.prize } : {}),
      winnerCount: edited.winnerCount,
      endsAt: plannedEnd(edited, now),
      repeatEveryMs: edited.repeatEveryMs,
    },
    now,
  );
  const summary = editSummary(edited, edit, now).join(', ');
  return interaction.reply(done(`Giveaway #${edited.id} updated: ${summary}.`));
}

/** `/giveaway entrants id [page]`: the staff view of who entered, with their entries. */
export async function giveawayEntrantsCommand(interaction: Cached, db: Db, now = Date.now()) {
  const row = target(interaction, db, false);
  if (typeof row === 'string') return interaction.reply(errorReply(row));
  const page = Math.max(0, (interaction.options.getInteger('page') ?? 1) - 1);
  const list = entrantsPage(db, row, page, giveaway.entrantsPageSize);
  const shown = { ...list, rows: withLoyalty(db, row, list.rows, now) };
  return interaction.reply(
    cardReply(entrantsCard(giveawayView(db, row), page, shown), { ephemeral: true }),
  );
}

/**
 * `/giveaway remove id user`: staff take someone out of a running giveaway (or keep out someone
 * who has not entered); either way they cannot enter it again.
 */
export async function giveawayRemoveCommand(interaction: Cached, db: Db, now = Date.now()) {
  const row = target(interaction, db, true);
  if (typeof row === 'string') return interaction.reply(errorReply(row));
  const userId = interaction.options.getUser('user', true).id;
  const outcome = removeEntrant(db, row, userId, now);
  if (outcome === 'closed') {
    const notYet = row.status === 'scheduled' || row.status === 'publishing';
    return interaction.reply(
      errorReply(
        notYet
          ? `Giveaway #${row.id} hasn't opened yet: run this once it's running.`
          : `Giveaway #${row.id} is over, so its entrants can't change.`,
      ),
    );
  }
  if (outcome === 'already') {
    return interaction.reply(
      errorReply(`<@${userId}> is already kept out of giveaway #${row.id}.`),
    );
  }
  const wasEntered = outcome === 'removed';
  if (wasEntered) requestGiveawayCardRefresh(db, row, now);
  void logMod(
    interaction.guildId,
    {
      type: 'giveaway_entrant_removed',
      actorId: interaction.user.id,
      ...facts(row),
      userId,
      wasEntered,
    },
    now,
  );
  const text = wasEntered
    ? `Removed <@${userId}> from giveaway #${row.id}: they can't enter it again.`
    : `<@${userId}> hadn't entered giveaway #${row.id}, and now can't enter it.`;
  return interaction.reply(
    done(`${text}\n-# To keep them out of every giveaway, use \`/settings giveaways block\`.`),
  );
}

/** `/giveaway info id`: the giveaway's rules, status and winners, privately. */
export async function giveawayInfoCommand(interaction: Cached, db: Db, now = Date.now()) {
  const row = target(interaction, db, false);
  if (typeof row === 'string') return interaction.reply(errorReply(row));
  return interaction.reply(
    cardReply(giveawayInfoCard(giveawayView(db, row), now), { ephemeral: true }),
  );
}

export const giveawayListStatuses = [
  'running',
  'scheduled',
  'ended',
] as const satisfies readonly GiveawayListStatus[];

/** How many ended giveaways `/giveaway list status:ended` pages through, newest first. */
const endedListLimit = 200;

function listRows(db: DbOrTx, guildId: string, status: GiveawayListStatus): Giveaway[] {
  if (status === 'ended') {
    return searchGiveaways(db, guildId, { statuses: ['ended'], limit: endedListLimit });
  }
  const scheduled = status === 'scheduled';
  return activeGiveaways(db, guildId).filter((row) => (row.status === 'scheduled') === scheduled);
}

/**
 * `/giveaway list [status] [page]`: the server's giveaways in channels the member can view and
 * read, privately. Anyone can list them.
 */
export async function giveawayListCommand(interaction: Cached, db: Db, now = Date.now()) {
  const choice = interaction.options.getString('status');
  const status = giveawayListStatuses.find((name) => name === choice) ?? 'running';
  const rows = listRows(db, interaction.guildId, status).filter((row) =>
    interaction.guild.channels.cache
      .get(row.channelId)
      ?.permissionsFor(interaction.member)
      ?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]),
  );
  const page = interaction.options.getInteger('page') ?? 1;
  return interaction.reply(cardReply(giveawayList(rows, page, now, status), { ephemeral: true }));
}
