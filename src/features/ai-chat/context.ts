/** The parts of a message that describe where a question was asked. */
export interface Scene {
  guild?: { id?: string | null; name?: string | null } | null;
  channel: { name?: string | null; isThread(): boolean };
  author: { id: string; username?: string | null; displayName?: string | null };
  /** Epoch milliseconds. */
  now: number;
}

/**
 * A name is data, never markup for the prompt: one line, no control or invisible formatting
 * characters (bidi overrides, zero-width joiners, which also splits emoji sequences), short.
 */
function name(value: string | null | undefined, max = 80): string | undefined {
  const cleaned = value
    ?.replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim();
  return cleaned ? Array.from(cleaned).slice(0, max).join('') : undefined;
}

/**
 * A short block telling the model where it is answering. Questions like "what's this channel
 * about", "who am I" or "is this out yet" are what it is for, so the time is included.
 */
export function formatScene(scene: Scene): string {
  const lines: string[] = [];
  const guild = name(scene.guild?.name);
  const guildId = name(scene.guild?.id);
  const channel = name(scene.channel.name);
  if (guild || guildId || channel) {
    const where = [
      guild || guildId
        ? `the server${guild ? ` "${guild}"` : ''}${guildId ? ` (guild ID ${guildId})` : ''}`
        : undefined,
      channel
        ? `the channel #${channel}${scene.channel.isThread() ? ' (a thread)' : ''}`
        : undefined,
    ].filter((part): part is string => part !== undefined);
    lines.push(`Where: ${where.join(', ')}.`);
  }
  const who =
    name(scene.author.displayName) ?? name(scene.author.username) ?? name(scene.author.id);
  lines.push(`Who: ${who} (user ID ${scene.author.id}).`);
  lines.push(`When: ${new Date(scene.now).toUTCString()}.`);
  return lines.join('\n');
}
