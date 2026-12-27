import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type HelpPage,
  helpPages,
  isHelpPage,
  parseTopic,
  topicAliases,
} from '../src/features/help/index.js';
import { effectNames } from '../src/features/imaging/index.js';
import { actionNames } from '../src/features/social/index.js';

const known: [string, HelpPage][] = [
  // Every effect and every action is a help alias, derived from their lists.
  ...effectNames.map((name): [string, HelpPage] => [name, 'effects']),
  ...actionNames.map((name): [string, HelpPage] => [name, 'social']),
  ['effects', 'effects'],
  ['effect', 'effects'],
  ['pipe', 'effects'],
  ['chain', 'effects'],
  ['home', 'home'],
  ['games', 'games'],
  ['game', 'games'],
  ['images', 'images'],
  ['image', 'images'],
  ['bubble', 'images'],
  ['caption', 'images'],
  ['quote', 'images'],
  ['templates', 'templates'],
  ['template', 'templates'],
  ['triggered', 'templates'],
  ['trigger', 'templates'],
  ['wanted', 'templates'],
  ['jail', 'templates'],
  ['rip', 'templates'],
  ['watermark', 'templates'],
  ['watermarks', 'templates'],
  ['ifunny', 'templates'],
  ['hypercam', 'templates'],
  ['bandicam', 'templates'],
  ['shutterstock', 'templates'],
  ['imgflip', 'templates'],
  ['frame', 'templates'],
  ['frames', 'templates'],
  ['painting', 'templates'],
  ['polaroid', 'templates'],
  ['tv', 'templates'],
  ['coins', 'coins'],
  ['coin', 'coins'],
  ['economy', 'coins'],
  ['daily', 'coins'],
  ['collect', 'coins'],
  ['bailout', 'coins'],
  ['balance', 'coins'],
  ['bal', 'coins'],
  ['eco', 'coins'],
  ['stats', 'coins'],
  ['rank', 'coins'],
  ['profile', 'coins'],
  ['leaderboard', 'coins'],
  ['lb', 'coins'],
  ['top', 'coins'],
  ['shop', 'coins'],
  ['store', 'coins'],
  ['streakfreeze', 'coins'],
  ['cosmetics', 'coins'],
  ['gamba', 'gamba'],
  ['pot', 'gamba'],
  ['jackpot', 'gamba'],
  ['coinflip', 'flipdice'],
  ['cf', 'flipdice'],
  ['flip', 'flipdice'],
  ['dice', 'flipdice'],
  ['roll', 'flipdice'],
  ['flipdice', 'flipdice'],
  ['halloffame', 'halloffame'],
  ['hall-of-fame', 'halloffame'],
  ['hof', 'halloffame'],
  ['hall', 'halloffame'],
  ['fame', 'halloffame'],
  ['starboard', 'halloffame'],
  ['star', 'halloffame'],
  ['reminders', 'reminders'],
  ['remind', 'reminders'],
  ['reminder', 'reminders'],
  ['social', 'social'],
  ['ship', 'social'],
  ['love', 'social'],
  ['act', 'social'],
  ['aichat', 'aichat'],
  ['ai', 'aichat'],
  ['ask', 'aichat'],
  ['chat', 'aichat'],
  ['moderation', 'moderation'],
  ['mod', 'moderation'],
  ['warn', 'moderation'],
  ['ban', 'moderation'],
  ['purge', 'moderation'],
  ['cases', 'moderation'],
  ['logs', 'moderation'],
  ['gate', 'protection'],
  ['verify', 'protection'],
  ['verification', 'protection'],
  ['tickets', 'tickets'],
  ['ticket', 'tickets'],
  ['support', 'tickets'],
  ['transcript', 'tickets'],
  ['transcripts', 'tickets'],
  ['setup', 'setup'],
  ['settings', 'setup'],
  ['config', 'setup'],
  ['welcome', 'setup'],
  ['invite', 'setup'],
  ['permissions', 'setup'],
  ['perms', 'setup'],
  ['prefix', 'setup'],
  ['roleshop', 'setup'],
  ['rolepanels', 'setup'],
  ['rolepanel', 'setup'],
  ['selfroles', 'setup'],
  ['selfrole', 'setup'],
  ['reactionroles', 'setup'],
  ['explain', 'aichat'],
  ['greentext', 'images'],
  ['gt', 'images'],
  ['gif', 'images'],
  ['avatar', 'images'],
  ['av', 'images'],
  ['motivate', 'images'],
  ['meme', 'images'],
  ['petpet', 'images'],
  ['pet', 'images'],
  ['pat', 'images'],
  ['hand', 'images'],
  ['action', 'social'],
  ['actions', 'social'],
  ['giveaway', 'giveaways'],
  ['giveaways', 'giveaways'],
  ['appeal', 'moderation'],
  ['appeals', 'moderation'],
  ['antinuke', 'protection'],
  ['nuke', 'protection'],
  ['raid', 'protection'],
  ['protection', 'protection'],
  ['honeypot', 'protection'],
];

const whitespace = fc.stringMatching(/^[ \t\n]{0,4}$/);
const prefix = fc.constantFrom('', '/', '?', '!', '.', '?/');
const mixedCase = (word: string) =>
  fc
    .array(fc.boolean(), { minLength: word.length, maxLength: word.length })
    .map((flags) => [...word].map((c, i) => (flags[i] ? c.toUpperCase() : c)).join(''));

describe('parseTopic properties', () => {
  it('lists every alias topics.ts has, and no other', () => {
    // A new alias must be added here with its page, so the properties below cover it.
    expect(new Set(known.map(([alias]) => alias))).toEqual(new Set(topicAliases));
  });

  it('never throws and always returns a valid help page', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.constant(undefined)),
        (input) => {
          const page = parseTopic(input);
          expect(isHelpPage(page)).toBe(true);
          expect(helpPages).toContain(page);
        },
      ),
    );
  });

  it('maps every known alias, in any case, with a prefix and surrounding whitespace', async () => {
    await fc.assert(
      fc.property(
        fc
          .constantFrom(...known)
          .chain(([alias, page]) =>
            fc.tuple(whitespace, prefix, mixedCase(alias), whitespace, fc.constant(page)),
          ),
        ([before, lead, word, after, page]) => {
          expect(parseTopic(`${before}${lead}${word}${after}`)).toBe(page);
        },
      ),
    );
  });

  it('sends unknown words home', async () => {
    const aliases = new Set(known.map(([alias]) => alias));
    await fc.assert(
      fc.property(
        fc.string().filter(
          (s) =>
            !aliases.has(
              s
                .trim()
                .toLowerCase()
                .replace(/^[/?!.]+/, ''),
            ),
        ),
        (input) => {
          expect(parseTopic(input)).toBe('home');
        },
      ),
    );
  });
});
