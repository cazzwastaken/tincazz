import { randomInt } from 'node:crypto';
import { container } from '@sapphire/framework';
import type { APIGuildMember, Client, RESTGetAPIChannelMessageResult } from 'discord.js';
import type { Db } from '../../db/index.js';
import { track } from '../../shutdown.js';
import { logEconomy, logMod } from '../logs/send.js';
import { announcementMessage, type GiveawayView, showsGiveaway, winnerDm } from './cards.js';
import { giveaway } from './config.js';
import {
  editGiveawayCard,
  entryReaction,
  fetchGiveawayMessage,
  fetchMember,
  type GiveawayPost,
  isCardEditLimited,
  isGiveawayAccessError,
  isGiveawayMessageGone,
  isRoleUnusable,
  legacyReactors,
  memberPages,
  postAnnouncement,
  recoverOrPostGiveaway,
  sendDirectMessage,
  setMemberRole,
} from './discord.js';
import { drawVerified, type PoolEntry, poolFingerprint } from './draw.js';
import { drawPool } from './loyalty.js';
import {
  evaluateEntry,
  factsFromApiMember,
  rejoinedSince,
  unreachableRequiredRoles,
} from './requirements.js';
import { giveawayBlocklist, giveawaySettings } from './settings.js';
import {
  canRedrawClaims,
  cardRefreshAt,
  countEntrants,
  dueGiveaways,
  entryOf,
  expiredClaims,
  type Giveaway,
  type GiveawayChanges,
  type GiveawayWinner,
  getGiveaway,
  giveawayOpenedAt,
  giveawayRules,
  giveawayWinners,
  importLegacyEntries,
  markAnnounced,
  markDmAttempted,
  nextClaimDeadline,
  type Redraw,
  recordClaimRedraw,
  recordDraw,
  refreshPendingGiveaways,
  renewClaimWindows,
  spawnRepeat,
  startScheduled,
  updateGiveaway,
} from './store.js';

/** One sync of one giveaway. */
interface Run {
  client: Client<true>;
  db: Db;
  /** When this sync started; a draw moves it to when its result is recorded. */
  now: number;
  /** The time now, read again after a draw, which can take a while. */
  clock: () => number;
  /** The giveaway as this sync last read or wrote it. */
  row: Giveaway;
  /**
   * This sync's draw found deleted required roles that rule everyone out: its card and
   * announcement say so. Never worked out again later, when a role deleted since could be blamed.
   */
  rolesGone: boolean;
  /**
   * The `nextSyncAt` this sync holds the giveaway at (its retry time if it stops midway). Any
   * other value means something asked for a sync while this one ran: an entry, an edit, a claim.
   */
  lease: number | null;
}

/** Status steps one sync may take (publish, then render; draw, then deliver; claim redraws). */
const maxSteps = 8;

/**
 * Brings one giveaway forward as far as it can go now: starts it when scheduled, posts its card,
 * keeps the card current, draws it when due and then delivers the result (card, announcement,
 * DMs, winner role, repeat, claim deadlines). Every step can run again after a crash: what is
 * done is recorded before or with its effect. A failure re-arms `nextSyncAt` and throws.
 */
export async function syncGiveaway(
  client: Client<true>,
  db: Db,
  row: Pick<Giveaway, 'guildId' | 'id'>,
  now: number,
  clock: () => number = () => now,
): Promise<void> {
  const current = getGiveaway(db, row.guildId, row.id);
  if (!current) return;
  const run: Run = { client, db, now, clock, row: current, rolesGone: false, lease: null };
  try {
    for (let step = 0; step < maxSteps; step++) {
      const fresh = getGiveaway(db, row.guildId, row.id);
      if (!fresh) return;
      run.row = fresh;
      if (!(await advance(run))) return;
    }
  } catch (error) {
    if (isGiveawayMessageGone(error)) {
      forgetPost(run);
      return;
    }
    retryLater(run, error);
    throw error;
  }
}

/** One step for the giveaway's status; true when the status moved on and another step follows. */
async function advance(run: Run): Promise<boolean> {
  switch (run.row.status) {
    case 'scheduled':
      return start(run);
    case 'publishing':
      hold(run);
      return publish(run);
    case 'open': {
      hold(run);
      const { endsAt, legacyReactions } = run.row;
      if (legacyReactions) return importReactions(run);
      if (endsAt === null) throw new Error('Missing giveaway end');
      return run.now >= endsAt ? draw(run) : refreshOpenCard(run, endsAt);
    }
    case 'ended':
      hold(run);
      return deliver(run);
    case 'cancelled':
      return closeCancelled(run);
    case 'deleted':
      return false;
  }
}

// --- Scheduling ---------------------------------------------------------------------------------

/** When a failed or interrupted sync runs again: an open giveaway never later than its draw. */
function retryAt(row: Giveaway, now: number): number {
  if (row.status === 'publishing') return now + giveaway.publishRetryMs;
  const retry = now + giveaway.retryMs;
  return row.status === 'open' && row.endsAt !== null && row.endsAt > now
    ? Math.min(row.endsAt, retry)
    : retry;
}

/** Holds the giveaway for this sync: the scan leaves it alone until the retry time. */
function hold(run: Run): void {
  const lease = retryAt(run.row, run.now);
  const held = updateGiveaway(run.db, run.row, { nextSyncAt: lease });
  if (!held) return;
  run.row = held;
  run.lease = lease;
}

const earliest = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.min(a, b);

/**
 * Ends the sync: the giveaway is due again at `at` (null: nothing left to do), or sooner when
 * something asked for a sync while this one ran.
 */
function schedule(run: Run, at: number | null): void {
  const { db, row } = run;
  const fresh = getGiveaway(db, row.guildId, row.id);
  if (fresh?.status !== row.status) return;
  const asked = fresh.nextSyncAt === run.lease ? null : fresh.nextSyncAt;
  updateGiveaway(db, fresh, { nextSyncAt: earliest(at, asked), accessFailures: 0 });
}

/**
 * Records that the card shows `run.row` (with `changes`), unless the giveaway changed while the
 * edit was in flight: then the card stays dirty for the sync that change asked for.
 */
function cardSynced(run: Run, changes: GiveawayChanges = {}): boolean {
  const { db, row } = run;
  const fresh = getGiveaway(db, row.guildId, row.id);
  if (!fresh) return false;
  run.row = fresh;
  if (
    fresh.status !== row.status ||
    fresh.round !== row.round ||
    fresh.cardSyncedAt !== row.cardSyncedAt ||
    fresh.nextSyncAt !== run.lease
  ) {
    return false;
  }
  const synced = updateGiveaway(db, fresh, {
    ...changes,
    cardSyncedAt: run.now,
    accessFailures: 0,
  });
  if (!synced) return false;
  run.row = synced;
  return true;
}

/**
 * The soonest the card may be edited: now, except that a post older than `giveaway.oldCardMs`
 * (whose edits Discord limits, 30046) waits `oldCardRefreshMs` after its last edit.
 */
function cardEditAt(row: Giveaway, now: number): number {
  const openedAt = giveawayOpenedAt(row);
  if (row.cardSyncedAt === null || openedAt === null || now - openedAt < giveaway.oldCardMs) {
    return now;
  }
  return Math.max(now, row.cardSyncedAt + giveaway.oldCardRefreshMs);
}

/** The post is gone: an unfinished giveaway goes with it; a finished one just stops syncing. */
function forgetPost(run: Run): void {
  const { row } = run;
  updateGiveaway(run.db, row, {
    status: row.status === 'ended' || row.status === 'cancelled' ? row.status : 'deleted',
    nextSyncAt: null,
    accessFailures: 0,
  });
}

/** Access errors back off from `accessRetryMs`, doubling up to `maxAccessRetryMs`. */
function retryLater(run: Run, error: unknown): void {
  const { row, now } = run;
  const accessFailures = row.accessFailures + Number(isGiveawayAccessError(error));
  const backoff = Math.min(
    giveaway.accessRetryMs * 2 ** Math.min(accessFailures - 1, 4),
    giveaway.maxAccessRetryMs,
  );
  updateGiveaway(run.db, row, {
    accessFailures,
    nextSyncAt: accessFailures > 0 ? now + backoff : retryAt(row, now),
  });
}

// --- Cards --------------------------------------------------------------------------------------

function postOf(row: Giveaway): GiveawayPost {
  if (row.messageId === null) throw new Error('Missing giveaway message ID');
  return { channelId: row.channelId, messageId: row.messageId };
}

function viewOf(db: Db, row: Giveaway, entryCount: number): GiveawayView {
  return {
    row,
    rules: giveawayRules(db, row.guildId, row.id),
    entryCount,
    winners: giveawayWinners(db, row.guildId, row.id),
  };
}

/** Edits the card; false when Discord limits edits for now (30046 and the write rate limits). */
async function editCard(run: Run, view: GiveawayView): Promise<boolean> {
  try {
    await editGiveawayCard(run.client, postOf(run.row), view);
    return true;
  } catch (error) {
    if (isCardEditLimited(error)) return false;
    throw error;
  }
}

/** When the post became this giveaway's card, or null when it is not its card yet. */
function publishedAt(message: RESTGetAPIChannelMessageResult, id: number): number | null {
  if (!showsGiveaway(message, id)) return null;
  const at = Date.parse(message.edited_timestamp ?? '');
  return Number.isFinite(at) ? at : null;
}

// --- Steps --------------------------------------------------------------------------------------

/** A scheduled giveaway waits for its start, then publishes with a fresh creation ID. */
function start(run: Run): boolean {
  const { db, row, now } = run;
  if (row.startsAt !== null && row.startsAt > now) {
    updateGiveaway(db, row, { nextSyncAt: row.startsAt });
    return false;
  }
  startScheduled(db, row, now);
  return true;
}

/**
 * Posts the setup note (with the ping), edits it into the card and opens the giveaway: its time
 * runs from the edit, when people can first see the card. An edit made before a crash is read
 * back from the post instead of redone.
 */
async function publish(run: Run): Promise<boolean> {
  const { client, db } = run;
  let row = run.row;
  let openedAt: number | null = null;
  if (row.messageId === null) {
    const saved = updateGiveaway(db, row, {
      messageId: await recoverOrPostGiveaway(client, row),
    });
    if (!saved) return true;
    row = saved;
  } else {
    const message = await fetchGiveawayMessage(client, postOf(row));
    if (message.author.id !== client.user.id) {
      forgetPost(run);
      return false;
    }
    openedAt = publishedAt(message, row.id);
  }
  run.row = row;
  if (openedAt === null) {
    const card = await editGiveawayCard(client, postOf(row), viewOf(db, row, 0));
    openedAt = publishedAt(card, row.id);
  }
  if (openedAt === null || row.durationMs === null) {
    throw new Error('Missing giveaway publication data');
  }
  // The card went up without its end time: the next step renders it with the end.
  updateGiveaway(db, row, {
    status: 'open',
    endsAt: openedAt + row.durationMs,
    startsAt: null,
    entryCount: 0,
    cardSyncedAt: null,
    accessFailures: 0,
  });
  return true;
}

/** A pre-button giveaway: its 🎉 reactors become entrants once, then the card gets the button. */
async function importReactions(run: Run): Promise<boolean> {
  const { client, db, row, now } = run;
  const post = postOf(row);
  const message = await fetchGiveawayMessage(client, post);
  const reaction = message.reactions?.find(({ emoji }) => entryReaction(emoji));
  const reactors = await legacyReactors(client, { ...post, hostId: row.hostId }, reaction);
  importLegacyEntries(db, row, reactors, now);
  return true;
}

/**
 * Keeps an open card current: re-rendered only when it is dirty (never synced, or the entry
 * count moved), and an old post no sooner than `oldCardRefreshMs` after its last edit.
 */
async function refreshOpenCard(run: Run, endsAt: number): Promise<boolean> {
  const { db, now } = run;
  const row = run.row;
  const entryCount = countEntrants(db, row);
  if (row.cardSyncedAt !== null && row.entryCount === entryCount) {
    schedule(run, endsAt);
    return false;
  }
  const editAt = cardEditAt(row, now);
  if (editAt > now) {
    schedule(run, Math.min(editAt, endsAt));
    return false;
  }
  if (!(await editCard(run, viewOf(db, row, entryCount)))) {
    schedule(run, Math.min(now + giveaway.oldCardRefreshMs, endsAt));
    return false;
  }
  const moved = cardSynced(run, { entryCount }) && countEntrants(db, run.row) !== entryCount;
  schedule(run, moved ? Math.min(cardRefreshAt(run.row, now), endsAt) : endsAt);
  return false;
}

/**
 * The required roles deleted from the server when that leaves no entrant able to qualify (empty
 * otherwise, and whenever the bot cannot tell: only an available server's role cache is trusted).
 */
function goneRequiredRoles(client: Client<true>, db: Db, row: Giveaway): string[] {
  const guild = client.guilds.cache.get(row.guildId);
  if (!guild?.available) return [];
  const rules = giveawayRules(db, row.guildId, row.id);
  return unreachableRequiredRoles(row, rules, (roleId) => guild.roles.cache.has(roleId));
}

/**
 * Draws up to `count` winners from `pool`, weighted by entries. Each pick is confirmed first:
 * still entered, still in the server (fetched over REST) without having left since they entered,
 * and still meeting the rules, bypass roles honoured and blocks never; a pick that fails is dropped
 * and another drawn. After `giveaway.maxRefusedPicks` of those the server's member list cuts the
 * rest of the pool down to who qualifies (when that takes fewer requests than one per entrant).
 * Nobody is fetched when deleted required roles rule everyone out: `missingRoleIds` names them
 * (else it is empty). Any lookup error other than a departed member throws, so nobody is skipped over a passing failure.
 */
export async function drawWinners(
  client: Client<true>,
  db: Db,
  row: Giveaway,
  pool: readonly PoolEntry[],
  count: number,
  now: number,
): Promise<{ winners: string[]; missingRoleIds: string[] }> {
  const missingRoleIds = goneRequiredRoles(client, db, row);
  if (missingRoleIds.length > 0) return { winners: [], missingRoleIds };
  const rules = giveawayRules(db, row.guildId, row.id);
  const blocks = giveawayBlocklist(db, row.guildId);
  const qualifies = (userId: string, member: APIGuildMember) => {
    const entry = entryOf(db, row, userId);
    if (!entry) return false;
    const facts = factsFromApiMember(member);
    if (rejoinedSince(row, entry, facts.joinedAt)) return false;
    return evaluateEntry(row, rules, blocks, facts, now).ok;
  };
  const narrow = async (rest: readonly PoolEntry[]) => {
    const members = client.guilds.cache.get(row.guildId)?.memberCount;
    if (members !== undefined && rest.length <= Math.ceil(members / giveaway.memberPageSize)) {
      return rest;
    }
    const waiting = new Set(rest.map((entry) => entry.userId));
    const eligible = new Set<string>();
    for await (const page of memberPages(client, row.guildId)) {
      for (const member of page) {
        const userId = member.user.id;
        if (waiting.has(userId) && qualifies(userId, member)) eligible.add(userId);
      }
    }
    return rest.filter((entry) => eligible.has(entry.userId));
  };
  const winners = await drawVerified(
    pool,
    count,
    (max) => randomInt(max),
    async (userId) => {
      if (!entryOf(db, row, userId)) return false;
      const member = await fetchMember(client, row.guildId, userId);
      return member !== null && qualifies(userId, member);
    },
    { after: giveaway.maxRefusedPicks, narrow },
  );
  return { winners, missingRoleIds };
}

/**
 * The draw: winners, coins and the end are recorded together, then logged. The post is checked
 * first: one deleted while the bot was away sent no event, and its giveaway is dropped (the gone
 * error), with nothing drawn or paid.
 */
async function draw(run: Run): Promise<boolean> {
  const { client, db, row, now } = run;
  await fetchGiveawayMessage(client, postOf(row));
  const pool = drawPool(db, row, now);
  const { winners, missingRoleIds } = await drawWinners(
    client,
    db,
    row,
    pool,
    row.winnerCount,
    now,
  );
  const poolHash = poolFingerprint(pool);
  // Claim windows run from here, not from before a slow draw.
  run.now = run.clock();
  const ended = recordDraw(db, row, { winners, entryCount: pool.length, poolHash }, run.now);
  if (!ended) return true;
  run.rolesGone = missingRoleIds.length > 0;
  void logMod(row.guildId, {
    type: 'giveaway_ended',
    actorId: null,
    giveawayId: row.id,
    prize: row.prize,
    channelId: row.channelId,
    winnerCount: row.winnerCount,
    winners,
    entryCount: pool.length,
    coinPrize: row.coinPrize,
    poolHash,
    ...(missingRoleIds.length > 0 ? { missingRoleIds } : {}),
  });
  if (row.coinPrize !== null && winners.length > 0) {
    void logEconomy(row.guildId, {
      type: 'giveaway_payout',
      giveawayId: row.id,
      prize: row.prize,
      coinsEach: row.coinPrize,
      winners,
      total: row.coinPrize * winners.length,
    });
  }
  return true;
}

/**
 * Delivers an ended giveaway's result, each part once: the ended card; then each round not yet
 * announced, in order: the winner role (given to its winners, taken from those it replaced), its
 * announcement, `markAnnounced`, its winner DMs (when the server turned them on); then the next run
 * of a repeating giveaway, and redraws for claim windows that ran out. A crash between two steps
 * loses nothing: role writes are idempotent and redone, the announcement nonce makes a repost the
 * same message, and DMs (stamped one by one) are picked up for every announced round. Claim windows
 * of rounds still to announce start again at each try, before the card that shows them.
 */
async function deliver(run: Run): Promise<boolean> {
  const { db, now } = run;
  run.row = renewClaimWindows(db, run.row, run.clock());
  let cardDueAt: number | null = null;
  if (run.row.cardSyncedAt === null) {
    const editAt = cardEditAt(run.row, now);
    if (editAt > now) cardDueAt = editAt;
    else {
      try {
        if (
          await editCard(run, {
            ...viewOf(db, run.row, run.row.entryCount ?? 0),
            rolesGone: run.rolesGone,
          })
        )
          cardSynced(run);
        else cardDueAt = now + giveaway.oldCardRefreshMs;
      } catch (error) {
        // A deleted post leaves nothing to edit; the winners are still announced.
        if (!isGiveawayMessageGone(error)) throw error;
        cardSynced(run);
      }
    }
  }

  const row = run.row;
  const dms = giveawaySettings(db, row.guildId).dmWinners;
  // DMs a crash cut off after their round was announced.
  if (dms) await sendWinnerDms(run, row.announcedRound);
  let roleId = row.winnerRoleId;
  for (let round = row.announcedRound + 1; round <= row.round; round++) {
    if (roleId !== null && !(await updateWinnerRole(run, roleId, round))) roleId = null;
    await announce(run, round);
    markAnnounced(db, row, round);
    if (dms) await sendWinnerDms(run, round);
  }
  if (row.repeatEveryMs !== null && row.repeatedAt === null) spawnRepeat(db, row, now);

  const expired = expiredClaims(db, row, now);
  if (expired.length > 0) {
    await redrawClaims(run, expired);
    return true;
  }
  schedule(run, earliest(nextClaimDeadline(db, row), cardDueAt));
  return false;
}

/**
 * Posts a round's winners as a reply to the card (nonce: once per round). A round a later one
 * already replaced in full has no winner left to announce and is skipped.
 */
async function announce(run: Run, round: number): Promise<void> {
  const { client, db, row } = run;
  const view = viewOf(db, row, row.entryCount ?? 0);
  const standing = view.winners.some(
    (winner) => winner.round === round && winner.state !== 'replaced',
  );
  if (round < row.round && !standing) return;
  try {
    await postAnnouncement(
      client,
      row,
      round,
      announcementMessage({ ...view, rolesGone: run.rolesGone }, round),
    );
  } catch (error) {
    // The channel is gone: there is nowhere to announce.
    if (!isGiveawayMessageGone(error)) throw error;
  }
}

/**
 * DMs the standing winners of rounds up to `round` not DMed yet, best effort: each DM is stamped
 * before it is sent, so it is never sent twice, and a refusal (closed DMs, 50007) is never retried.
 * A winner a later round already replaced gets none.
 */
async function sendWinnerDms(run: Run, round: number): Promise<void> {
  const { client, db, row, now } = run;
  const winners = giveawayWinners(db, row.guildId, row.id);
  const due = winners.filter(
    (winner) =>
      winner.round <= round &&
      winner.state !== 'replaced' &&
      winner.dmAt === null &&
      now - winner.drawnAt <= giveaway.dmWindowMs,
  );
  if (due.length === 0) return;
  const view = viewOf(db, row, row.entryCount ?? 0);
  const guild = client.guilds.cache.get(row.guildId);
  const server = guild?.name ?? '';
  // Cached names only: the DM is not worth a REST call for the host.
  const host = client.users.cache.get(row.hostId);
  const hostName =
    guild?.members.cache.get(row.hostId)?.displayName ?? host?.globalName ?? host?.username;
  for (const winner of due) {
    if (!markDmAttempted(db, row, winner.userId, now)) continue;
    try {
      await sendDirectMessage(client, winner.userId, winnerDm(view, winner, server, hostName));
    } catch {
      container.logger.debug(
        `Giveaway #${row.id} in guild ${row.guildId}: could not DM winner ${winner.userId}`,
      );
    }
  }
}

/**
 * Takes the winner role from the winners `round` replaced and gives it to its standing winners
 * (one a later round replaced gets none), best effort. False when the bot cannot manage the role
 * (missing permission, role gone): nothing else is tried with it.
 */
async function updateWinnerRole(run: Run, roleId: string, round: number): Promise<boolean> {
  const { client, db, row } = run;
  const winners = giveawayWinners(db, row.guildId, row.id);
  const drawn = winners.filter((winner) => winner.round === round);
  // The round's redraw replaced its winners at the moment it drew the new ones.
  const drawnAt = drawn[0]?.drawnAt;
  const retired = winners.filter(
    (winner) => winner.state === 'replaced' && winner.replacedAt === drawnAt,
  );
  const changes = [
    ...retired.map((winner) => ({ userId: winner.userId, add: false })),
    ...drawn
      .filter((winner) => winner.state !== 'replaced')
      .map((winner) => ({ userId: winner.userId, add: true })),
  ];
  for (const { userId, add } of changes) {
    try {
      await setMemberRole(
        client,
        { guildId: row.guildId, userId, roleId },
        add,
        add ? `Won giveaway #${row.id}` : `Replaced as winner of giveaway #${row.id}`,
      );
    } catch (error) {
      container.logger.debug(
        `Giveaway #${row.id} in guild ${row.guildId}: could not ${add ? 'give' : 'remove'} winner role ${roleId} for ${userId}`,
      );
      if (isRoleUnusable(error)) return false;
    }
  }
  return true;
}

/**
 * Replaces winners whose claim window ran out with people never drawn before. Each winner's own
 * round decides, not the giveaway's: one drawn in a round up to `giveaway.maxClaimRedraws` was
 * told the prize goes to someone else, even when staff rerolls moved the giveaway past that
 * round since (later rounds get no deadline, so redraws stay bounded). Those no one can replace
 * keep their place, and their deadline is cleared so nothing retries them.
 */
async function redrawClaims(run: Run, expired: readonly GiveawayWinner[]): Promise<void> {
  const { client, db, row, now } = run;
  const redrawable = expired.filter((winner) => canRedrawClaims(winner));
  let redraw: Redraw = { replaced: [], winners: [], poolHash: row.poolHash };
  if (redrawable.length > 0) {
    // As for the draw: a post deleted while the bot was away stops the giveaway here.
    await fetchGiveawayMessage(client, postOf(row));
    const drawnBefore = new Set(giveawayWinners(db, row.guildId, row.id).map((w) => w.userId));
    const pool = drawPool(db, row, now, drawnBefore);
    const { winners } = await drawWinners(client, db, row, pool, redrawable.length, now);
    if (winners.length > 0) {
      redraw = {
        replaced: redrawable.slice(0, winners.length).map((winner) => winner.userId),
        winners,
        poolHash: poolFingerprint(pool),
      };
    }
  }
  run.now = run.clock();
  const next = recordClaimRedraw(db, row, redraw, now, run.now);
  if (next && redraw.winners.length > 0) {
    void logMod(row.guildId, {
      type: 'giveaway_rerolled',
      actorId: null,
      giveawayId: row.id,
      prize: row.prize,
      channelId: row.channelId,
      replaced: redraw.replaced,
      winners: redraw.winners,
      round: next.round,
      poolHash: redraw.poolHash,
    });
  }
}

/**
 * A cancelled giveaway's card says so. One cancelled while scheduled was never posted; one
 * cancelled while publishing still posts its note (without the ping) to show it.
 */
async function closeCancelled(run: Run): Promise<boolean> {
  const { client, db, now } = run;
  if (run.row.messageId === null && run.row.startsAt !== null) {
    updateGiveaway(db, run.row, { nextSyncAt: null, accessFailures: 0 });
    return false;
  }
  hold(run);
  if (run.row.messageId === null) {
    const saved = updateGiveaway(db, run.row, {
      messageId: await recoverOrPostGiveaway(client, run.row),
    });
    if (!saved) return true;
    run.row = saved;
  }
  const row = run.row;
  if (row.cardSyncedAt === null) {
    const editAt = cardEditAt(row, now);
    if (editAt > now) {
      schedule(run, editAt);
      return false;
    }
    if (!(await editCard(run, viewOf(db, row, countEntrants(db, row))))) {
      schedule(run, now + giveaway.oldCardRefreshMs);
      return false;
    }
    cardSynced(run);
  }
  schedule(run, null);
  return false;
}

// --- Scan ---------------------------------------------------------------------------------------

export function startGiveaways(client: Client<true>): () => void {
  const { db, logger } = container;
  const inFlight = new Set<string>();
  refreshPendingGiveaways(db, Date.now());

  const scan = () => {
    if (!client.isReady() || inFlight.size >= giveaway.maxConcurrentSyncs) return;
    try {
      const now = Date.now();
      for (const row of dueGiveaways(db, now, giveaway.maxConcurrentSyncs)) {
        const key = `${row.guildId}:${row.id}`;
        if (inFlight.has(key)) continue;
        if (inFlight.size >= giveaway.maxConcurrentSyncs) break;
        inFlight.add(key);
        void track(syncGiveaway(client, db, row, now, Date.now))
          .catch((error) =>
            logger.warn(`Giveaway #${row.id} in guild ${row.guildId} sync failed`, error),
          )
          .finally(() => inFlight.delete(key));
      }
    } catch (error) {
      logger.warn('Giveaway scan failed', error);
    }
  };

  scan();
  const timer = setInterval(scan, giveaway.scanMs);
  timer.unref();
  return () => clearInterval(timer);
}
