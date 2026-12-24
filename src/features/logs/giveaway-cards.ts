import type { ContainerBuilder } from 'discord.js';
import { durationText } from '../duration/index.js';
import { staffText } from '../moderation/staff-text.js';
import { accents, cleanDisplayName, coins } from '../ui/index.js';
import { build, mention, plural, short, time, who } from './card-kit.js';
import type { GiveawayEditField, GiveawayLogFacts, GiveawayModEvent } from './events.js';

/** Most users a giveaway card lists by name; a giveaway has at most 25 winners. */
const giveawayListed = 25;

/** A prize as one line (the longest is 100 characters), shown as typed but never as markup. */
export const prizeText = (prize: string) =>
  staffText(cleanDisplayName(prize, { maxGraphemes: 100, fallback: '(no prize text)' })).replace(
    // `staffText` only escapes a whole `[text](url)`; a lone `[` could still pair with the `](` of
    // another prize on the same line (an edit's `old → new`), so escape every live one.
    /(\\*)\[/gu,
    (match, slashes: string) => (slashes.length % 2 === 0 ? `${slashes}\\[` : match),
  );

/** Users as mentions with their IDs, the first `giveawayListed` of them. */
export function giveawayUsers(ids: readonly string[]): string {
  const shown = ids.slice(0, giveawayListed).map(who).join(', ');
  const more = ids.length - giveawayListed;
  return more > 0 ? `${shown} and ${plural(more, 'more', 'more')}` : shown;
}

const giveawayRef = (event: GiveawayLogFacts) =>
  `giveaway #${event.giveawayId} in <#${event.channelId}>`;

const editLabels: Record<GiveawayEditField, string> = {
  prize: 'prize',
  description: 'description',
  winnerCount: 'winners',
  endsAt: 'end time',
  repeat: 'repeat',
};

const repeatText = (ms: number | null) => (ms ? `every ${durationText(ms)}` : 'off');

export function giveawayModCard(event: GiveawayModEvent, now: number): ContainerBuilder {
  const prize = `**Prize:** ${prizeText(event.prize)}`;
  switch (event.type) {
    case 'giveaway_created': {
      const noun = event.kind === 'drop' ? 'drop' : 'giveaway';
      const scheduled = event.startsAt !== null;
      return build(
        accents.brand,
        `${event.kind === 'drop' ? 'Drop' : 'Giveaway'} ${scheduled ? 'scheduled' : 'created'}`,
        [
          `${mention(event.actorId)} ${scheduled ? 'scheduled' : 'started'} ${noun} #${event.giveawayId} in <#${event.channelId}>`,
          prize,
          [
            `**Winners:** ${event.winnerCount}`,
            ...(event.startsAt !== null ? [`**Starts:** ${time(event.startsAt)}`] : []),
            `**Ends:** ${time(event.endsAt)}`,
          ].join(' · '),
          ...(event.coinPrize
            ? [
                `**Coins:** ${coins(event.coinPrize)} each, up to ${coins(event.coinPrize * event.winnerCount)} in total`,
              ]
            : []),
          ...(event.repeatEveryMs ? [`**Repeats:** ${repeatText(event.repeatEveryMs)}`] : []),
          ...(event.sponsorId ? [`**Sponsor:** ${who(event.sponsorId)}`] : []),
        ],
        now,
      );
    }
    case 'giveaway_ended': {
      if (event.winners === undefined) {
        return build(
          accents.brand,
          'Giveaway ended early',
          [
            event.actorId
              ? `${mention(event.actorId)} ended ${giveawayRef(event)} early; the draw follows shortly`
              : `Giveaway #${event.giveawayId} in <#${event.channelId}> ended; the draw follows shortly`,
            prize,
          ],
          now,
        );
      }
      const { winners } = event;
      const entries =
        event.entryCount === undefined
          ? ''
          : ` from ${plural(event.entryCount, 'entrant', 'entrants')}`;
      const early = event.actorId ? `, ended early by ${mention(event.actorId)}` : '';
      return build(
        winners.length > 0 ? accents.gold : accents.loss,
        'Giveaway drawn',
        [
          `Giveaway #${event.giveawayId} in <#${event.channelId}> was drawn${entries}${early}`,
          prize,
          winners.length > 0
            ? `**Winners (${winners.length} of ${event.winnerCount}):** ${giveawayUsers(winners)}`
            : event.missingRoleIds
              ? `Nobody could qualify: the required role (ID ${event.missingRoleIds.join(', ')}) no longer exists.`
              : 'Nobody eligible entered, so nobody won.',
          ...(event.coinPrize && winners.length > 0
            ? [
                `Each winner was paid ${coins(event.coinPrize)} coins (${coins(event.coinPrize * winners.length)} in total).`,
              ]
            : []),
          ...(event.poolHash ? [`-# Pool fingerprint \`${event.poolHash}\``] : []),
        ],
        now,
      );
    }
    case 'giveaway_rerolled': {
      const unfilled = event.replaced.length - event.winners.length;
      return build(
        accents.brand,
        event.actorId ? 'Giveaway rerolled' : 'Giveaway winners redrawn',
        [
          event.actorId
            ? `${mention(event.actorId)} rerolled ${giveawayRef(event)} (round ${event.round})`
            : `The claim window of ${giveawayRef(event)} ran out, so unclaimed winners were redrawn (round ${event.round})`,
          prize,
          `**Replaced:** ${event.replaced.length > 0 ? giveawayUsers(event.replaced) : 'nobody'}`,
          `**New winners:** ${event.winners.length > 0 ? giveawayUsers(event.winners) : 'none: nobody eligible was left'}`,
          ...(unfilled > 0
            ? [`${plural(unfilled, 'place')} left empty: not enough eligible entrants.`]
            : []),
          ...(event.poolHash ? [`-# Pool fingerprint \`${event.poolHash}\``] : []),
        ],
        now,
      );
    }
    case 'giveaway_entrant_removed':
      return build(
        accents.loss,
        event.wasEntered ? 'Giveaway entrant removed' : 'Entrant barred from giveaway',
        [
          event.wasEntered
            ? `${mention(event.actorId)} removed ${who(event.userId)} from ${giveawayRef(event)}`
            : `${mention(event.actorId)} barred ${who(event.userId)} from entering ${giveawayRef(event)}`,
          prize,
        ],
        now,
      );
    case 'giveaway_cancelled':
      return build(
        accents.loss,
        'Giveaway cancelled',
        [
          event.actorId
            ? `${mention(event.actorId)} cancelled ${giveawayRef(event)}`
            : `Tincazz cancelled ${giveawayRef(event)}${event.reason ? `: ${short(event.reason)}` : ''}`,
          prize,
          'Nobody won; the entries stay on record.',
        ],
        now,
      );
    case 'giveaway_edited': {
      const changed = new Set(event.fields);
      return build(
        accents.brand,
        'Giveaway edited',
        [
          `${mention(event.actorId)} edited ${giveawayRef(event)}: ${event.fields.map((field) => editLabels[field]).join(', ') || 'nothing'}`,
          changed.has('prize') && event.previousPrize !== undefined
            ? `**Prize:** ${prizeText(event.previousPrize)} → ${prizeText(event.prize)}`
            : prize,
          ...(changed.has('description') ? ['The description changed.'] : []),
          ...(changed.has('winnerCount') ? [`**Winners:** ${event.winnerCount}`] : []),
          ...(changed.has('endsAt') ? [`**Ends:** ${time(event.endsAt)}`] : []),
          ...(changed.has('repeat') ? [`**Repeats:** ${repeatText(event.repeatEveryMs)}`] : []),
        ],
        now,
      );
    }
  }
}
