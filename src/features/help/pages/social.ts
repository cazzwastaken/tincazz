import { actionNames } from '../../social/actions.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '💞',
  label: 'Social',
  description: 'Ship two people, or hug, kiss, slap, bonk and more as a GIF',
  summary: () => 'Ship two people, or hug, slap, bonk and more as an animated GIF',
  aliases: [...actionNames, 'ship', 'love', 'act', 'action', 'actions'],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 💞 Social',
    body: [
      [
        '### 💘 Ship',
        `\`/ship user [other]\` or \`${prefix}ship @user [@user]\` shows a love percentage, a couple name and a verdict on a card with both avatars.`,
        `One user ships them with you, two ship them with each other. **Reply** to someone with \`${prefix}ship\`, or right-click a user, then **Apps**, then **Ship**.`,
        'A pair always gets the same result, whichever way round you ask. 100% is rare.',
      ].join('\n'),
      [
        '### 🤗 Actions',
        `\`/act <action> user\` or \`${prefix}<action> @user\` (or **reply** to someone with it) plays a short animated GIF of your avatars: ${actionNames.map((name) => `\`${prefix}${name}\``).join(', ')}.`,
        `\`${prefix}act <action> @user\` works too. Do a kind one to yourself and I do it to you instead.`,
        `In a server with me, each one is counted from you to them (once a minute per person and action at most). \`/act stats user\` or \`${prefix}act stats @user\` shows your counts with someone.`,
      ].join('\n'),
    ],
  };
}
