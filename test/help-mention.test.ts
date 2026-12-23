import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { helpClaimsMention, mentionHelpRest } from '../src/features/help/index.js';

const bot = '123456789012345678';

describe('mentionHelpRest', () => {
  it('reads what follows "help" right after a leading mention', () => {
    expect(mentionHelpRest(`<@${bot}> help`, bot)).toBe('');
    expect(mentionHelpRest(`  <@!${bot}>  HELP   coins `, bot)).toBe('coins');
    expect(mentionHelpRest(`<@${bot}> help me with this code`, bot)).toBe('me with this code');
  });

  it('is undefined for anything else', () => {
    expect(mentionHelpRest(`<@${bot}> helpful tips`, bot)).toBeUndefined();
    expect(mentionHelpRest(`<@${bot}> ping`, bot)).toBeUndefined();
    expect(mentionHelpRest(`hey <@${bot}> help`, bot)).toBeUndefined();
    expect(mentionHelpRest('?help me', bot)).toBeUndefined();
  });
});

describe('helpClaimsMention', () => {
  it('claims a bare help and a single help topic', () => {
    for (const rest of ['', '  ', 'coins', 'COINS', 'gamba', 'dice', '?games'])
      expect(helpClaimsMention(rest), rest).toBe(true);
  });

  it('leaves a sentence, or an unknown word, to the AI', () => {
    for (const rest of ['me with this code', 'coins please', 'nonsense', 'me'])
      expect(helpClaimsMention(rest), rest).toBe(false);
  });

  it('never claims text with more than one word', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        const first = a.replace(/\s+/g, '') || 'x';
        const second = b.replace(/\s+/g, '') || 'y';
        expect(helpClaimsMention(`${first} ${second}`)).toBe(false);
      }),
    );
  });
});
