import { container } from '@sapphire/framework';
import { gambaOutcomes, type OutcomeKey } from './outcomes.js';

interface ApplicationEmojiData {
  id: string;
  name: string | null;
  animated: boolean | null;
}

/**
 * Looks up the application's own emojis by name, so the reels work for whoever runs the bot.
 * Never throws: an emoji that is missing, or a failed fetch, leaves the Unicode fallback.
 */
export async function loadGambaEmojis(
  fetch: () => Promise<Iterable<ApplicationEmojiData>>,
): Promise<void> {
  try {
    const byName = new Map<string, string>();
    for (const { id, name, animated } of await fetch()) {
      if (name === null) continue;
      byName.set(name.toLowerCase(), `<${animated ? 'a' : ''}:${name}:${id}>`);
    }

    const found = new Map<OutcomeKey, string>();
    const missing: string[] = [];
    for (const { key, emojiName } of gambaOutcomes) {
      const markup = byName.get(emojiName.toLowerCase());
      if (markup === undefined) missing.push(emojiName);
      else found.set(key, markup);
    }
    container.gambaEmojis = found;
    if (missing.length > 0) {
      container.logger.warn(
        `Missing application emojis, using fallbacks for: ${missing.join(', ')}`,
      );
    }
  } catch (error) {
    container.logger.warn('Could not fetch application emojis, using fallbacks', error);
  }
}
