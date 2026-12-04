import { escapeMarkdown } from 'discord.js';

/**
 * Staff-written text (a case reason, a note, an AutoMod rule name, a server name) made safe to show
 * inside a message: Markdown and masked links are escaped and `<` is replaced, so no mention,
 * channel, emoji or timestamp markup renders. Mentions never ping anyway (`allowedMentions`).
 */
export function staffText(text: string): string {
  return escapeMarkdown(text.replaceAll('<', '‹'), { maskedLink: true });
}
