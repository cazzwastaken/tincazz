import type {
  APIInteractionDataResolvedGuildMember,
  APIInteractionGuildMember,
  ChatInputCommandInteraction,
  GuildMember,
  Message,
  User,
} from 'discord.js';
import { serverPrefix } from '../../settings/prefix.js';
import { errorReply } from '../../ui/index.js';
import { commandRemainder } from '../args.js';
import {
  authorAvatar,
  avatarUrl,
  interactionInputs,
  interactionMentionNames,
  messageInputs,
  messageMentionNames,
  repliedMessage,
  replyData,
} from '../discord-inputs.js';
import { produceImage } from '../discord-produce.js';
import {
  canAttachFiles,
  prefixImageError,
  prefixImageFailure,
  prefixImageUsage,
  replyWithImage,
} from '../discord-replies.js';
import { ImagingError, messages } from '../errors.js';
import { hasDirectSource, pickSource, type SourceInputs } from '../source.js';
import {
  cleanSubjectName,
  sanitizeTemplateText,
  type TemplateField,
  type TemplateSourceArgs,
} from './args.js';
import type { TemplateOp } from './ops.js';
import { ripYears } from './rip.js';
import { rewardText } from './wanted.js';

/** The user a template is about, when the picture is someone's avatar. */
export interface Subject {
  id: string;
  name: string;
}

/** What a command builds its template from, once the source is known. */
export interface TemplateContext {
  /** the user whose avatar is used, if it is one */
  subject?: Subject;
  /** who ran the command */
  invokerId: string;
  /** `sanitizeTemplateText` with the mentions of this message or interaction */
  text: (raw: string, field: TemplateField) => string;
}

type AnyMember =
  GuildMember | APIInteractionGuildMember | APIInteractionDataResolvedGuildMember | null;

/**
 * The name shown for a user: their server nickname, else their display name, else username, skipping
 * one the bundled fonts cannot draw any of (a nickname all in Japanese falls back to the username).
 */
export function subjectOf(user: User, member: AnyMember): Subject {
  const nick =
    member && 'displayName' in member && typeof member.displayName === 'string'
      ? member.displayName
      : member && 'nick' in member && typeof member.nick === 'string'
        ? member.nick
        : null;
  const names = [nick, user.globalName, user.username].map((name) => cleanSubjectName(name ?? ''));
  return { id: user.id, name: names.find((name) => name.length > 0) ?? '' };
}

/**
 * A slash template's source and subject: the `user` option (that user), an image or link (no
 * subject), or with nothing given the invoker.
 */
export function slashTemplateSource(interaction: ChatInputCommandInteraction): {
  inputs: SourceInputs;
  subject?: Subject;
} {
  const inputs = interactionInputs(interaction);
  const user = interaction.options.getUser('user');
  if (user && inputs.attachment === undefined && inputs.url === undefined) {
    return { inputs, subject: subjectOf(user, interaction.options.getMember('user')) };
  }
  if (!hasDirectSource(inputs)) {
    inputs.avatarUrl = avatarUrl(interaction.user, interaction.member);
    return { inputs, subject: subjectOf(interaction.user, interaction.member) };
  }
  return { inputs };
}

/**
 * A prefix template's source, with petpet's precedence: an attachment or link, a named user, the
 * replied-to message (its image, else its author), then the caller.
 */
export async function prefixTemplateSource(
  message: Message,
  args: TemplateSourceArgs,
): Promise<{ inputs: SourceInputs; subject?: Subject } | { error: string }> {
  const inputs = await messageInputs(message, args.url === undefined ? {} : { url: args.url }, {
    reply: false,
  });
  if (hasDirectSource(inputs)) return { inputs };
  if (args.userId !== undefined) {
    const member = await message.guild?.members.fetch(args.userId).catch(() => null);
    const user = member?.user ?? (await message.client.users.fetch(args.userId).catch(() => null));
    if (!user) return { error: messages.userNotFound };
    return {
      inputs: { avatarUrl: avatarUrl(user, member ?? null) },
      subject: subjectOf(user, member ?? null),
    };
  }
  if (message.reference?.messageId) {
    const target = await repliedMessage(message);
    if (!target) return { error: messages.messageNotFound };
    const reply = replyData(target);
    if (pickSource({ reply }).ok) return { inputs: { reply } };
    return {
      inputs: { avatarUrl: await authorAvatar(target) },
      subject: subjectOf(target.author, target.member),
    };
  }
  return {
    inputs: { avatarUrl: await authorAvatar(message) },
    subject: subjectOf(message.author, message.member),
  };
}

/**
 * Runs a slash template command: picks the source, builds the template (text errors are answered
 * privately before deferring) and replies with the GIF.
 */
export async function runSlashTemplate(
  interaction: ChatInputCommandInteraction,
  build: (context: TemplateContext) => TemplateOp,
): Promise<unknown> {
  const { inputs, subject } = slashTemplateSource(interaction);
  let template: TemplateOp;
  try {
    template = build({
      ...(subject ? { subject } : {}),
      invokerId: interaction.user.id,
      text: (raw, field) =>
        sanitizeTemplateText(raw, field, interactionMentionNames(interaction, raw)),
    });
  } catch (error) {
    if (error instanceof ImagingError) return interaction.reply(errorReply(error.message));
    throw error;
  }
  await interaction.deferReply();
  return replyWithImage(interaction, () =>
    produceImage(inputs, { kind: 'template', template }, interaction.user.id),
  );
}

/**
 * Runs a prefix template command after the command's own guards (in a server, not a mention left
 * to AI chat): checks Attach Files, parses the words after the command with `parse`, resolves the
 * source and replies with the GIF, or with an error or usage card.
 */
export async function runPrefixTemplate<A extends TemplateSourceArgs>(
  message: Message,
  invoked: string,
  spec: {
    usage: (prefix: string) => string;
    parse: (rest: string, invoked: string) => A | { error: 'usage' };
    build: (args: A, context: TemplateContext) => TemplateOp;
  },
): Promise<unknown> {
  if (!(await canAttachFiles(message))) {
    return message.reply(prefixImageError(messages.noAttachFiles));
  }
  const prefix = serverPrefix(message.guildId);
  const usage = spec.usage(prefix);
  const parsed = spec.parse(
    commandRemainder(message.content, prefix, invoked),
    invoked.toLowerCase(),
  );
  if ('error' in parsed) return message.reply(prefixImageUsage(usage));
  const resolved = await prefixTemplateSource(message, parsed);
  if ('error' in resolved) return message.reply(prefixImageError(resolved.error));
  const names = messageMentionNames(message, message.member);
  let template: TemplateOp;
  try {
    template = spec.build(parsed, {
      ...(resolved.subject ? { subject: resolved.subject } : {}),
      invokerId: message.author.id,
      text: (raw, field) => sanitizeTemplateText(raw, field, names),
    });
  } catch (error) {
    if (error instanceof ImagingError) return message.reply(prefixImageError(error.message));
    throw error;
  }
  if ('sendTyping' in message.channel) {
    await message.channel.sendTyping().catch(() => undefined);
  }
  const result = await produceImage(
    resolved.inputs,
    { kind: 'template', template },
    message.author.id,
  );
  if ('file' in result) return message.reply({ files: [result.file] });
  return message.reply(prefixImageFailure(result, usage));
}

/**
 * A wanted poster: the name typed, else the user's; the reward typed (an amount reads as dollars),
 * else the user's own bounty (the invoker's, for a picture).
 */
export function wantedOp(name: string, reward: string, context: TemplateContext): TemplateOp {
  return {
    kind: 'wanted',
    name: context.text(name, 'name') || (context.subject?.name ?? ''),
    reward: rewardText(context.text(reward, 'reward'), context.subject?.id ?? context.invokerId),
  };
}

/** A headstone: the name typed, else the user's; their account's years; the epitaph, if any. */
export function ripOp(
  name: string,
  epitaph: string,
  context: TemplateContext,
  now = Date.now(),
): TemplateOp {
  return {
    kind: 'rip',
    name: context.text(name, 'name') || (context.subject?.name ?? ''),
    years: context.subject ? ripYears(context.subject.id, now) : '',
    epitaph: context.text(epitaph, 'epitaph'),
  };
}
