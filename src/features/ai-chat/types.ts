import type { Db } from '../../db/index.js';
import type { RecentMessage } from './channel-context.js';
import type { EmbedPicture, ImageAttachment, StickerPicture } from './images.js';
import type { ReplyOptions } from './reply-options.js';
import type { AiChatRuntime } from './runtime.js';
import type { AskerRoles } from './store.js';

/** The parts of a message the feature reads. */
export interface AiChatMessage {
  /** The message's ID: recent messages are those before it. */
  id?: string;
  content: string;
  author: { bot: boolean; id: string; username?: string | null; displayName?: string | null };
  webhookId?: string | null;
  system?: boolean;
  /** When the question was sent, so the prompt's clock is the conversation's clock. */
  createdTimestamp?: number | null;
  guildId: string | null;
  channelId: string;
  /** The sender's server profile, whose display name is the nickname people see. */
  member?: { displayName?: string | null; roles?: unknown } | null;
  /** The asker's roles when `member` cannot carry them (an interaction's raw member). */
  askerRoles?: AskerRoles;
  /** Files attached to the question, shown to the model when pictures are on. */
  attachments?: { values(): Iterable<ImageAttachment> };
  /** Link previews, whose pictures the model is shown too. */
  embeds?: readonly EmbedPicture[];
  stickers?: { values(): Iterable<StickerPicture> };
  /** What the asker may do in the channel, when known (an interaction reports it directly). */
  askerPermissions?: { has(permissions: bigint[]): boolean } | null;
  /** The message this one replies to: the bot's answer, when the conversation continues. */
  reference?: { messageId?: string | null; type?: number | null } | null;
  /** The bot's member, to check it can post before any money is spent, and the server's name. */
  guild?: { name?: string | null; members: { me: unknown } } | null;
  channel: {
    name?: string | null;
    isThread(): boolean;
    parentId?: string | null;
    sendTyping?: () => Promise<unknown>;
    permissionsFor?: (member: never) => { has(permissions: bigint[]): boolean } | null;
    /** The channel's messages (discord.js `TextBasedChannel#messages`). */
    messages?: {
      delete?: (id: string) => Promise<unknown>;
      fetch(options: {
        limit: number;
        before?: string;
      }): Promise<{ values(): Iterable<RecentMessage> }>;
    };
  };
  reply(options: ReplyOptions): Promise<unknown>;
  /** Reacts to the question (discord.js `Message#react`); a held-back question gets one. */
  react?: (emoji: string) => Promise<unknown>;
  /** The message this one replies to (discord.js `Message#fetchReference`). */
  fetchReference?: () => Promise<QuotedMessage>;
}

/** The parts of a replied-to message the feature reads. */
export interface QuotedMessage {
  content: string;
  author: { id: string; username?: string | null; displayName?: string | null };
  member?: { displayName?: string | null } | null;
  embeds?: readonly ({ title?: string | null; description?: string | null } & EmbedPicture)[];
  attachments?: { values(): Iterable<ImageAttachment> };
  stickers?: { values(): Iterable<StickerPicture> };
}

export interface AiChatDeps {
  db: Db;
  runtime: AiChatRuntime;
  /** The bot's user ID. */
  botId: string;
  /** Whether a word is a command name or alias, so "@bot help" stays the command. */
  isCommand(word: string): boolean;
  /**
   * Whether a command word after a mention is still a question for AI chat: the image commands
   * stand aside when AI chat takes the mention (`mentionLeftToAiChat`). A prefixed `?pet` stays
   * the command either way.
   */
  yieldsMention?(word: string): boolean;
  /** The bot's own commands as a prompt block (`buildCommandSummary`), so it can explain itself. */
  commandSummary?: string;
  /** A server's prefix for prefix commands: a follow-up that starts with it is a command, not a question. */
  prefix?(guildId: string): string;
  logger: { warn(message: string): void; error(message: string): void };
  now?: () => number;
}

/** Why a question got no answer and no reply (`ignored` is simply not a question for the bot). */
export type SkipReason =
  | 'ignored'
  | 'honeypot'
  | 'not_allowed'
  | 'cannot_reply'
  | 'cooldown'
  | 'rate'
  | 'quiet'
  | 'budget'
  | 'failed';

/** How a caller other than a plain @-mention asks a question. */
export interface AnswerOptions {
  /** The question itself, instead of one read from the message's mention or reply. */
  question?: string;
  /**
   * The user's own words, for the keyword gates (search, channel context, fact check) when
   * `question` is an instruction the bot wrote. Without it a given question triggers none of them.
   */
  gateQuestion?: string;
  /** Characters of the replied-to message kept (default `aiChat.quoted.maxChars`). */
  quotedMaxChars?: number;
  /**
   * The message whose conversation is sent as history, instead of the one the message replies to
   * (null: none). A regenerated answer asks again from the same earlier turns.
   */
  historyId?: string | null;
  /**
   * What to remember: the turn it continues and the question as stored (default: as asked),
   * instead of the defaults.
   */
  store?: { parentId: string | null; question?: string };
  /** A failure is not posted: the answer being replaced stays as it is. */
  keepOnFailure?: boolean;
  /** Never look anything up in the server: the question is about the bot's own answer. */
  noLookups?: boolean;
  /** The reply goes through an interaction, so the channel permissions of the bot do not apply. */
  viaInteraction?: boolean;
}
