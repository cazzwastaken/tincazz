import { giveaway, giveawayDurationHint, maxLoyaltyEntries } from '../../giveaways/config.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🎁',
  label: 'Giveaways',
  description: 'Enter, host and find current giveaways',
  summary: () => 'Enter, host and find current giveaways in this server',
  aliases: ['giveaway'],
  page,
};

function page(): HelpPageContent {
  return {
    title: '# 🎁 Giveaways',
    body: [
      [
        '### Entering',
        `Press **${giveaway.emoji} ${giveaway.labels.enter}** on the giveaway card. If you can't enter, a private checklist shows each rule you meet or miss (roles, account age, time in the server, boosting). **${giveaway.labels.entrants}** lists who entered and **${giveaway.labels.details}** shows the rules and your odds.`,
        `Some roles give bonus entries (up to +${giveaway.maxBonusTotal}). Press **${giveaway.labels.leave}** on the private answer to leave before the end; leaving the server leaves its giveaways too.`,
        `A giveaway with the **loyalty bonus** adds up to +${maxLoyaltyEntries} entries for time in the server, messages sent and messages during the giveaway. Everyone who enters can still win.`,
        `A **drop** has a **${giveaway.labels.grab}** button: the first people to press it win, and a spot can't be given back.`,
      ].join('\n'),
      [
        '### Winning',
        'Winners are drawn at random, weighted by entries, and each is checked again (still in the server, still meeting the rules). The card shows them and a reply pings them.',
        `Coin prizes are paid at once. If the giveaway has a claim window, press **${giveaway.labels.claim}** under the announcement in time, or your place is drawn again (up to ${giveaway.maxClaimRedraws} redraws).`,
      ].join('\n'),
      [
        '### Hosting',
        `Staff with Manage Messages (or the server's giveaway manager role) run \`/giveaway create\` with a prize and a duration, up to ${giveaway.maxWinners} winners, role and age rules, bonus entries, a loyalty bonus, a claim window, coins, a winner role, a later start or a repeat (never with coins). ${giveawayDurationHint}`,
        '`/giveaway drop` posts a first-come drop. `end`, `cancel`, `reroll`, `edit`, `entrants`, `remove` and `info` manage one; `/settings giveaways` sets the manager role, the ping role, winner DMs, the loyalty default and the blocklist.',
        '`/giveaway list` shows running, scheduled or ended giveaways in channels you can see.',
      ].join('\n'),
    ],
  };
}
