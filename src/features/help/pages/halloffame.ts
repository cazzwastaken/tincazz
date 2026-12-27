import { hallOfFame, hallTiers } from '../../halloffame/config.js';
import { guardNotes } from '../../halloffame/eligibility.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🏛️',
  label: 'Hall of Fame',
  description: 'Messages many people reacted to, kept in one channel',
  summary: () => 'A message enough people react to is kept in the Hall of Fame channel',
  aliases: ['hall-of-fame', 'hof', 'hall', 'fame', 'starboard', 'star'],
  page,
};

/** The tier ladder as words, from the config: `⭐ at the threshold, 🌟 from 2x, ...`. */
function tierLadder(): string {
  return hallTiers
    .map((tier, index) => {
      const from = hallTiers[index - 1]?.below;
      return from === undefined ? `${tier.emoji} at the threshold` : `${tier.emoji} from ${from}x`;
    })
    .join(', ');
}

/** Guards about the server's setup, not about a message: the staff part explains them. */
const hallSetupReasons = new Set(['hall-disabled', 'hall-unavailable', 'no-allowed-channels']);

/** The automatic skips, one line each, from the same notes the setup card and docs use. */
function hallSkips(): string {
  return guardNotes
    .filter((note) => !hallSetupReasons.has(note.reason))
    .map((note) => `- **${note.title}**: ${note.text}`)
    .join('\n');
}

function page(): HelpPageContent {
  const { minThreshold, maxThreshold, defaultThreshold, maxImages, maxAllowedChannels } =
    hallOfFame;
  return {
    title: '# 🏛️ Hall of Fame',
    body: [
      [
        '### What it is',
        `When **${defaultThreshold}** or more different people react to a message (staff can set ${minThreshold} to ${maxThreshold}) in a channel staff allowed, Tincazz posts it in the server's Hall of Fame channel. Nothing to run: just react.`,
        "It counts **people**, not reactions. Someone reacting with five emoji counts once, and the author, bots and super reactions never count. Messages from bots, apps and webhooks (this bot's own giveaways and cards too) are never posted, whatever reacted to them.",
      ].join('\n'),
      [
        '### The post',
        `A card with the author, the channel and when it was sent, the text, up to ${maxImages} pictures (uploaded ones are copied, so they never expire; stickers and images from links share those slots and are shown through Discord's proxy, not copied, so a linked image can change if its site does), replies and forwards, and a link back. Other files are listed by name.`,
        `The footer shows the **peak** number of people and the top emoji. The icon grows with it: ${tierLadder()} the threshold. Taking reactions off later does not remove a post.`,
        'Editing the original updates the post, and deleting the original removes it (while the bot is online). If staff delete a post, it is not posted again.',
      ].join('\n'),
      `### Never posted\n${hallSkips()}`,
      [
        '### Staff',
        'With Manage Server:',
        `\`/settings halloffame set channel:#hall threshold:${defaultThreshold}\` picks the channel and posts an intro card there.`,
        '`/settings halloffame threshold count:8` changes the count (not retroactive). `clear` stops new posts and keeps old ones.',
        `\`allow\` / \`disallow\` choose the channels or whole categories messages are posted from (up to ${maxAllowedChannels}); leave \`channel\` out to pick several at once. Nothing is posted until at least one channel is allowed. Disallowing keeps the posts already in the hall but stops updating them. \`/settings show\` (Games and community) lists it all. The config log says why a channel is blocked.`,
        'The bot needs View Channel, Send Messages, Attach Files and Read Message History in the hall, and View Channel and Read Message History in the channels messages come from.',
      ].join('\n'),
    ],
  };
}
