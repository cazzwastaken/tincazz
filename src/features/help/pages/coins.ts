import { bailout, cashback, chatReward, collect, daily } from '../../economy/config.js';
import { coins } from '../../ui/index.js';
import { type HelpPageContent, type HelpTopic, minutes, seconds } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🪙',
  label: 'Coins',
  description: 'Daily, collect, bailout and where you stand',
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
