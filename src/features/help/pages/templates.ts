import { templateText } from '../../imaging/templates/args.js';
import { frameStyles } from '../../imaging/templates/frame.js';
import { watermarkStyles } from '../../imaging/templates/watermark.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🪧',
  label: 'Avatar templates',
  description: 'Triggered, wanted posters, jail, RIP, parody watermarks and frames',
  summary: () =>
    'Triggered, wanted posters, jail, RIP, parody watermarks and frames for any avatar',
  aliases: [
    'template',
    'triggered',
    'trigger',
    'wanted',
    'jail',
    'rip',
    'watermark',
    'watermarks',
    'ifunny',
    'hypercam',
    'bandicam',
    'shutterstock',
    'imgflip',
    'frame',
    'frames',
    'painting',
    'polaroid',
    'tv',
  ],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 🪧 Avatar templates',
    body: [
      `Each uses your avatar unless you pick a \`user\`, attach an image or paste a link. With the \`${prefix}\` form, **reply** to a message to use its image, or its author. GIFs stay animated.`,
      [
        '### 😤 Triggered',
        `\`/triggered [user]\` or \`${prefix}triggered [@user | link]\` shakes it, red-hot, over a TRIGGERED banner.`,
      ].join('\n'),
      [
        '### 🤠 Wanted',
        `\`/wanted [user] [reward] [name]\` or \`${prefix}wanted [@user | link] [name |] [reward]\`, e.g. \`${prefix}wanted @someone 5 cookies\` or \`${prefix}wanted my cat | 2.5m\`. A number is in dollars; with no reward everyone has their own fixed bounty.`,
      ].join('\n'),
      [
        '### ⛓️ Jail',
        `\`/jail [user]\` or \`${prefix}jail [@user | link]\` puts it behind bars, in greyscale.`,
      ].join('\n'),
      [
        '### 🪦 RIP',
        `\`/rip [user] [epitaph] [name]\` or \`${prefix}rip [@user | link] [name |] [epitaph]\`: a headstone with the name, the account's years and last words (up to ${templateText.epitaph.chars} characters).`,
      ].join('\n'),
      [
        '### 💧 Watermark',
        `\`/watermark\` or \`${prefix}watermark <style>\` (or just \`${prefix}<style>\`): ${watermarkStyles.join(', ')}. Parodies drawn as text, no logos, not affiliated with these services.`,
      ].join('\n'),
      [
        '### 🖼️ Frame',
        `\`/frame\` or \`${prefix}frame <style> [@user | link] [caption]\`: ${frameStyles.join(', ')}. The caption is the painting's title, the polaroid's note or the TV's subtitle (up to ${templateText.caption.chars} characters).`,
      ].join('\n'),
      '-# Links work from Discord, Tenor and Giphy. Long animations may lose frames.',
    ],
  };
}
