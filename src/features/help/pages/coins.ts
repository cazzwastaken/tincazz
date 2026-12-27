import { bailout, cashback, chatReward, collect, daily } from '../../economy/config.js';
import { streakFreeze } from '../../shop/config.js';
import { coins } from '../../ui/index.js';
import { type HelpPageContent, type HelpTopic, minutes, seconds } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🪙',
  label: 'Coins',
  description: 'Daily, collect, bailout, the shop and where you stand',
  summary: () => `Earn ${coins(daily.base)}+ a day, check your balance and the leaderboard`,
  aliases: [
    'coin',
    'economy',
    'daily',
    'collect',
    'bailout',
    'balance',
    'bal',
    'eco',
    'stats',
    'rank',
    'profile',
    'leaderboard',
    'lb',
    'top',
    'shop',
    'store',
    'streakfreeze',
    'cosmetics',
  ],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 🪙 Coins',
    body: [
      [
        '### Earn',
        `\`/daily\`: ${coins(daily.base)} coins plus ${coins(daily.perStreakDay)} per streak day (up to ${daily.streakCap} days)`,
        `Plus ${cashback.percent}% cashback on yesterday's gambling losses (at most ${cashback.stakeShareBps / 100}% of what you staked, and ${coins(cashback.max)})`,
        `\`/collect\`: ${coins(collect.perHour)} coins per hour, stacking for up to ${collect.maxHours} hours`,
        `Also \`${prefix}daily\`, \`${prefix}collect\` and \`${prefix}bailout\`. The daily card has **Collect** and **Remind me** (a DM when your next daily opens).`,
        `Chatting: ${coins(chatReward.amount)} coins per message, at most once every ${seconds(chatReward.cooldownMs)} seconds`,
      ].join('\n'),
      [
        '### Broke?',
        `\`/bailout\`: ${coins(bailout.base)} coins plus ${coins(bailout.perStreakDay)} per daily streak day when you hold under ${coins(bailout.belowBalance)} coins, every ${minutes(bailout.cooldownMs)} minutes`,
      ].join('\n'),
      [
        '### Spend',
        `\`/shop\` (or \`${prefix}shop\`): you see the price and what you'd have left before you buy.`,
        `**Streak freeze** (${coins(streakFreeze.price)} coins): saves your daily streak when you miss one day. You can hold one.`,
        '**Accents, titles and badges** dress up your `/balance` and `/stats` cards in this server.',
        "**Roles** your server's staff sell, for good or for a time. If you leave the server, a bought role is gone without a refund.",
      ].join('\n'),
      [
        '### Where you stand',
        `\`/balance\` (or \`${prefix}bal\`, \`${prefix}balance\`): your coins`,
        '`/coins history`: privately see your latest 10 coin changes in this server',
        `\`/stats\` (or \`${prefix}stats\`, \`${prefix}rank\`, \`${prefix}profile\`, with a mention for someone else's): your profile and recent plays`,
        'Right-click a user, then **Apps**, then **Balance** or **Stats**, to see theirs.',
        `\`/leaderboard\` (or \`${prefix}top\`, \`${prefix}lb\`, \`${prefix}leaderboard\`, then a board such as \`dice\` or \`jackpots\`): the richest players and more boards`,
        'Staff with Manage Server: `/eco give` or `/eco take` changes a member’s coins, with a reason.',
      ].join('\n'),
    ],
  };
}
