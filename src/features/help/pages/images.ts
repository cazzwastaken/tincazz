import { limits } from '../../imaging/config.js';
import { effectNames } from '../../imaging/effect-registry.js';
import { maxPipeSteps } from '../../imaging/pipe.js';
import { pipeSeparator } from '../../imaging/pipe-args.js';
import { quoteThemeNames, quoteThemes } from '../../imaging/quote-themes.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🖼️',
  label: 'Images',
  description: 'Bubbles, captions, memes, effects, petpet, quotes, greentext, avatars, GIFs',
  summary: () =>
    'Add bubbles or captions, make memes, apply effects, pet avatars, quote messages, or convert images to GIF',
  aliases: [
    'image',
    'bubble',
    'caption',
    'quote',
    'greentext',
    'gt',
    'gif',
    'avatar',
    'av',
    'motivate',
    'meme',
    'petpet',
    'pet',
    'pat',
    'hand',
  ],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 🖼️ Images',
    body: [
      [
        '### 💬 Speech bubble',
        `\`/bubble\` or \`${prefix}bubble [style]\` puts a speech bubble on an image or GIF.`,
        `Attach one, paste a link, name a user to use their avatar, or **reply** to any message: text becomes a Discord-style screenshot. E.g. reply with \`${prefix}bubble white\`.`,
        'Or right-click a message, then **Apps**, then **Bubble message**, or use `/bubble message:<link>`.',
      ].join('\n'),
      [
        '### 🏷️ Caption',
        `\`/caption\` or \`${prefix}caption <text>\` adds a white caption bar above an image or GIF.`,
        `Same sources as the bubble, e.g. \`${prefix}caption when the build passes\`, or **reply** to a message with it: text becomes a screenshot under the caption.`,
        'Or right-click a message, then **Apps**, then **Caption message** (it asks for the text), or use `/caption message:<link>`.',
      ].join('\n'),
      [
        '### 📜 Quote',
        `Turns a member's message into an inspirational quote GIF, with their avatar and name. **Reply** to it with \`${prefix}quote\`, use \`${prefix}quote <link>\` or \`/quote message:<link>\`, or right-click it, then **Apps**, then **Quote message**.`,
        `**Themes**: ${quoteThemeNames.map((name) => quoteThemes[name].label).join(', ')}. Add one with \`/quote theme:\` or \`${prefix}quote sunset\`; the **Next** and **Surprise me** buttons under a quote restyle it (only for whoever made it).`,
        `**Chains**: \`/quote chain:3\` or \`${prefix}quote chain\` also quotes the messages it replies to, as one conversation (up to ${limits.quoteChainMessages} messages).`,
        `Only messages people wrote can be quoted, not bots or webhooks (up to ${limits.quoteChars} characters and ${limits.quoteLines} lines); images in them are left out.`,
      ].join('\n'),
      [
        '### Greentext',
        `\`/greentext\` or \`${prefix}greentext [link] <text>\` (alias \`${prefix}gt\`) makes a 4chan-style GIF. Upload an image, use a supported link, or leave it out to use your avatar.`,
        `**Reply** with \`${prefix}gt\` to use the message's text and image (or its author's avatar). Type your own text to replace theirs. Or right-click a message, then **Apps**, then **Greentext message**, or use \`/greentext message:<link>\` in that channel.`,
      ].join('\n'),
      [
        '### Avatar',
        `\`/avatar [user]\` or \`${prefix}avatar [@user]\` (alias \`${prefix}av\`) sends an avatar as a GIF to save (animated avatars stay animated). **Reply** to a message with it for its author's avatar, or right-click a user, then **Apps**, then **Avatar**.`,
      ].join('\n'),
      [
        '### ✨ Effects',
        `\`/effect\` or \`${prefix}effect <name> [value] [link | @user]\` (or just \`${prefix}<name>\`) changes an image or GIF with one of ${effectNames.length} effects. E.g. \`${prefix}deepfry\`, or **reply** to an image with \`${prefix}spin\`. \`/pipe\` or \`${prefix}pipe\` chains up to ${maxPipeSteps}: \`${prefix}pipe deepfry ${pipeSeparator} swirl 5\`. \`${prefix}help effects\` lists them all.`,
      ].join('\n'),
      [
        '### 📢 Motivate & meme',
        `\`/motivate\` or \`${prefix}motivate [link] <top> | <bottom>\` makes a demotivational poster.`,
        `\`/meme\` or \`${prefix}meme [link] <top> | <bottom>\` puts white outlined text on the image, e.g. \`${prefix}meme one does not | simply\`.`,
      ].join('\n'),
      [
        '### 🐾 Pet',
        `\`/petpet [user]\` or \`${prefix}petpet [@user | link]\` (aliases \`${prefix}pet\`, \`${prefix}pat\`) pets an avatar or image as a GIF. **Reply** to a message to pet its author, or right-click a user, then **Apps**, then **Pet**. \`/hand\` or \`${prefix}hand\` pats with a cartoon hand instead.`,
      ].join('\n'),
      [
        '### Convert to GIF',
        `Use \`/gif\` with an attachment or link, or \`${prefix}gif\` with an attachment, link or reply to an image. Or right-click a message, then **Apps**, then **Convert to GIF**. Save the returned \`image.gif\` attachment.`,
      ].join('\n'),
      '-# Links work from Discord, Tenor and Giphy. Large images may be resized and large animations may lose frames.',
    ],
  };
}
