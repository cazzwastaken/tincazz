import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  aiChat,
  leadingCommandWord,
  parseQuestion,
  startsWithMention,
  truncateChars,
} from '../src/features/ai-chat/index.js';

const bot = '123456789012345678';

describe('parseQuestion', () => {
  it('strips the mention and returns the question', () => {
    expect(parseQuestion(`<@${bot}> what's a pointer?`, bot)).toBe("what's a pointer?");
    expect(parseQuestion(`what's a pointer? <@!${bot}>`, bot)).toBe("what's a pointer?");
    expect(parseQuestion(`hey <@${bot}> what is rust <@${bot}>`, bot)).toBe('hey   what is rust');
  });

  it('ignores messages that do not mention the bot directly', () => {
    expect(parseQuestion('@everyone what is a pointer', bot)).toBeUndefined();
    expect(parseQuestion('@here hello', bot)).toBeUndefined();
    expect(parseQuestion(`<@&${bot}> hello`, bot)).toBeUndefined();
    expect(parseQuestion('<@999999999999999999> hello', bot)).toBeUndefined();
    expect(parseQuestion(`<#${bot}> hello`, bot)).toBeUndefined();
  });

  it('ignores an empty question', () => {
    expect(parseQuestion(`<@${bot}>`, bot)).toBeUndefined();
    expect(parseQuestion(`  <@${bot}>  \n `, bot)).toBeUndefined();
    expect(parseQuestion(`<@${bot}> <@!${bot}>`, bot)).toBeUndefined();
  });

  it('cuts a long question without splitting an emoji', () => {
    const question = parseQuestion(
      `<@${bot}> ${'😀'.repeat(aiChat.maxQuestionChars + 400)}`,
      bot,
    ) as string;
    expect(Array.from(question)).toHaveLength(aiChat.maxQuestionChars);
    expect(question).toBe('😀'.repeat(aiChat.maxQuestionChars));
  });

  it('cannot glue the text around a removed mention into a new one', () => {
    expect(parseQuestion(`<@<@${bot}>${bot}> hi`, bot)).toBe(`<@ ${bot}> hi`);
  });

  it('refuses a bot id that is not a snowflake', () => {
    expect(() => parseQuestion('hi', '.*')).toThrow();
  });
});

describe('leadingCommandWord', () => {
  it('reads the word right after a leading mention', () => {
    expect(leadingCommandWord(`<@${bot}> help`, bot)).toBe('help');
    expect(leadingCommandWord(`  <@!${bot}>   ping me`, bot)).toBe('ping');
  });

  it('is undefined without a leading mention or a word', () => {
    expect(leadingCommandWord(`hi <@${bot}> help`, bot)).toBeUndefined();
    expect(leadingCommandWord(`<@${bot}>`, bot)).toBeUndefined();
  });
});

describe('startsWithMention', () => {
  it('is true only for a leading direct mention', () => {
    expect(startsWithMention(`<@${bot}> hi`, bot)).toBe(true);
    expect(startsWithMention(`  <@!${bot}>`, bot)).toBe(true);
    expect(startsWithMention(`gg <@${bot}>`, bot)).toBe(false);
    expect(startsWithMention(`?bal <@${bot}>`, bot)).toBe(false);
    expect(startsWithMention(`<@&${bot}> hi`, bot)).toBe(false);
  });

  it('never matches without a mention', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 200 }), (content) => {
        if (startsWithMention(content, bot))
          expect(parseQuestion(`${content} x`, bot)).toBeDefined();
        if (!new RegExp(`<@!?${bot}>`).test(content))
          expect(startsWithMention(content, bot)).toBe(false);
      }),
    );
  });
});

describe('parseQuestion properties', () => {
  const text = fc.string({ unit: 'binary', maxLength: 1500 });
  const mention = fc.constantFrom(`<@${bot}>`, `<@!${bot}>`);

  it('never leaves a mention, never exceeds the limit, and is trimmed', async () => {
    await fc.assert(
      fc.property(text, mention, text, (before, at, after) => {
        const result = parseQuestion(`${before}${at}${after}`, bot);
        if (result === undefined) return;
        expect(result).not.toMatch(new RegExp(`<@!?${bot}>`));
        expect(Array.from(result).length).toBeLessThanOrEqual(aiChat.maxQuestionChars);
        expect(result).toBe(result.trim());
        expect(result).not.toBe('');
      }),
      { numRuns: 300 },
    );
  });

  it('is undefined exactly when there is no mention or nothing is left', async () => {
    await fc.assert(
      fc.property(text, (content) => {
        const hasMention = new RegExp(`<@!?${bot}>`).test(content);
        const leftover = content.replace(new RegExp(`<@!?${bot}>`, 'g'), ' ').trim();
        const result = parseQuestion(content, bot);
        if (!hasMention) expect(result).toBeUndefined();
        else if (leftover === '') expect(result).toBeUndefined();
        else if (!new RegExp(`<@!?${bot}>`).test(leftover)) expect(result).toBeDefined();
      }),
      { numRuns: 300 },
    );
  });

  it('keeps arbitrary mention soup free of the mention', async () => {
    const piece = fc.constantFrom('<@', '>', '!', bot, '<@!', ' ', 'a');
    await fc.assert(
      fc.property(fc.array(piece, { maxLength: 30 }), (pieces) => {
        const result = parseQuestion(`${pieces.join('')}<@${bot}>`, bot);
        expect(result ?? '').not.toMatch(new RegExp(`<@!?${bot}>`));
      }),
    );
  });

  it('truncateChars returns at most max code points and a prefix of the input', async () => {
    await fc.assert(
      fc.property(
        fc.string({ unit: 'binary', maxLength: 200 }),
        fc.integer({ min: 0, max: 50 }),
        (s, max) => {
          const cut = truncateChars(s, max);
          expect(Array.from(cut).length).toBeLessThanOrEqual(max);
          expect(s.startsWith(cut)).toBe(true);
        },
      ),
    );
  });
});
