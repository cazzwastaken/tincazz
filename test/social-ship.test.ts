import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  blendNames,
  cleanDisplayName,
  displayNameOf,
  drawShipCard,
  markdownName,
  nameGraphemes,
  renderShipCard,
  selfShipPercent,
  ship,
  shipBand,
  shipCard,
  shipPercent,
  shipText,
  shipVerdict,
  shipVerdicts,
} from '../src/features/social/index.js';
import { makePng } from './support/images.js';
import { liveMarkup } from './support/markdown.js';

describe('shipPercent', () => {
  it('keeps the results players already got (golden values)', () => {
    expect(shipPercent('123456789012345678', '876543210987654321')).toBe(63);
    expect(shipPercent('111111111111111111', '222222222222222222')).toBe(81);
    expect(shipPercent('300000000000000000', '300000000000000001')).toBe(83);
    expect(shipPercent('100000000000000252', '999999999999999999')).toBe(100);
    expect(shipPercent('100000000000000112', '999999999999999999')).toBe(0);
    expect(shipVerdict('111111111111111111', '222222222222222222')).toBe('Practically married.');
  });

  it('is the same in either order', () => {
    expect(shipPercent('1', '2')).toBe(shipPercent('2', '1'));
    expect(shipVerdict('5', '9')).toBe(shipVerdict('9', '5'));
  });

  it('gives a user with themselves the fixed self result', () => {
    expect(shipPercent('42', '42')).toBe(selfShipPercent);
    expect(shipVerdicts.self).toContain(shipVerdict('42', '42'));
  });

  it('spreads results over 0-100, with 0 and 100 rare but reachable', () => {
    const counts = new Map<number, number>();
    const n = 50_000;
    for (let i = 0; i < n; i++) {
      const p = shipPercent(String(10n ** 17n + BigInt(i)), '999999999999999999');
      counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    expect(counts.size).toBe(101);
    const share = (p: number) => (counts.get(p) ?? 0) / n;
    expect(share(100)).toBeGreaterThan(0.002);
    expect(share(100)).toBeLessThan(0.006);
    expect(share(0)).toBeGreaterThan(0.002);
    expect(share(0)).toBeLessThan(0.006);
    // Everything else is about 1% each.
    for (const p of [1, 25, 50, 75, 99]) {
      expect(share(p)).toBeGreaterThan(0.007);
      expect(share(p)).toBeLessThan(0.013);
    }
  });
});

describe('shipBand', () => {
  it('maps the edges to their bands', () => {
    expect(shipBand(0)).toBe('zero');
    expect(shipBand(1)).toBe('low');
    expect(shipBand(19)).toBe('low');
    expect(shipBand(20)).toBe('meh');
    expect(shipBand(40)).toBe('maybe');
    expect(shipBand(60)).toBe('sparks');
    expect(shipBand(80)).toBe('soulmates');
    expect(shipBand(99)).toBe('soulmates');
    expect(shipBand(100)).toBe('perfect');
    expect(shipBand(100, true)).toBe('self');
  });
});

describe('blendNames', () => {
  it('joins the first half of one name and the second half of the other', () => {
    expect(blendNames('Alice', 'Bob')).toBe('Aliob');
    expect(blendNames('Al', 'Bo')).toBe('Ao');
    expect(blendNames('x', 'y')).toBe('xy');
  });

  it('says a shared letter at the seam once', () => {
    expect(blendNames('Mara', 'Banana')).toBe('Mana');
  });

  it('never splits an emoji, a flag or an accented letter', () => {
    expect(blendNames('🇬🇧👨‍👩‍👧', 'Zoë')).toBe('🇬🇧oë');
    expect(blendNames('é́a', 'b')).toBe('é́b');
  });

  it('keeps a Thai or Lao vowel written before its consonant with that consonant', () => {
    // เบสซัง is เ บ ส ซั ง: เ (e) is read after บ, so a cut between them strands it
    expect(blendNames('Cirq', 'เบสซัง')).toBe('Ciสซัง');
    expect(blendNames('aเบ', 'Bob')).toBe('aเบob');
    expect(blendNames('Bob', 'aเบc')).toBe('Boเบc');
    expect(blendNames('ແກ້ວ', 'ໄປ')).toBe('ແກ້ໄປ');
  });

  it('never leaves a half consonant or a vowel sign on its own at the seam', () => {
    // ಕನ್ನಡ is ಕ ನ್ ನ ಡ: ನ್ joins the next ನ, so the cut moves past it
    expect(blendNames('ಕನ್ನಡ', 'Bob')).toBe('ಕನ್ನob');
    expect(blendNames('Bob', 'aನ್ನಡ')).toBe('Boನ್ನಡ');
    // Myanmar မာ is မ and the vowel sign ာ as two graphemes: the tail keeps them together
    expect(blendNames('Bob', 'aမာ')).toBe('Boမာ');
    // Sinhala ශ්‍රී: a ZWJ ends the first grapheme
    expect(blendNames('ශ්\u200dරී', 'Bob')).toBe('ශ්\u200dරීob');
  });

  it('drops invisible characters and keeps the result short', () => {
    expect(blendNames('A\u202eB\nC', 'D')).toBe('A BD');
    const long = 'x'.repeat(100);
    expect([...blendNames(long, long)].length).toBeLessThanOrEqual(nameGraphemes);
  });
});

describe('names', () => {
  it('cleans display names to one visible line, never empty', () => {
    expect(cleanDisplayName('  a\tb\u200b  ')).toBe('a b');
    expect(cleanDisplayName('\u200b\u202e')).toBe('someone');
    expect(cleanDisplayName('👨‍👩‍👧')).toBe('👨‍👩‍👧');
    // Fillers that draw as nothing, a lone joiner.
    expect(cleanDisplayName('\u3164\u3164')).toBe('someone');
    expect(cleanDisplayName('\u2800 \u200d')).toBe('someone');
    expect(cleanDisplayName('a\u3164b')).toBe('a b');
  });

  it('makes names safe for message text', () => {
    expect(markdownName('**bold**')).toBe('\\*\\*bold\\*\\*');
    expect(liveMarkup(markdownName('<@123456789012345678>'))).not.toContain('<@');
    expect(liveMarkup(markdownName('<#1> <:x:1> <t:1>'))).not.toMatch(/<[#:t]/);
    expect(markdownName('I <3 you')).toBe('I \\<3 you');
    // Links never come out clickable, masked or bare, and invites never embed.
    expect(markdownName('[free nitro](https://x.co)')).toBe(
      '\\[free nitro\\]\u200b(https:\u200b//x.co)',
    );
    // Breaking a link must not leave its underscores live.
    expect(markdownName('https://_x_')).toBe('https:\u200b//\\_x\\_');
    expect(markdownName('https://__x__')).toBe('https:\u200b//\\_\\_x\\_\\_');
    expect(markdownName('a~b|c`d\\e')).toBe('a\\~b\\|c\\`d\\\\e');
    expect(markdownName('discord.gg/abc')).toBe('discord.gg\u200b/abc');
    expect(markdownName('<id:customize>')).toBe('\\<id:customize>');
  });

  it('prefers the nickname, then the global name, then the username', () => {
    const user = { username: 'user', globalName: 'Global' };
    expect(displayNameOf(user, { displayName: 'Nick' })).toBe('Nick');
    // A raw API member (the bot is not in the server) has `nick` and no `displayName`.
    expect(displayNameOf(user, { nick: 'Raw nick' })).toBe('Raw nick');
    expect(displayNameOf(user, { nick: null })).toBe('Global');
    expect(displayNameOf(user, null)).toBe('Global');
    expect(displayNameOf({ username: 'user', globalName: null })).toBe('user');
  });
});

describe('ship and its text', () => {
  const alice = { id: '111111111111111111', name: 'Alice', avatarUrl: 'a' };
  const bob = { id: '222222222222222222', name: 'Bob', avatarUrl: 'b' };

  it('blends in the order given but scores either order the same', () => {
    expect(ship(alice, bob).name).toBe('Aliob');
    expect(ship(bob, alice).name).toBe('Boice');
    expect(ship(bob, alice).percent).toBe(ship(alice, bob).percent);
  });

  it('names people in bold, never as mentions', () => {
    expect(shipText(alice, bob)).toBe(
      '💞 **Alice** + **Bob** = **Aliob**\n**81%**: Practically married.',
    );
    const sneaky = { ...bob, name: '<@333333333333333333>' };
    expect(liveMarkup(shipText(alice, sneaky))).not.toMatch(/<@\d/);
  });

  it('ships someone with themselves', () => {
    const text = shipText(alice, alice);
    expect(text).toContain(`**${selfShipPercent}%**`);
    expect(ship(alice, alice)).toMatchObject({ self: true, name: 'Alice', band: 'self' });
  });
});

describe('ship card', () => {
  const info = ship({ id: '1', name: 'Alice' }, { id: '2', name: 'Bob' });

  it('draws one still frame of the card size', async () => {
    const avatar = await makePng({ width: 64, height: 64 });
    const frames = await drawShipCard([avatar, null], info);
    expect([frames.width, frames.pageHeight, frames.pages]).toEqual([
      shipCard.width,
      shipCard.height,
      1,
    ]);
  });

  it('encodes a GIF for every band, broken and perfect hearts included', async () => {
    for (const percent of [0, 10, 50, 100]) {
      const result = await renderShipCard([null, null], { ...info, percent });
      const meta = await sharp(result.gif).metadata();
      expect([meta.format, meta.width, meta.pages ?? 1]).toEqual(['gif', shipCard.width, 1]);
    }
  });
});
