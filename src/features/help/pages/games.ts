import { wager as flipWager } from '../../coinflip/config.js';
import { wager as diceWager } from '../../dice/config.js';
import { wager } from '../../gamba/config.js';
import { betNote, betRange, type HelpPageContent, type HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🎰',
  label: 'Games',
  description: 'Gamba, coinflip and dice at a glance',
  summary: (prefix) => `\`/gamba\`, \`/coinflip\`, \`/dice\` and their \`${prefix}\` forms`,
  aliases: ['game'],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 🎰 Games',
    body: [
      [
        `### 🍒 Gamba`,
        `\`/gamba [bet]\` or \`${prefix}gamba [bet]\`, e.g. \`${prefix}gamba 50\``,
        `Bet ${betRange(wager)}. Three reels, win on pairs and triples. See **Gamba** for the payouts.`,
      ].join('\n'),
      [
        '### 🪙 Coinflip',
        `\`/coinflip bot|challenge|open\` or \`${prefix}coinflip\` (aliases \`${prefix}cf\`, \`${prefix}flip\`), e.g. \`${prefix}cf 100 tails\``,
        `Bet ${betRange(flipWager)}. Against the bot, a member, or anyone.`,
      ].join('\n'),
      [
        '### 🎲 Dice',
        `\`/dice [bet] [on]\` or \`${prefix}dice\` (alias \`${prefix}roll\`), e.g. \`${prefix}dice =12 50\``,
        `Bet ${betRange(diceWager)}. Call high, low, seven, doubles or an exact total.`,
      ].join('\n'),
      `-# ${betNote} Games may be limited to certain channels by the admins.`,
    ],
  };
}
