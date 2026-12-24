import type {
  APIInteractionDataResolvedGuildMember,
  APIInteractionGuildMember,
  ChatInputCommandInteraction,
  Client,
  Guild,
  GuildBasedChannel,
  GuildMember,
  Message,
  User,
} from 'discord.js';
import {
  ChannelType,
  MessageReferenceType,
  PermissionFlagsBits,
  StickerFormatType,
} from 'discord.js';
import { messages } from './errors.js';
import {
  type AttachmentData,
  hasDirectSource,
  type ReplyData,
  type SourceInputs,
  type StickerData,
} from './source.js';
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
