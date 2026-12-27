import { payoutBps, pot, wager } from '../../gamba/config.js';
import { threeOfAKindOdds } from '../../gamba/index.js';
import { outcomeEmoji } from '../../gamba/outcomes.js';
import { coins } from '../../ui/index.js';
import { betRange, type HelpPageContent, type HelpTopic, times } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🍒',
  label: 'Gamba',
  description: 'The payout table, the pot and the jackpot',
  summary: () =>
    `Three reels, a ${times(payoutBps.cppTriple)} jackpot and a pot of ${coins(pot.seed)}+`,
  aliases: ['pot', 'jackpot'],
  page,
};

function page(prefix: string): HelpPageContent {
  const yt = outcomeEmoji('head');
  const python = outcomeEmoji('python');
  const cpp = outcomeEmoji('cpp');
  const jackpotOdds = threeOfAKindOdds(['cpp', 'cpp', 'cpp']);
  const pythonOdds = threeOfAKindOdds(['python', 'python', 'python']);
  const share = pot.shareBps.pythonTriple / 100;
  return {
    title: '# 🍒 Gamba',
    body: [
      `\`/gamba [bet]\` or \`${prefix}gamba [bet]\`. Bet ${betRange(wager)}.`,
      [
        '### Payouts (times your bet)',
        `${yt}${yt} any pair of the usual emotes: **${times(payoutBps.ytPair)}**`,
        `${python}${python} python pair: **${times(payoutBps.pythonPair)}**`,
        `${cpp}${cpp} cpp pair: **${times(payoutBps.cppPair)}**`,
        `${yt}${yt}${yt} any triple of the usual emotes: **${times(payoutBps.ytTriple)}**`,
        `${python}${python}${python} python triple (1 in ${coins(pythonOdds ?? 0)}): **${times(payoutBps.pythonTriple)}** + ${share}% of the pot above ${coins(pot.seed)}, up to ${pot.maxWinPerBet.pythonTriple}x your bet`,
        `${cpp}${cpp}${cpp} **JACKPOT** (1 in ${coins(jackpotOdds ?? 0)}): **${times(payoutBps.cppTriple)}** + the pot, up to ${pot.maxWinPerBet.cppTriple}x your bet, and the server's jackpot role if staff set one`,
      ].join('\n'),
      [
        '### The pot',
        `It starts at ${coins(pot.seed)}. Bets over ${coins(pot.contributionAbove)} add ${pot.contributionPercent}% to it, and coinflip and dice feed it too.`,
        `Bets under ${coins(pot.fullShareBet)} win a proportional share of it; the rest stays for the next player.`,
      ].join('\n'),
      `-# \`/gamba\` results have **Spin again**, which repeats your bet, and **Double**, which doubles it when you can afford twice the bet and it stays within ${coins(wager.maxBet)}. A press updates that card with the new result, and you can press as fast as you like. The \`${prefix}gamba\` reply has no buttons.`,
    ],
  };
}
