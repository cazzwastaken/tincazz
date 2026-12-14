import type { HoneypotRotation } from '../../db/schema.js';

/**
 * Names the bot gives the honeypot channel. Each one tells a person not to post there, none says
 * "honeypot" (some spam scripts skip a channel by that name), and several carry words such scripts
 * may look for (chat, general, links, media) so a scanner is drawn in. Valid Discord text channel
 * names: lower case, no spaces, at most 100 characters (`test/honeypot-names.test.ts`).
 */
export const honeypotNames = [
  'do-not-post',
  'dont-chat-here',
  'no-chat-here',
  'chat-closed',
  'not-a-chat',
  'general-do-not-post',
  'not-general',
  'links-not-here',
  'media-do-not-post',
  'no-media-here',
  'talk-elsewhere',
  'post-nothing-here',
  'no-messages-please',
  'please-dont-type',
  'do-not-type-here',
  'stay-quiet',
  'quiet-zone',
  'silent-channel',
  'keep-it-empty',
  'empty-on-purpose',
  'leave-this-blank',
  'look-dont-type',
  'read-dont-reply',
  'hands-off-do-not-post',
  'off-limits',
  'keep-out',
  'no-entry',
  'nothing-to-see-here',
  'posting-disabled',
  'messages-not-allowed',
  'do-not-reply-here',
  'dont-say-anything',
  'shh-no-messages',
  'radio-silence',
  'no-typing-zone',
  'not-for-chatting',
  'reserved-do-not-post',
  'wrong-channel',
  'not-for-messages',
  'closed-do-not-post',
] as const;

/** The longest name Discord accepts for a channel. */
export const channelNameMax = 100;

export type ChannelNameResult = { ok: true; name: string } | { ok: false; error: string };

// Letters, digits and marks in any script, dashes, underscores and emoji (with their joiners).
const allowed = /^(?:[\p{L}\p{N}\p{M}\p{Extended_Pictographic}_-]|‍|️)+$/u;

/**
 * Turns what staff typed into a text channel name the way Discord shows it: trimmed, lower case,
 * spaces as single dashes. Refuses an empty or too long name and punctuation Discord would strip.
 */
export function parseChannelName(input: string): ChannelNameResult {
  const name = input.trim().toLowerCase().replace(/\s+/g, '-');
  if (name.length === 0) return { ok: false, error: 'Give the channel a name.' };
  if (name.length > channelNameMax) {
    return { ok: false, error: `A channel name can be at most ${channelNameMax} characters.` };
  }
  if (!allowed.test(name)) {
    return {
      ok: false,
      error: 'Use letters, numbers, dashes, underscores or emoji in the name, nothing else.',
    };
  }
  return { ok: true, name };
}

/** Names from the list containing what staff typed so far, for autocomplete (at most 25). */
export function honeypotNameSuggestions(typed: string): string[] {
  const needle = typed.trim().toLowerCase().replace(/\s+/g, '-');
  return honeypotNames.filter((name) => name.includes(needle)).slice(0, 25);
}

/** A random name from the list that differs from `current`; `random` returns [0, 1). */
export function pickHoneypotName(current: string | undefined, random: () => number): string {
  const choices = honeypotNames.filter((name) => name !== current);
  const index = Math.min(choices.length - 1, Math.floor(random() * choices.length));
  return choices[Math.max(0, index)] as string;
}

/** How long a rotation waits between renames. */
export const rotationEveryMs: Record<Exclude<HoneypotRotation, 'off'>, number> = {
  daily: 86_400_000,
  weekly: 604_800_000,
};

/**
 * Whether a rotating honeypot is due a new name at `now`. `slackMs` absorbs the hourly job's
 * drift, so a daily rename keeps its hour instead of slipping an hour later each day.
 */
export function rotationDue(
  rotation: HoneypotRotation,
  renamedAt: number | undefined,
  now: number,
  slackMs: number,
): boolean {
  if (rotation === 'off') return false;
  if (renamedAt === undefined || renamedAt > now) return true;
  return now - renamedAt >= rotationEveryMs[rotation] - slackMs;
}
