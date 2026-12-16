import { describe, expect, it } from 'vitest';
import {
  bubbleUsage,
  captionUsage,
  commandRemainder,
  limits,
  parseBubbleArgs,
  parseImageTextArgs,
  parseQuoteArgs,
  quoteUsage,
} from '../src/features/imaging/index.js';

describe('parseBubbleArgs', () => {
  it('defaults when empty', () => {
    expect(parseBubbleArgs('')).toEqual({ style: 'transparent', tail: 'left' });
  });

  it('parses style and tail in any case and order', () => {
    expect(parseBubbleArgs('WHITE right')).toEqual({ style: 'white', tail: 'right' });
    expect(parseBubbleArgs('Right transparent')).toEqual({ style: 'transparent', tail: 'right' });
  });

  it('parses user mentions and snowflakes', () => {
    expect(parseBubbleArgs('right <@!123456789012345678>')).toEqual({
      style: 'transparent',
      tail: 'right',
      userId: '123456789012345678',
    });
    expect(parseBubbleArgs('<@123456789012345678>')).toMatchObject({
      userId: '123456789012345678',
    });
    expect(parseBubbleArgs('123456789012345678')).toMatchObject({ userId: '123456789012345678' });
  });

  it('parses urls with or without angle brackets', () => {
    expect(parseBubbleArgs('https://media.tenor.com/a.gif white')).toEqual({
      style: 'white',
      tail: 'left',
      url: 'https://media.tenor.com/a.gif',
    });
    expect(parseBubbleArgs('<https://media.tenor.com/a.gif>')).toMatchObject({
      url: 'https://media.tenor.com/a.gif',
    });
  });

  it('rejects repeats and unknown tokens', () => {
    expect(parseBubbleArgs('white white')).toEqual({ error: 'usage' });
    expect(parseBubbleArgs('white transparent')).toEqual({ error: 'usage' });
    expect(parseBubbleArgs('banana')).toEqual({ error: 'usage' });
    expect(parseBubbleArgs('12345')).toEqual({ error: 'usage' });
    expect(parseBubbleArgs('https://a.com/x https://b.com/y')).toEqual({ error: 'usage' });
  });
});

describe('parseImageTextArgs', () => {
  it('takes a leading url as the source', () => {
    expect(parseImageTextArgs('https://media.tenor.com/a.gif when it works')).toEqual({
      url: 'https://media.tenor.com/a.gif',
      text: 'when it works',
    });
    expect(parseImageTextArgs('<https://media.tenor.com/a.gif> hi')).toEqual({
      url: 'https://media.tenor.com/a.gif',
      text: 'hi',
    });
  });

  it('never takes mentions as sources and keeps newlines', () => {
    expect(parseImageTextArgs('<@1> when\nthe build passes')).toEqual({
      text: '<@1> when\nthe build passes',
    });
  });

  it('does not take a later url', () => {
    expect(parseImageTextArgs('look https://media.tenor.com/a.gif').url).toBeUndefined();
  });
});

describe('parseQuoteArgs', () => {
  const link =
    'https://discord.com/channels/200000000000000000/300000000000000000/400000000000000000';

  it('takes nothing as quoting the replied-to message', () => {
    expect(parseQuoteArgs('')).toEqual({});
    expect(parseQuoteArgs('  \n ')).toEqual({});
  });

  it('takes one message link, channel-message pair or ID', () => {
    expect(parseQuoteArgs(link)).toEqual({ link });
    expect(parseQuoteArgs(`<${link}>`)).toEqual({ link: `<${link}>` });
    expect(parseQuoteArgs(' 400000000000000000 ')).toEqual({ link: '400000000000000000' });
    expect(parseQuoteArgs('300000000000000000-400000000000000000')).toEqual({
      link: '300000000000000000-400000000000000000',
    });
  });

  it('refuses free text, so nothing can be attributed to anyone', () => {
    for (const rest of [
      'hello',
      'i never said this',
      '<@123456789012345678> said this',
      '<@123456789012345678>',
      `${link} and text`,
      `text ${link}`,
      `${link} ${link}`,
      'https://media.tenor.com/a.gif',
      'sunset i never said this',
      `${link} sunset words`,
    ]) {
      expect(parseQuoteArgs(rest), rest).toEqual({ error: 'usage' });
    }
  });

  it('takes a theme, bare or as theme:, in any case', () => {
    expect(parseQuoteArgs('sunset')).toEqual({ theme: 'sunset' });
    expect(parseQuoteArgs('Theme:OCEAN')).toEqual({ theme: 'ocean' });
    expect(parseQuoteArgs('theme=neon')).toEqual({ theme: 'neon' });
    expect(parseQuoteArgs(`aurora ${link}`)).toEqual({ theme: 'aurora', link });
  });

  it('takes chain as the most messages, or chain:<2-5>', () => {
    expect(parseQuoteArgs('chain')).toEqual({ chain: limits.quoteChainMessages });
    expect(parseQuoteArgs('CHAIN:3')).toEqual({ chain: 3 });
    expect(parseQuoteArgs(`chain=2 mint ${link}`)).toEqual({ chain: 2, theme: 'mint', link });
  });

  it('refuses a repeated kind, an unknown theme or a chain out of range', () => {
    for (const rest of [
      'sunset ocean',
      'theme:sunset sunset',
      'theme:rainbow',
      'theme:',
      'chain chain:3',
      'chain:1',
      'chain:6',
      'chain:0',
      'chain:',
      'chain:-2',
      'chains',
    ]) {
      expect(parseQuoteArgs(rest), rest).toEqual({ error: 'usage' });
    }
  });
});

describe('commandRemainder', () => {
  it('keeps newlines after the invoked name', () => {
    expect(commandRemainder('?Caption  top\nbottom', '?', 'caption')).toBe('top\nbottom');
  });

  it('requires a word boundary and the prefix', () => {
    expect(commandRemainder('?captionx hi', '?', 'caption')).toBe('');
    expect(commandRemainder('caption hi', '?', 'caption')).toBe('');
    expect(commandRemainder('?caption', '?', 'caption')).toBe('');
  });

  it('works with alias and multi-character prefixes', () => {
    expect(commandRemainder('!!bub white', '!!', 'bub')).toBe('white');
  });
});

describe('usage', () => {
  it('mentions the prefix', () => {
    expect(bubbleUsage('?')).toBe(
      'Usage: `?bubble [white|transparent] [left|right] [link | @user]`, with an image attached or as a reply to an image or a message (a message with text becomes a screenshot). Or use `/bubble`, or right-click a message > Apps > Bubble message.',
    );
    expect(captionUsage('?')).toBe(
      'Usage: `?caption <text>`, with an image attached or as a reply to one. Or use `/caption`.',
    );
    expect(quoteUsage('!')).toBe(
      'Usage: reply to a message with `!quote`, or `!quote <message link or ID>`. Add a theme (`classic`, `light`, `paper`, `sunset`, `ocean`, `aurora`, `mint`, `neon`, `static`) and `chain` (or `chain:2` to `chain:5`) to quote the messages it replies to too. Or use `/quote`, or right-click a message > Apps > Quote message.',
    );
  });
});
