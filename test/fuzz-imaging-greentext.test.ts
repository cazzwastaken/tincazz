import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { limits } from '../src/features/imaging/config.js';
import { greentextText } from '../src/features/imaging/greentext-input.js';

describe('greentext input', () => {
  it('normalises quote markers and newlines without exposing Discord spoilers', () => {
    expect(greentextText('>>> be me\r\n> > bold **text**\r\n\r\n||secret\nname||')).toBe(
      '>be me\n>bold text\n\n>██████\n>████',
    );
    expect(greentextText('> \n\u200b>>')).toBe('');
  });

  it('does not expose hidden names or spoiler text when omitting a source link', () => {
    const link = 'https://media.tenor.com/post.gif';
    const raw = `see <#300000000000000000> <${link}> ||<https://MEDIA.TENOR.COM/post.gif>|| ||secret||`;
    expect(greentextText(raw, link)).toMatch(/^>see #unknown-channel\s+█+ █{6}$/u);
  });

  it('bounds arbitrary text while marking every non-empty line once', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 2000 }), (raw) => {
        const text = greentextText(raw);
        const lines = text.split('\n');
        expect(lines.length).toBeLessThanOrEqual(limits.messageLines);
        expect([...text].length).toBeLessThanOrEqual(limits.messageChars + limits.messageLines + 1);
        for (const line of lines) {
          if (line) expect(line).toMatch(/^>[^>\s]/u);
        }
      }),
    );
  });

  it('caps long posts and marks the cut rather than drawing past the crop', () => {
    const lines = Array.from({ length: limits.messageLines + 3 }, (_, index) => `line ${index}`);
    const result = greentextText(lines.join('\n'));
    expect(result.split('\n')).toHaveLength(limits.messageLines);
    expect(result.endsWith('…')).toBe(true);
    expect(result).not.toContain(lines.at(-1));
  });
});
