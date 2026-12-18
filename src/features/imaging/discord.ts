import { container } from '@sapphire/framework';
import {
  type APIInteractionDataResolvedGuildMember,
  type APIInteractionGuildMember,
  AttachmentBuilder,
  ChannelType,
  type ChatInputCommandInteraction,
  type Client,
  type CommandInteraction,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type GuildTextBasedChannel,
  type Message,
  MessageReferenceType,
  type ModalSubmitInteraction,
  PermissionFlagsBits,
  StickerFormatType,
  type User,
} from 'discord.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { ImagingError, messages } from './errors.js';
import { downloadImage, type Fetcher } from './fetch.js';
import { greentextText } from './greentext-input.js';
import { type ImageJobs, imageJobs } from './jobs.js';
import { parseMessageLink } from './links.js';
import { type MessageSnapshot, renderScreenshot } from './message.js';
import type { DrawnResult } from './pair.js';
import { quoteText, renderQuote } from './quote.js';
import type { QuoteThemeName } from './quote-themes.js';
import { type ImageOperation, renderImage } from './render.js';
import {
  type AttachmentData,
  hasDirectSource,
  messageSource,
  pickSource,
  type ReplyData,
  type SourceInputs,
  type StickerData,
  visibleReplyImage,
} from './source.js';
import { templateFileName } from './templates/ops.js';
import { type MentionNames, mentionPatterns } from './text.js';

const avatarOptions = { size: 512, extension: 'png', forceStatic: false } as const;

export function attachmentData(a: {
  url: string;
  contentType: string | null;
  name?: string | null;
  spoiler?: boolean;
}): AttachmentData {
  return {
    url: a.url,
    contentType: a.contentType,
    spoiler: a.spoiler === true || a.name?.startsWith('SPOILER_') === true,
  };
}

const stickerFormats: Partial<Record<StickerFormatType, StickerData['format']>> = {
  [StickerFormatType.PNG]: 'png',
  [StickerFormatType.APNG]: 'apng',
  [StickerFormatType.GIF]: 'gif',
  [StickerFormatType.Lottie]: 'lottie',
};

/**
 * Where to download a sticker. An APNG sticker is fetched as the animated WebP Discord's media
 * proxy makes of it: libvips decodes only the first frame of an APNG, so its own `.png` would be
 * a still.
 */
export function stickerUrl(sticker: { id: string; url: string }, format: StickerData['format']) {
  return format === 'apng'
    ? `https://media.discordapp.net/stickers/${sticker.id}.webp?animated=true`
    : sticker.url;
}

export function replyData(message: Message): ReplyData {
  const stickers: StickerData[] = [];
  for (const sticker of message.stickers.values()) {
    const format = stickerFormats[sticker.format];
    if (format) stickers.push({ url: stickerUrl(sticker, format), format });
  }
  return {
    attachments: [...message.attachments.values()].map(attachmentData),
    embeds: message.embeds.map((embed) => ({
      url: embed.url ?? null,
      provider: embed.provider?.name ?? null,
      imageUrl: embed.image?.url ?? null,
      imageProxyUrl: embed.image?.proxyURL ?? null,
      thumbnailUrl: embed.thumbnail?.url ?? null,
      thumbnailProxyUrl: embed.thumbnail?.proxyURL ?? null,
      hasVideo: Boolean(embed.video),
    })),
    stickers,
    content: message.content,
  };
}

/** The guild avatar when the member is a full `GuildMember` (it falls back to the user's), else the user's. */
export function avatarUrl(
  user: User,
  member: GuildMember | APIInteractionGuildMember | APIInteractionDataResolvedGuildMember | null,
): string {
  if (member && typeof (member as GuildMember).displayAvatarURL === 'function') {
    return (member as GuildMember).displayAvatarURL(avatarOptions);
  }
  return user.displayAvatarURL(avatarOptions);
}

/** The avatar of a user ID (guild avatar for a member), or `null` for an unknown user. */
export async function avatarById(message: Message, userId: string): Promise<string | null> {
  const member = await message.guild?.members.fetch(userId).catch(() => null);
  if (member) return avatarUrl(member.user, member);
  const user = await message.client.users.fetch(userId).catch(() => null);
  return user ? avatarUrl(user, null) : null;
}

/** The avatar of whoever wrote `message`. */
export async function authorAvatar(message: Message): Promise<string> {
  const member =
    message.member ??
    (message.webhookId
      ? null
      : await message.guild?.members.fetch(message.author.id).catch(() => null));
  return avatarUrl(message.author, member ?? null);
}

/**
 * Gathers the inputs of a prefix command. A user that cannot be found yields no avatar. With
 * `reply: false` the replied-to message is left out (`?bubble` handles it as a whole message).
 */
export async function messageInputs(
  message: Message,
  args: { url?: string; userId?: string },
  options: { reply?: boolean } = {},
): Promise<SourceInputs> {
  const inputs: SourceInputs = {};
  // The first image (or untyped) attachment; with none, the first one, so it gets its own error.
  const attachment =
    message.attachments.find((a) => a.contentType === null || a.contentType.startsWith('image/')) ??
    message.attachments.first();
  if (attachment) inputs.attachment = attachmentData(attachment);
  if (args.url !== undefined) inputs.url = args.url;

  if (args.userId !== undefined) {
    const member = await message.guild?.members.fetch(args.userId).catch(() => null);
    if (member) {
      inputs.avatarUrl = avatarUrl(member.user, member);
    } else {
      const user = await message.client.users.fetch(args.userId).catch(() => null);
      if (user) inputs.avatarUrl = avatarUrl(user, null);
    }
  }

  if (options.reply !== false && message.reference?.messageId) {
    const referenced = await message.fetchReference().catch(() => null);
    if (referenced) inputs.reply = replyData(referenced);
  }
  return inputs;
}

/**
 * The source of a prefix image command that only uses a replied-to message for its image (like
 * `?gif`): attachment, link, user or that reply. A named user that cannot be found, or a reply
 * that cannot be used (deleted, another channel, a forward), is an error, not "nothing given".
 */
export async function prefixImageInputs(
  message: Message,
  args: { url?: string; userId?: string },
): Promise<SourceInputs | { error: string }> {
  const inputs = await messageInputs(message, args, { reply: false });
  if (args.userId !== undefined && inputs.avatarUrl === undefined) {
    return { error: messages.userNotFound };
  }
  if (!hasDirectSource(inputs) && message.reference?.messageId) {
    const target = await repliedMessage(message);
    if (!target) return { error: messages.messageNotFound };
    inputs.reply = replyData(target);
  }
  return inputs;
}

export function interactionInputs(interaction: ChatInputCommandInteraction): SourceInputs {
  const inputs: SourceInputs = {};
  const attachment = interaction.options.getAttachment('image');
  if (attachment) inputs.attachment = attachmentData(attachment);
  const url = interaction.options.getString('url');
  if (url !== null) inputs.url = url;
  const user = interaction.options.getUser('user');
  if (user) inputs.avatarUrl = avatarUrl(user, interaction.options.getMember('user'));
  return inputs;
}

/**
 * Whether `viewer` (whoever runs the command, not the message author) may see `channel`: it must
 * be in `guildId` and grant them View Channel. Without a viewer nothing is visible. A private
 * thread is never visible: its permissions are the parent's and say nothing about membership.
 */
function channelVisible(
  channel: object,
  guildId: string | null | undefined,
  viewer: GuildMember | null | undefined,
): boolean {
  const guildChannel = channel as Partial<GuildBasedChannel>;
  if (!viewer || !guildId || guildChannel.guildId !== guildId) return false;
  if (guildChannel.type === ChannelType.PrivateThread) return false;
  return guildChannel.permissionsFor?.(viewer)?.has(PermissionFlagsBits.ViewChannel) === true;
}

/** The guild member behind a user (fetched if uncached), or `null` when they are not in it. */
export async function invokerMember(
  guild: Guild | null,
  userId: string,
): Promise<GuildMember | null> {
  return (await guild?.members.fetch(userId).catch(() => null)) ?? null;
}

/**
 * Display names of everything mentioned in a prefix message. Channels are only named when they
 * are in this guild and `viewer`, who runs the command, can see them: a message may mention a
 * channel its reader cannot see, and its name would leak. The others render as unknown.
 */
export function messageMentionNames(
  message: Message,
  viewer: GuildMember | null | undefined,
): MentionNames {
  const users = new Map<string, string>();
  for (const user of message.mentions.users.values()) {
    users.set(user.id, user.globalName ?? user.username);
  }
  for (const member of message.mentions.members?.values() ?? []) {
    users.set(member.id, member.displayName);
  }
  const roles = new Map<string, string>();
  for (const role of message.mentions.roles.values()) roles.set(role.id, role.name);
  const channels = new Map<string, string>();
  for (const channel of message.mentions.channels.values()) {
    if ('name' in channel && channel.name && channelVisible(channel, message.guildId, viewer)) {
      channels.set(channel.id, channel.name);
    }
  }
  return { users, roles, channels };
}

/**
 * What the mention and message lookups need from an interaction: a slash command and a modal
 * submit both fit.
 */
export interface InteractionContext {
  readonly guild: Guild | null;
  readonly guildId: string | null;
  readonly channelId: string | null;
  readonly user: User;
  readonly client: Client;
}

/**
 * The lookup context of a prefix command: its guild and channel, and its author as the user, so
 * `linkedMessage` checks the read permissions of whoever ran the command (and of the bot).
 */
export function prefixContext(message: Message): InteractionContext {
  return {
    guild: message.guild,
    guildId: message.guildId,
    channelId: message.channelId,
    user: message.author,
    client: message.client,
  };
}

/**
 * Discord does not resolve mentions typed into a string option (or a modal field), so the IDs found in `text` are
 * looked up in the caches. Only those IDs are looked up, nothing is copied wholesale. Channels
 * are named only when the invoker can see them.
 */
export function interactionMentionNames(
  interaction: InteractionContext,
  text: string,
): MentionNames {
  const users = new Map<string, string>();
  const roles = new Map<string, string>();
  const channels = new Map<string, string>();
  const viewer = interaction.guild?.members.cache.get(interaction.user.id);
  for (const [, id] of text.matchAll(mentionPatterns.user)) {
    if (!id) continue;
    const member = interaction.guild?.members.cache.get(id);
    const user = interaction.client.users.cache.get(id);
    const name = member?.displayName ?? (user ? (user.globalName ?? user.username) : undefined);
    if (name !== undefined) users.set(id, name);
  }
  for (const [, id] of text.matchAll(mentionPatterns.role)) {
    const role = id ? interaction.guild?.roles.cache.get(id) : undefined;
    if (id && role) roles.set(id, role.name);
  }
  for (const [, id] of text.matchAll(mentionPatterns.channel)) {
    const channel = id ? interaction.guild?.channels.cache.get(id) : undefined;
    if (id && channel && channelVisible(channel, interaction.guildId, viewer)) {
      channels.set(id, channel.name);
    }
  }
  return { users, roles, channels };
}

/**
 * What a produce function hands back: the file (with message text to send alongside, for an op
 * that has some), or an error (`null`: nothing was given, show the usage).
 */
export type Produced = { file: AttachmentBuilder; content?: string } | { error: string | null };
export type ProduceDeps = { fetch?: Fetcher; jobs?: ImageJobs };

/** What a queued job hands back: the GIF, its size-ladder step and, when known, the input size. */
interface JobOutput {
  gif: Buffer;
  step: number;
  inputBytes?: number;
}

/**
 * Runs `task` (downloads and drawing) as one queued job, so the timeout, the concurrency limit and
 * the per-user lock cover the downloads too, and attaches the GIF as `fileName`. `ImagingError`s
 * become their user-safe message; anything unexpected is rethrown.
 */
export async function queuedJob(
  kind: string,
  fileName: string,
  userId: string,
  deps: ProduceDeps,
  task: (fetcher: Fetcher, signal: AbortSignal, deadline: number) => Promise<JobOutput>,
): Promise<Produced> {
  const fetcher = deps.fetch ?? globalThis.fetch;
  const jobs = deps.jobs ?? imageJobs;
  try {
    const started = Date.now();
    const output = await jobs.run(userId, (signal, deadline) => task(fetcher, signal, deadline));
    const input = output.inputBytes === undefined ? '' : `${output.inputBytes} bytes in, `;
    container.logger?.debug(
      `imaging ${kind}: ${Date.now() - started}ms, ${input}${output.gif.length} bytes out, ladder step ${output.step}`,
    );
    return { file: new AttachmentBuilder(output.gif, { name: fileName }) };
  } catch (error) {
    if (error instanceof ImagingError) return { error: error.message };
    throw error;
  }
}

/** Builds the input image and renders it with `op`, as one queued job (see `queuedJob`). */
function renderJob(
  prepare: (fetcher: Fetcher, signal: AbortSignal) => Promise<Buffer>,
  op: ImageOperation,
  userId: string,
  deps: ProduceDeps,
  fileName = op.kind === 'gif'
    ? 'image.gif'
    : op.kind === 'effect'
      ? `${op.effect}.gif`
      : op.kind === 'template'
        ? templateFileName(op.template)
        : op.kind === 'petpet' && op.hand === 'cartoon'
          ? 'hand.gif'
          : `${op.kind}.gif`,
): Promise<Produced> {
  return queuedJob(op.kind, fileName, userId, deps, async (fetcher, signal, deadline) => {
    const buffer = await prepare(fetcher, signal);
    const rendered = await renderImage(buffer, op, { signal, deadline });
    return { gif: rendered.gif, step: rendered.step, inputBytes: buffer.length };
  });
}

/**
 * Pick the source, then download and render it as one
 * queued job. `{ error: null }` means nothing was given (show usage); other errors carry a
 * user-safe message.
 */
export async function produceImage(
  inputs: SourceInputs,
  op: ImageOperation,
  userId: string,
  deps: ProduceDeps = {},
): Promise<Produced> {
  const pick = pickSource(inputs);
  if (!pick.ok) return { error: pick.message };
  return renderJob(
    (fetch, signal) => downloadImage(pick.check, { fetch, signal }),
    op,
    userId,
    deps,
  );
}

/** Render explicit media or a visible image from the target, with an avatar as the default. */
export async function produceGreentextImage(
  user: User,
  options: {
    member: GuildMember | APIInteractionGuildMember | null;
    source: Pick<SourceInputs, 'attachment' | 'url'>;
    target?: Message | null;
    text?: string | null;
  },
  deps: ProduceDeps = {},
): Promise<Produced> {
  const { target, source } = options;
  const supplied = options.text?.trim();
  const raw = supplied || target?.content || '';
  const text = greentextText(raw);
  if (!text) return { error: messages.greentextNoText };
  if (source.attachment?.spoiler) return { error: messages.spoiler };

  const explicit = hasDirectSource(source) ? pickSource(source) : null;
  if (explicit && !explicit.ok) return { error: explicit.message };
  const targetImage = !explicit && target ? visibleReplyImage(replyData(target)) : null;

  return queuedJob('greentext', 'greentext.gif', user.id, deps, async (fetch, signal, deadline) => {
    let input: Buffer | undefined;
    let story = text;
    if (targetImage) {
      try {
        input = await downloadImage(targetImage.check, { fetch, signal });
      } catch (error) {
        // A link or untyped attachment in a message might not be an image at all.
        if (
          !(error instanceof ImagingError) ||
          (error.message !== messages.notImage && error.message !== messages.video)
        ) {
          throw error;
        }
      }
      if (input && !supplied && targetImage.link) {
        story = greentextText(raw, targetImage.link);
        if (!story) throw new ImagingError(messages.greentextNoText);
      }
    }
    if (!input) {
      const pick =
        explicit ??
        pickSource({
          avatarUrl: target ? await authorAvatar(target) : avatarUrl(user, options.member),
        });
      if (!pick.ok) throw new ImagingError(pick.message ?? messages.notAllowed);
      input = await downloadImage(pick.check, { fetch, signal });
    }

    const result = await renderImage(
      input,
      { kind: 'greentext', text: story },
      { signal, deadline },
    );
    return { gif: result.gif, step: result.step, inputBytes: input.length };
  });
}

/** An avatar as `avatar.gif`, animated when the avatar is. */
export async function produceAvatarImage(
  url: string,
  userId: string,
  deps: ProduceDeps = {},
): Promise<Produced> {
  const pick = pickSource({ avatarUrl: url });
  if (!pick.ok) return { error: pick.message };
  return renderJob(
    (fetch, signal) => downloadImage(pick.check, { fetch, signal }),
    { kind: 'gif' },
    userId,
    deps,
    'avatar.gif',
  );
}

/**
 * Renders a whole message (see `messageSource`): its image alone, or a screenshot of it. The
 * avatar and image downloads and the drawing all run inside the one queued job.
 */
export async function produceMessageImage(
  snapshot: MessageSnapshot,
  op: ImageOperation,
  userId: string,
  deps: ProduceDeps = {},
): Promise<Produced> {
  const source = messageSource(snapshot.message);
  if (source.kind === 'error') return { error: source.message };
  if (source.kind === 'image') {
    return renderJob(
      (fetch, signal) => downloadImage(source.check, { fetch, signal }),
      op,
      userId,
      deps,
    );
  }
  // A bubble gets room above the screenshot and the bubble shaped for it; a caption needs neither.
  const bubble = op.kind === 'bubble';
  return renderJob(
    (fetch, signal) => renderScreenshot(snapshot, source, { fetch, signal, headroom: bubble }),
    bubble ? { ...op, shape: 'message' } : op,
    userId,
    deps,
  );
}

/**
 * Renders a message as a quote: only its text, with the author's avatar and name (attachments,
 * embeds and stickers are ignored). The text is checked first, so a textless or overlong message
 * is refused without queuing; the avatar download and the drawing run as one queued job. Take
 * the snapshot with `avatarSize: 512`.
 */
export async function produceQuoteImage(
  snapshot: MessageSnapshot,
  userId: string,
  deps: ProduceDeps = {},
  options: { theme?: QuoteThemeName } = {},
): Promise<Produced> {
  try {
    quoteText(snapshot.message.content, snapshot.names);
  } catch (error) {
    if (error instanceof ImagingError) return { error: error.message };
    throw error;
  }
  return queuedJob('quote', 'quote.gif', userId, deps, async (fetch, signal, deadline) => {
    const quote = await renderQuote(snapshot, { fetch, signal, deadline, ...options });
    return { gif: quote.gif, step: quote.step };
  });
}

/** Avatar sizes a snapshot can ask for: 128 px for a screenshot, 512 px for a quote. */
export type SnapshotAvatarSize = 128 | 512;

/**
 * A message as plain data for the screenshot (and the quote): the member's display name, colour
 * and avatar when they are still in the guild (fetched if uncached), else the user's. `viewer` is
 * who runs the command; channels they cannot see stay unnamed. The avatar is always a static PNG.
 */
export async function messageSnapshot(
  message: Message,
  viewer: GuildMember | null,
  options: { avatarSize?: SnapshotAvatarSize } = {},
): Promise<MessageSnapshot> {
  const member =
    message.member ??
    (message.webhookId
      ? null
      : await message.guild?.members.fetch(message.author.id).catch(() => null)) ??
    null;
  const avatarOptions = {
    size: options.avatarSize ?? 128,
    extension: 'png',
    forceStatic: true,
  } as const;
  return {
    author: {
      name: member?.displayName ?? message.author.displayName,
      username: message.author.username,
      color: member?.displayHexColor ?? null,
      avatarUrl: (member ?? message.author).displayAvatarURL(avatarOptions),
    },
    createdTimestamp: message.createdTimestamp,
    message: replyData(message),
    names: messageMentionNames(message, viewer),
  };
}

/**
 * Whether a person wrote `message`. Bots and webhooks can post any text under any name, and the
 * content of a system notice is not something its author said, so none of them are quotable.
 */
export function writtenByPerson(message: Message): boolean {
  return !message.author.bot && !message.webhookId && !message.system;
}

/**
 * The message a prefix command replies to, only when it is a plain reply in the same channel (a
 * forward can point into another channel or guild).
 */
export async function repliedMessage(message: Message): Promise<Message | null> {
  const reference = message.reference;
  if (!reference?.messageId) return null;
  if (reference.type !== undefined && reference.type !== MessageReferenceType.Default) return null;
  if (reference.channelId !== message.channelId) return null;
  if (reference.guildId !== undefined && reference.guildId !== message.guildId) return null;
  const referenced = await message.fetchReference().catch(() => null);
  return referenced?.guildId === message.guildId ? referenced : null;
}

const readPermissions = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;

/**
 * Whether `member` may read the history of `channel`. A thread takes its parent's permissions; a
 * private thread also needs membership (or Manage Threads).
 */
export async function canReadHistory(
  channel: GuildBasedChannel,
  member: GuildMember,
): Promise<boolean> {
  const permissions = channel.permissionsFor(member);
  if (!permissions?.has(readPermissions)) return false;
  if (
    channel.type === ChannelType.PrivateThread &&
    !permissions.has(PermissionFlagsBits.ManageThreads)
  ) {
    return Boolean(await channel.members.fetch({ member: member.id }).catch(() => null));
  }
  return true;
}

/**
 * A text channel of the interaction's guild whose history both the invoker and the bot may read,
 * or `null` (no cached guild, the bot is not in the server, another guild, or a missing read
 * permission). What `linkedMessage` checks before it fetches, and the quote's reply chain too.
 */
export async function readableChannel(
  interaction: InteractionContext,
  channelId: string,
): Promise<GuildTextBasedChannel | null> {
  const guild = interaction.guild;
  if (!guild || interaction.guildId !== guild.id) return null;
  const channel =
    guild.channels.cache.get(channelId) ??
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel || channel.guildId !== guild.id || !channel.isTextBased()) return null;

  const [member, me] = await Promise.all([
    guild.members.fetch(interaction.user.id).catch(() => null),
    guild.members.me ?? guild.members.fetchMe().catch(() => null),
  ]);
  if (!member || !me) return null;
  if (!(await canReadHistory(channel, member)) || !(await canReadHistory(channel, me))) {
    return null;
  }
  return channel;
}

/**
 * Resolves `/bubble message:` (also `/caption message:`, the caption modal, `/quote message:` and
 * `?quote <link>` through `prefixContext`) to a message, or `null` for anything the invoker may not see: a bad
 * link, another guild, a channel outside this guild, a channel the invoker or the bot cannot read
 * the history of, or a missing message. The caller answers every `null` the same way, so the
 * reply never tells whether a message exists.
 */
export async function linkedMessage(
  interaction: InteractionContext,
  raw: string,
): Promise<Message | null> {
  const link = parseMessageLink(raw);
  const guild = interaction.guild;
  if (!link || !guild || interaction.guildId !== guild.id) return null;
  if (link.guildId !== null && link.guildId !== guild.id) return null;

  const channelId = link.channelId ?? interaction.channelId;
  if (!channelId) return null;
  const channel = await readableChannel(interaction, channelId);
  if (!channel) return null;

  const message = await channel.messages.fetch(link.messageId).catch(() => null);
  if (!message || message.guildId !== guild.id || message.channelId !== channel.id) return null;
  return message;
}

/** What a slash command answers when no image source was given. */
export const slashUsage = 'Give me an image: attach one, paste a link, or pick a user.';

/**
 * A prefix image command's failure: a card, since the plain text it used to reply with is not a
 * card any more. A prefix reply cannot be ephemeral, so the card is public.
 */
export function prefixImageError(text: string) {
  return cardReply(card(accents.error, text));
}

/** A prefix image command's usage: how to give it an image. */
export function prefixImageUsage(text: string) {
  return cardReply(card(accents.brand, text));
}

/**
 * A prefix image command's answer when it produced no image: the error as a card, or the usage
 * when nothing was given. The two answers must stay in step across the image commands.
 */
export function prefixImageFailure(result: { error: string | null }, usage: string) {
  return result.error ? prefixImageError(result.error) : prefixImageUsage(usage);
}

/**
 * Whether the bot may attach files in the channel of a prefix message (fetches itself if uncached;
 * a failed fetch reads as no).
 */
export async function canAttachFiles(message: Message): Promise<boolean> {
  const me =
    message.guild?.members.me ?? (await message.guild?.members.fetchMe().catch(() => null));
  return Boolean(
    me &&
      message.guild &&
      message.channel.isSendable() &&
      'permissionsFor' in message.channel &&
      message.channel.permissionsFor(me)?.has(PermissionFlagsBits.AttachFiles),
  );
}

/** The configured command prefix (`COMMAND_PREFIX`), as set on the client. */
export function commandPrefix(client: Client): string {
  const configured = client.options.defaultPrefix;
  return (Array.isArray(configured) ? configured[0] : configured) ?? '?';
}

/**
 * Finishes a slash image command whose reply is already deferred (publicly): edits in the file, or
 * drops the public deferred reply and answers the error ephemerally. When `run` throws something
 * unexpected the deferred reply is dropped too (the first follow-up would otherwise replace the
 * public "thinking..." message and stay public) and the error is rethrown.
 */
export async function replyWithImage(
  interaction: CommandInteraction | ModalSubmitInteraction,
  run: () => Promise<Produced>,
  usage = slashUsage,
): Promise<void> {
  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (error) {
    await interaction.deleteReply().catch(() => undefined);
    throw error;
  }
  if ('file' in result) {
    await interaction.editReply({
      files: [result.file],
      ...(result.content === undefined ? {} : { content: result.content }),
    });
    return;
  }
  await interaction.deleteReply().catch(() => undefined);
  await interaction.followUp(errorReply(result.error ?? usage));
}

/**
 * Downloads two avatars and draws them with `render`, as one queued job (see `queuedJob`): a
 * two-image op such as `/ship` or `/act`. Both go through the allowlist and the capped downloader
 * (once when both are the same URL). A missing, refused or broken avatar is `null` (the op draws a
 * placeholder), so one bad avatar never fails the whole image.
 */
export async function producePairImage(
  urls: readonly [string, string],
  render: (
    avatars: [Buffer | null, Buffer | null],
    signal: AbortSignal,
    deadline: number,
  ) => Promise<Pick<DrawnResult, 'gif' | 'step'>>,
  options: { kind: string; fileName: string; userId: string },
  deps: ProduceDeps = {},
): Promise<Produced> {
  return queuedJob(
    options.kind,
    options.fileName,
    options.userId,
    deps,
    async (fetch, signal, deadline) => {
      const download = async (url: string): Promise<Buffer | null> => {
        const pick = pickSource({ avatarUrl: url });
        if (!pick.ok) return null;
        return downloadImage(pick.check, { fetch, signal }).catch((error: unknown) => {
          if (signal.aborted) throw error;
          return null;
        });
      };
      const [first, second] = urls;
      const a = download(first);
      const b = second === first ? a : download(second);
      // Both at once: awaiting one by one would leave the second rejection unhandled on abort.
      const avatars: [Buffer | null, Buffer | null] = await Promise.all([a, b]);
      signal.throwIfAborted();
      const result = await render(avatars, signal, deadline);
      return { gif: result.gif, step: result.step };
    },
  );
}
