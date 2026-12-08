import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { giveawayCard, giveawayList, showsGiveaway } from '../src/features/giveaways/cards.js';
import { giveaway } from '../src/features/giveaways/config.js';
import type { Giveaway } from '../src/features/giveaways/store.js';
import { accents } from '../src/features/ui/index.js';

const now = Date.UTC(2026, 9, 15);

const row = (changes: Partial<Giveaway> = {}): Giveaway =>
  ({
    id: 1,
    guildId: '10',
    channelId: '20',
    messageId: '30',
    creationId: '100',
    hostId: '81',
    prize: 'Nitro',
    status: 'open',
    entryCount: 3,
    endsAt: now + 60_000,
    durationMs: 60_000,
    drawnAt: null,
    nextSyncAt: null,
    accessFailures: 0,
    winnerId: null,
    ...changes,
  }) as Giveaway;

/** The text of every text display a card shows. */
const texts = (card: ReturnType<typeof giveawayCard>) =>
  card
    .toJSON()
    .components.filter((component) => component.type === ComponentType.TextDisplay)
    .map((component) => component.content);

describe('giveaway card', () => {
  it('shows the prize, the host, the entries and the draw time', () => {
    const card = giveawayCard(row(), 3);
    expect(card.toJSON().accent_color).toBe(accents.brand);
    const shown = texts(card).join('\n');
    expect(shown).toContain('🎁 Tincazz giveaway');
    expect(shown).toContain('Nitro');
    expect(shown).toContain('<@81>');
    expect(shown).toContain('**Entries:** 3');
    expect(shown).toContain('**Earliest draw:**');
    expect(shown).toContain('Giveaway #1');
    expect(shown).toContain(`React with ${giveaway.emoji} to enter`);
  });

  it('names the winner when the draw is over', () => {
    const shown = texts(
      giveawayCard(row({ status: 'ended', winnerId: '82', drawnAt: now }), 5),
    ).join('\n');
    expect(shown).toContain('🏆 Giveaway ended');
    expect(shown).toContain('**Winner:** <@82>');
    expect(shown).toContain('Congratulations!');
  });

  it('says so when nobody entered', () => {
    const shown = texts(giveawayCard(row({ status: 'ended' }), 0)).join('\n');
    expect(shown).toContain('No one eligible entered before the draw.');
    expect(shown).toContain('**Winner:** No winner');
  });

  it('marks a cancelled giveaway', () => {
    const card = giveawayCard(row({ status: 'cancelled' }), 0);
    expect(card.toJSON().accent_color).toBe(accents.loss);
    expect(texts(card).join('\n')).toContain('Giveaway cancelled');
  });

  it('escapes markdown in the prize', () => {
    expect(texts(giveawayCard(row({ prize: '**free**' }), 0)).join('\n')).toContain(
      '\\*\\*free\\*\\*',
    );
  });
});

describe('giveaway list', () => {
  it('lists one page of giveaways', () => {
    const rows = Array.from({ length: 9 }, (_, index) =>
      row({ id: index + 1, prize: `Prize ${index + 1}`, entryCount: index }),
    );
    const shown = texts(giveawayList(rows, 1, now)).join('\n');
    expect(shown).toContain('🎁 Current giveaways');
    expect(shown).toContain('#1 · Prize 1');
    expect(shown).toContain('#8 · Prize 8');
    expect(shown).not.toContain('#9 · Prize 9');
    expect(shown).toContain('Page 1 of 2');
  });

  it('says so when there is nothing to show', () => {
    expect(texts(giveawayList([], 1, now)).join('\n')).toContain(
      'There are no active giveaways in the channels you can read.',
    );
  });

  it('says so when the page is past the last one', () => {
    const shown = texts(giveawayList([row()], 3, now)).join('\n');
    expect(shown).toContain('This server has 1 page of current giveaways you can see.');
  });

  it('shows a blocked giveaway and the count it is waiting on', () => {
    const shown = texts(giveawayList([row({ accessFailures: 1, entryCount: null })], 1, now)).join(
      '\n',
    );
    expect(shown).toContain('Bot access blocked');
    expect(shown).toContain('Updating entry count');
  });
});

describe('showsGiveaway', () => {
  it('recognises a card and a legacy embed', () => {
    const card = giveawayCard(row(), 1).toJSON();
    expect(showsGiveaway({ components: [card] }, 1)).toBe(true);
    expect(showsGiveaway({ embeds: [{ footer: { text: 'Giveaway #1' } }] }, 1)).toBe(true);
    expect(showsGiveaway({ components: [card] }, 2)).toBe(false);
    expect(showsGiveaway({}, 1)).toBe(false);
  });
});
