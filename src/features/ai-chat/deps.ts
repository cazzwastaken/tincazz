import type { Container } from '@sapphire/framework';
import { guildPrefix } from '../settings/prefix.js';
import { buildCommandSummary } from './commands.js';
import type { AiChatDeps } from './respond.js';

/** The summary is built once per command store: the same text keeps the prompt cacheable. */
let summary: { store: unknown; text: string | undefined } | undefined;

/**
 * What `answerMention` needs from the running bot, or undefined when AI chat is off (no API key)
 * or the bot's user is not known yet. Commands that are only context menus are not listed to the
 * model, since nobody can type them.
 */
export function createAiChatDeps(
  container: Container,
  botId: string | undefined = container.client.user?.id,
): AiChatDeps | undefined {
  const { aiChat: runtime, db, logger, stores } = container;
  if (!runtime || !botId) return undefined;
  const commands = stores.get('commands');
  if (summary?.store !== commands) {
    summary = {
      store: commands,
      text: buildCommandSummary(
        [...commands.values()].filter((command) => typeof command.chatInputRun === 'function'),
      ),
    };
  }
  return {
    db,
    runtime,
    botId,
    ...(summary.text ? { commandSummary: summary.text } : {}),
    // Only a command people can type after the mention counts: a context menu cannot swallow a question.
    isCommand: (word) => {
      const command = commands.get(word) ?? commands.aliases.get(word);
      return command !== undefined && typeof command.messageRun === 'function';
    },
    // Image commands leave a mention to AI chat (`mentionLeftToAiChat`): "@bot pet names?" is a question.
    yieldsMention: (word) =>
      (commands.get(word) ?? commands.aliases.get(word))?.category === 'image',
    prefix: (guildId) => guildPrefix(db, guildId),
    logger,
  };
}
