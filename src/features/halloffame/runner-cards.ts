/** What induct and sync share to build a card: the reactor count, the card input and its images. */
import {
  type HallCardInput,
  hallAttachmentNames,
  hallUploadName,
  isRenderableEmoji,
} from './cards.js';
import { hallOfFame as config } from './config.js';
import { describeMessage, type HallImage, replySnippet } from './content.js';
import type { HallDiscord, HallFile, HallSourceMessage } from './port.js';
import { type EmojiCount, emojisToFetch, ReactorTally, topBreakdown } from './score.js';

export interface Tallied {
  tally: ReactorTally;
  /** Counting stopped at the threshold, so the count is a lower bound. */
  early: boolean;
  /** Some emoji or users were not fetched, so the count may be low. */
  truncated: boolean;
}

/** Counts distinct people over the emoji of a message; throws if a fetch fails. */
export async function tallyReactors(
  discord: HallDiscord,
  message: HallSourceMessage,
  stopAt: number | undefined,
): Promise<Tallied> {
  const tally = new ReactorTally(message.author.id);
  const byEmoji = new Map(message.reactions.map((reaction) => [reaction.emoji, reaction]));
  const withReactors = message.reactions.filter((reaction) => reaction.normal > 0);
  const picked = emojisToFetch(message.reactions);
  let early = false;
  let truncated = withReactors.length > picked.length;
  for (const entry of picked) {
    if (stopAt !== undefined && tally.enough(stopAt)) {
      early = true;
      break;
    }
    const reaction = byEmoji.get(entry.emoji);
    if (!reaction) continue;
    const users = await discord.fetchReactors(
      message.channelId,
      message.id,
      reaction.key,
      config.reactorPageSize,
    );
    if (users.length >= config.reactorPageSize) truncated = true;
    // Bots never count (the API flags them); this bot's own seeding reactions are left out by
    // id too, in case a user object ever came without the flag.
    tally.add(
      reaction.emoji,
      users.filter((user) => user.id !== discord.botId),
    );
  }
  return { tally, early, truncated };
}

export async function cardInput(
  discord: HallDiscord,
  message: HallSourceMessage,
  options: {
    guildId: string;
    peak: number;
    threshold: number;
    perEmoji: readonly EmojiCount[];
    channelName: string | undefined;
  },
): Promise<HallCardInput> {
  const { author } = message;
  let profile: { displayName: string; avatarUrl: string } | undefined;
  try {
    profile = await discord.profile(options.guildId, author.id);
  } catch {
    profile = undefined;
  }
  const body = describeMessage(message.facts);
  return {
    author: {
      id: author.id,
      displayName: profile?.displayName ?? author.displayName,
      username: author.username,
      avatarUrl: profile?.avatarUrl ?? author.avatarUrl,
    },
    source: {
      guildId: options.guildId,
      channelId: message.channelId,
      messageId: message.id,
      channelName: options.channelName,
      createdAt: message.createdAt,
    },
    body,
    reply: message.reply
      ? {
          authorName: message.reply.authorName,
          snippet: replySnippet(message.reply.content, message.reply.hasMedia),
        }
      : undefined,
    peak: options.peak,
    threshold: options.threshold,
    breakdown: topBreakdown(options.perEmoji, undefined, isRenderableEmoji),
    // Planned: every image. `attachImages` narrows it to what was actually uploaded.
    uploaded: body.images.map((image, index) => hallUploadName(image, index)),
  };
}

/**
 * Downloads the images. One that fails to download is in `failed` (it may work next time); one
 * that breaks the size caps is skipped for good and is not.
 */
export async function downloadImages(
  discord: HallDiscord,
  images: readonly HallImage[],
): Promise<{ files: HallFile[]; failed: HallImage[] }> {
  const results = await Promise.allSettled(images.map((image) => discord.download(image.url)));
  const files: HallFile[] = [];
  const failed: HallImage[] = [];
  let total = 0;
  results.forEach((result, index) => {
    const image = images[index];
    if (!image) return;
    if (result.status !== 'fulfilled') {
      failed.push(image);
      return;
    }
    const size = result.value.length;
    if (size === 0 || size > config.maxImageBytes || total + size > config.maxImageBytesTotal) {
      return;
    }
    total += size;
    files.push({ name: hallUploadName(image, index), data: result.value });
  });
  return { files, failed };
}

/** Narrows `input.uploaded` to the files and returns exactly those the card references. */
export function attachImages(input: HallCardInput, files: readonly HallFile[]): HallFile[] {
  input.uploaded = files.map((file) => file.name);
  const referenced = new Set(hallAttachmentNames(input));
  return files.filter((file) => referenced.has(file.name));
}

/** The ids of the source images the card shows as uploaded files. */
export function uploadedImageIds(input: HallCardInput): string[] {
  const names = new Set(hallAttachmentNames(input));
  return input.body.images
    .filter((image, index) => names.has(hallUploadName(image, index)))
    .map((image) => image.id);
}
