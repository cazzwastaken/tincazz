/** Induction: a reacted-to message that qualifies gets its card in the hall. */
import { MessageType } from 'discord.js';
import { honeypot } from '../honeypot/store.js';
import { blockedReasons, missingPermissions, noticedReasons } from './blocked.js';
import { type HallCardInput, hallCard, hallRenderHash } from './cards.js';
import { hallOfFame as config } from './config.js';
import { eligibility } from './eligibility.js';
import {
  type HallChannelInfo,
  type HallPost,
  type HallSourceMessage,
  hallErrorKind,
} from './port.js';
import { deleteHallCard, findPostedCard } from './recover.js';
import {
  attachImages,
  cardInput,
  downloadImages,
  type Tallied,
  tallyReactors,
  uploadedImageIds,
} from './runner-cards.js';
import { type HallJob, type HallState, keyOf } from './runner-state.js';
import { mightQualify, normalReactionTotal, reactionsNeeded } from './score.js';
import {
  beginHallDelete,
  claimHallEntry,
  type HallEntry,
  hallAllowedChannels,
  hallSettings,
  markHallPosted,
  releaseHallClaim,
} from './store.js';

/**
 * After a send that may or may not have reached Discord: the id of our card in the hall when it
 * did. Otherwise undefined, and the claim stays `publishing` for the hourly recovery (which
 * checks again once the claim is stale) so a retry cannot post twice.
 */
async function adoptAfterAmbiguousSend(
  state: HallState,
  claim: HallEntry,
): Promise<string | undefined> {
  const { logger } = state;
  try {
    const found = await findPostedCard(state, claim);
    if (found === undefined) {
      logger.warn(
        `Hall of Fame cannot tell whether the card of ${claim.messageId} was sent, keeping the claim`,
      );
    }
    return found;
  } catch (error) {
    logger.warn(`Hall of Fame could not look for the card of ${claim.messageId}`, error);
    return undefined;
  }
}

/** Inducts a message with no entry yet, when it qualifies. Call it with the message's lock held. */
export async function induct(state: HallState, job: HallJob): Promise<void> {
  const {
    db,
    discord,
    logger,
    now,
    debouncer,
    counters,
    lastSync,
    lastCount,
    breakdowns,
    rechecks,
    noteFailure,
    isFailing,
    authorFacts,
    sourceDeleted,
    noticeBlocked,
    channelInfo,
    discardHallMessage,
  } = state;
  const { guildId, channelId, messageId } = job;
  const key = keyOf(guildId, messageId);
  const settings = hallSettings(db, guildId);
  const hallChannelId = settings.channelId;
  if (hallChannelId === undefined) return;
  if (isFailing(channelId) || isFailing(hallChannelId)) return;

  let source = await channelInfo(guildId, channelId);
  let hall = await channelInfo(guildId, hallChannelId);
  const allowed = hallAllowedChannels(db, guildId);
  const potId = honeypot(db, guildId).channelId;
  const check = (from: HallChannelInfo, to: HallChannelInfo) =>
    eligibility(
      settings,
      allowed,
      potId,
      from.facts,
      to.facts,
      { bot: false, webhook: false },
      MessageType.Default,
    );

  let before = source && hall ? check(source, hall) : undefined;
  if (before?.ok === false && before.reason === 'audience-mismatch') {
    const pairKey = `${guildId}:${channelId}:${hallChannelId}`;
    let retry = rechecks.get(pairKey);
    if (retry === undefined) {
      const pending = Promise.all([
        channelInfo(guildId, channelId, true),
        channelInfo(guildId, hallChannelId, true),
      ]);
      rechecks.set(pairKey, pending);
      // Keep the limit without retaining snapshots of the channel permissions.
      void pending.then(() => {
        if (rechecks.get(pairKey) === pending) rechecks.set(pairKey, true);
      });
      retry = pending;
    }
    if (retry !== true) {
      [source, hall] = await retry;
      before = source && hall ? check(source, hall) : undefined;
    }
  }
  if (!source || !hall || !before) {
    // Only a refusal is remembered as failing; a passing network error is not worth a notice.
    const gone = !source ? channelId : hallChannelId;
    if (isFailing(gone)) noticeBlocked(job, [`I can't see <#${gone}>.`]);
    return;
  }

  if (!before.ok) {
    if (noticedReasons.includes(before.reason)) {
      noticeBlocked(job, blockedReasons(before.reason, source.facts, hall.facts));
    }
    return;
  }
  if (!source.can.view || !source.can.readHistory) {
    noteFailure(channelId);
    const missing = missingPermissions(source.can, false).join(', ');
    noticeBlocked(job, [`I'm missing ${missing} in <#${channelId}>.`]);
    return;
  }
  if (!hall.can.view || !hall.can.send || !hall.can.attachFiles || !hall.can.readHistory) {
    noteFailure(hallChannelId);
    logger.warn(
      `Hall of Fame channel ${hallChannelId} needs View Channel, Send Messages, Attach Files and Read Message History`,
    );
    const missing = missingPermissions(hall.can, true).join(', ');
    noticeBlocked(job, [`I'm missing ${missing} in <#${hallChannelId}>.`]);
    return;
  }

  let message: HallSourceMessage;
  try {
    message = await discord.fetchMessage(guildId, channelId, messageId);
  } catch (error) {
    const kind = hallErrorKind(error);
    // A deleted message says nothing about the channel.
    if (kind === 'forbidden') {
      noticeBlocked(job, [
        `Discord refused to let me read <#${channelId}>. Check View Channel and Read Message History.`,
      ]);
    }
    if (kind === 'unknown-channel' || kind === 'forbidden') noteFailure(channelId);
    else if (kind === 'other' || kind === 'rejected') {
      logger.warn(`Hall of Fame could not fetch ${messageId}`, error);
    }
    return;
  }

  const after = eligibility(
    settings,
    allowed,
    potId,
    source.facts,
    hall.facts,
    authorFacts(message),
    message.type,
  );
  if (!after.ok) {
    // This message can never qualify (a bot's reaction roles, a system message): stop refetching.
    if (['bot-author', 'webhook-author', 'message-type'].includes(after.reason)) {
      counters.set(key, { remaining: Number.POSITIVE_INFINITY, threshold: settings.threshold });
    }
    return;
  }

  const { threshold } = settings;
  const notEnough = (distinct: number, truncated: boolean) => {
    counters.set(key, {
      remaining: truncated ? 1 : reactionsNeeded(threshold, distinct),
      threshold,
    });
  };
  if (!mightQualify(message.reactions, threshold)) {
    notEnough(normalReactionTotal(message.reactions), false);
    return;
  }
  let tallied: Tallied;
  try {
    tallied = await tallyReactors(discord, message, threshold);
  } catch (error) {
    logger.warn(`Hall of Fame could not count the reactions on ${messageId}`, error);
    return;
  }
  const { tally } = tallied;
  if (!tally.enough(threshold)) {
    notEnough(tally.distinct, tallied.truncated);
    return;
  }

  const claim = claimHallEntry(
    db,
    {
      guildId,
      messageId,
      channelId,
      parentChannelId: source.facts.parentId,
      authorId: message.author.id,
      hallChannelId,
    },
    now(),
  );
  if (claim.kind !== 'claimed') return;
  if (sourceDeleted(channelId, source.facts.parentId)) {
    // The channel went while this induction was under way: its delete event found no row.
    releaseHallClaim(db, guildId, messageId);
    return;
  }

  let input: HallCardInput;
  let post: HallPost;
  try {
    input = await cardInput(discord, message, {
      guildId,
      peak: tally.distinct,
      threshold,
      perEmoji: tally.score().perEmoji,
      channelName: source.name,
    });
    const files = attachImages(input, (await downloadImages(discord, input.body.images)).files);
    post = { card: hallCard(input), files, nonce: messageId.slice(0, 25) };
  } catch (error) {
    // Nothing was sent yet, so the claim can go.
    releaseHallClaim(db, guildId, messageId);
    logger.warn(`Hall of Fame could not post message ${messageId}`, error);
    return;
  }

  let hallMessageId: string;
  try {
    hallMessageId = await discord.sendHall(hallChannelId, post);
  } catch (error) {
    const kind = hallErrorKind(error);
    if (kind === 'forbidden') noteFailure(hallChannelId);
    logger.warn(`Hall of Fame could not post message ${messageId}`, error);
    if (kind === 'forbidden' || kind === 'rejected') {
      noticeBlocked(job, [
        `Discord refused my post in <#${hallChannelId}>. Check View Channel, Send Messages, Attach Files and Read Message History.`,
      ]);
    }
    if (kind === 'forbidden' || kind === 'unknown-channel' || kind === 'rejected') {
      // Discord answered with a refusal: no message exists, so the next reaction may retry.
      releaseHallClaim(db, guildId, messageId);
      return;
    }
    // A timeout, reset or server error: Discord may have created the card. Keep the claim (a
    // second post could be a duplicate) and look for our own card right away.
    const found = await adoptAfterAmbiguousSend(state, claim.entry);
    if (found === undefined) return;
    hallMessageId = found;
  }

  if (sourceDeleted(channelId, source.facts.parentId)) {
    const deleting = beginHallDelete(db, guildId, messageId, now(), hallMessageId);
    if (deleting) await deleteHallCard(state, deleting);
    return;
  }

  try {
    const posted = markHallPosted(
      db,
      guildId,
      messageId,
      {
        hallMessageId,
        peakCount: tally.distinct,
        renderedHash: hallRenderHash(input),
        uploadedImages: uploadedImageIds(input),
      },
      now(),
    );
    if (!posted) {
      // Discarded mid-post (the source was deleted): nothing records this message.
      await discardHallMessage({ hallChannelId, hallMessageId });
      return;
    }
  } catch (error) {
    await discardHallMessage({ hallChannelId, hallMessageId });
    releaseHallClaim(db, guildId, messageId);
    logger.warn(`Hall of Fame could not record message ${messageId}`, error);
    return;
  }

  lastSync.set(key, now());
  lastCount.set(key, now());
  breakdowns.set(key, tally.score().perEmoji);
  // Edits and reactions that arrived while this was `publishing` were ignored, so always look
  // again: an unchanged card is not edited, and the count refreshes the peak and breakdown (also
  // when the count stopped early or was cut short) once the reactions' own cooldown has passed.
  debouncer.schedule(
    key,
    { guildId, channelId, messageId, reaction: true, edit: true, refresh: false },
    config.editCooldownMs,
  );
}
