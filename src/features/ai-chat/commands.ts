import { aiChat } from './config.js';

/** The parts of a command the summary reads. */
export interface CommandInfo {
  name: string;
  description?: string | null;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The bot's own commands as a block for the system message, so a question about the bot gets a
 * real answer instead of a guess. Sorted, so the same commands always make the same text and the
 * provider's prompt cache keeps working; cut at a whole line when too long.
 */
export function buildCommandSummary(commands: Iterable<CommandInfo>): string | undefined {
  const lines = [...commands]
    .filter((command) => command.name !== '')
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((command) => {
      const description = oneLine(command.description ?? '');
      return description === '' ? `/${command.name}` : `/${command.name}: ${description}`;
    });
  if (lines.length === 0) return undefined;
  const kept: string[] = [];
  let chars = aiChat.commands.intro.length;
  for (const line of lines) {
    if (chars + line.length + 1 > aiChat.commands.maxChars) break;
    kept.push(line);
    chars += line.length + 1;
  }
  return `${aiChat.commands.intro}\n${kept.join('\n')}`;
}
