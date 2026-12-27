import { coinflip, wager as flipWager } from '../../coinflip/config.js';
import { dice, wager as diceWager } from '../../dice/config.js';
import { payoutBps as dicePayoutBps } from '../../dice/rules.js';
import { coins } from '../../ui/index.js';
import {
  betNote,
  betRange,
  type HelpPageContent,
  type HelpTopic,
  seconds,
  times,
} from '../page.js';

export const topic: HelpTopic = {
  emoji: '🎲',
  label: 'Coinflip & dice',
  description: 'Modes, calls, payouts and rake',
  summary: () => 'Flip against the bot or a member, or call the roll of two dice',
  aliases: ['coinflip', 'cf', 'flip', 'dice', 'roll'],
  page,
};

/** `=2 or =12: 35.64x`-style lines: the exact totals grouped by what they pay. */
function exactLines(): string[] {
  const groups = new Map<number, number[]>();
  for (let total = 2; total <= 12; total++) {
    if (total === 7) continue;
    const bps = dicePayoutBps({ kind: 'exact', target: total });
    groups.set(bps, [...(groups.get(bps) ?? []), total]);
  }
  return [...groups.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(
      ([bps, totals]) => `\`${totals.map((total) => `=${total}`).join('` `')}\`: **${times(bps)}**`,
    );
}

function page(prefix: string): HelpPageContent {
  const hi = dicePayoutBps({ kind: 'high' });
  const seven = dicePayoutBps({ kind: 'seven' });
  const doubles = dicePayoutBps({ kind: 'doubles' });
  return {
    title: '# 🎲 Coinflip & dice',
    body: [
      [
        '### 🪙 Coinflip',
        `\`/coinflip\` or \`${prefix}cf [bet] [heads|tails]\`. Bet ${betRange(flipWager)}.`,
        `**bot**: flip against the bot, e.g. \`${prefix}cf 100 tails\``,
        `**challenge**: \`/coinflip challenge @member\` or \`${prefix}cf @member 100\`, open for ${seconds(coinflip.expiryMs.challenge)} seconds`,
        `Or right-click a member, then **Apps**, then **Coinflip challenge** (${coins(flipWager.defaultBet)} coins on heads).`,
        `**open**: \`${prefix}cf open 100\`, anyone can accept within ${seconds(coinflip.expiryMs.open)} seconds`,
        `The winner takes both stakes minus a ${coinflip.rakePercent}% rake that goes to the gamba pot (against the bot the rake comes off a win only). Challenge results have a **Rematch** button. You can have up to ${coinflip.maxLiveChallenges} open challenges per server.`,
      ].join('\n'),
      [
        '### 🎲 Dice',
        `\`/dice\` or \`${prefix}dice [bet] [call]\`, e.g. \`${prefix}dice =12 50\`. Bet ${betRange(diceWager)}.`,
        `\`high\` (8-12) or \`low\` (2-6): **${times(hi)}**`,
        `\`seven\`: **${times(seven)}** · \`doubles\`: **${times(doubles)}**`,
        `Exact total (\`=2\` to \`=12\`, not 7): ${exactLines().join(' · ')}`,
        `Payouts return ${dice.returnBps / 100}% on average. The ${dice.edgePercent}% edge feeds the gamba pot.`,
        '**Roll again** repeats the roll, **Double** doubles the bet (up to the maximum) and **Change call** picks the call for the next roll (the card shows `Next:`). Only the player who rolled can use them.',
      ].join('\n'),
      `-# ${betNote}`,
    ],
  };
}
