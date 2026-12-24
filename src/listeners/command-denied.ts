import {
  type ChatInputCommandDeniedPayload,
  type ContextMenuCommandDeniedPayload,
  container,
  Events,
  Identifiers,
  Listener,
  type MessageCommandDeniedPayload,
  type UserError,
} from '@sapphire/framework';
import { mentionLeftToAiChat } from '../features/ai-chat/index.js';
import { accents, card, cardReply, discordTime, errorReply } from '../features/ui/index.js';

/** A precondition can opt out of the reply (for example when it already answered). */
function isSilent(error: UserError): boolean {
  return Reflect.get(Object(error.context), 'silent') === true;
}

function logReplyFailure(what: string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  container.logger.warn(`Could not send the denial reply for ${what}: ${reason}`);
}

const cannotRunHere = 'That command cannot run here.';

/**
 * The bot's wording for the denials of Sapphire's built-in preconditions, whose own messages name
 * framework terms ("this chat input command"). The two missing-permission denials are not here:
 * their messages list the permissions and read plainly.
 */
const builtInDenials: Readonly<Record<string, string>> = {
  [Identifiers.PreconditionRunIn]: 'That command does not work in this kind of channel.',
  [Identifiers.PreconditionNSFW]: 'That command only works in age-restricted channels.',
  [Identifiers.CommandDisabled]: 'That command is turned off.',
  [Identifiers.PreconditionClientPermissionsNoClient]: cannotRunHere,
  [Identifiers.PreconditionClientPermissionsNoPermissions]: cannotRunHere,
  [Identifiers.PreconditionUserPermissionsNoPermissions]: cannotRunHere,
  [Identifiers.PreconditionMissingChatInputHandler]: cannotRunHere,
  [Identifiers.PreconditionMissingContextMenuHandler]: cannotRunHere,
  [Identifiers.PreconditionMissingMessageHandler]: cannotRunHere,
  [Identifiers.PreconditionUnavailable]: cannotRunHere,
};

/** How long a cooldown denial says is left, in milliseconds. */
function cooldownRemaining(error: UserError): number | undefined {
  const remaining = Reflect.get(Object(error.context), 'remaining');
  return typeof remaining === 'number' && Number.isFinite(remaining) && remaining > 0
    ? remaining
    : undefined;
}

/**
 * What a denied user reads. Built-in denials get the bot's own short wording; a precondition of
 * this bot (and anything unknown) keeps the message it wrote.
 */
export function denialText(error: UserError, now: number = Date.now()): string {
  if (error.identifier === Identifiers.PreconditionCooldown) {
    const remaining = cooldownRemaining(error);
    if (remaining === undefined) return 'On cooldown: try again in a moment.';
    // Rounded up to the second, so the relative time never reads as already past.
    return `On cooldown: try again ${discordTime(Math.ceil((now + remaining) / 1000) * 1000)}.`;
  }
  return builtInDenials[error.identifier] ?? error.message;
}

/** Prefix cooldown notices already sent: `user:command` to when the next one may be sent. */
const cooldownNotices = new Map<string, number>();
export const cooldownNoticeLimits = { maxEntries: 1000, fallbackMs: 5000 } as const;

/**
 * Whether a prefix cooldown denial gets a reply: the first one in a cooldown window does, the rest
 * are ignored, so spamming a command on cooldown posts one public card, not one per message.
 */
export function claimCooldownNotice(key: string, remainingMs: number | undefined, now: number) {
  const until = cooldownNotices.get(key);
  if (until !== undefined && until > now) return false;
  cooldownNotices.delete(key);
  if (cooldownNotices.size >= cooldownNoticeLimits.maxEntries) {
    for (const [other, expires] of cooldownNotices) {
      if (expires <= now) cooldownNotices.delete(other);
    }
    // Still full of live entries: drop the oldest, which at worst allows one more notice.
    const oldest = cooldownNotices.keys().next();
    if (cooldownNotices.size >= cooldownNoticeLimits.maxEntries && !oldest.done) {
      cooldownNotices.delete(oldest.value);
    }
  }
  cooldownNotices.set(key, now + (remainingMs ?? cooldownNoticeLimits.fallbackMs));
  return true;
}

/** Forgets the notices sent, for tests. */
export function resetCooldownNotices(): void {
  cooldownNotices.clear();
}

/** Replies to a denied application command, as a follow-up when it was already answered. */
async function replyDenied(
  error: UserError,
  interaction:
    | ChatInputCommandDeniedPayload['interaction']
    | ContextMenuCommandDeniedPayload['interaction'],
): Promise<void> {
  if (isSilent(error)) return;
  try {
    const reply = errorReply(denialText(error));
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(reply);
    } else {
      await interaction.reply(reply);
    }
  } catch (failure) {
    logReplyFailure(`interaction ${interaction.id}`, failure);
  }
}

/** Tells the user why a slash command was not run (cooldown, wrong channel type, ...). */
export class ChatInputCommandDeniedListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ChatInputCommandDeniedReply', event: Events.ChatInputCommandDenied });
  }

  public override async run(error: UserError, { interaction }: ChatInputCommandDeniedPayload) {
    await replyDenied(error, interaction);
  }
}

/** Tells the user why a context menu command was not run. */
export class ContextMenuCommandDeniedListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, {
      name: 'ContextMenuCommandDeniedReply',
      event: Events.ContextMenuCommandDenied,
    });
  }

  public override async run(error: UserError, { interaction }: ContextMenuCommandDeniedPayload) {
    await replyDenied(error, interaction);
  }
}

/** Tells the user why a prefix command was not run. */
export class MessageCommandDeniedListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'MessageCommandDeniedReply', event: Events.MessageCommandDenied });
  }

  public override async run(
    error: UserError,
    { message, command, context }: MessageCommandDeniedPayload,
  ) {
    if (isSilent(error)) return;
    // "@bot pet names?" is AI chat's question: an image command's cooldown must not answer it too.
    if (
      command?.category === 'image' &&
      mentionLeftToAiChat(container.aiChat, container.db, message, context?.prefix)
    ) {
      return;
    }
    const now = Date.now();
    if (
      error.identifier === Identifiers.PreconditionCooldown &&
      !claimCooldownNotice(`${message.author.id}:${command.name}`, cooldownRemaining(error), now)
    ) {
      return;
    }
    try {
      // A prefix reply cannot be ephemeral, so the card is public.
      await message.reply(cardReply(card(accents.error, denialText(error, now))));
    } catch (failure) {
      logReplyFailure(`message ${message.id}`, failure);
    }
  }
}
