import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  MessageFlags,
} from 'discord.js';
import { describe, expect, it } from 'vitest';
import { balanceCard } from '../src/features/economy/cards.js';
import {
  accents,
  card,
  cardReply,
  coins,
  discordTime,
  errorReply,
  longCard,
  withoutActionRows,
} from '../src/features/ui/index.js';

const texts = (container: ReturnType<typeof card>) =>
  container.toJSON().components.map((component) => (component as { content: string }).content);

describe('card', () => {
  it('has the accent and one text display per text', () => {
    const container = card(accents.win, 'a', 'b');
    expect(container.toJSON().accent_color).toBe(accents.win);
    expect(texts(container)).toEqual(['a', 'b']);
  });
});

describe('longCard', () => {
  it('is one display clipped to 4,000 characters with an ellipsis', () => {
    const displays = texts(longCard(accents.error, 'x'.repeat(5000)));
    expect(displays).toEqual([`${'x'.repeat(3999)}…`]);
  });

  it('keeps short text whole, up to exactly 4,000 characters', () => {
    expect(texts(longCard(accents.error, 'short'))).toEqual(['short']);
    const exact = 'y'.repeat(4000);
    expect(texts(longCard(accents.error, exact))).toEqual([exact]);
  });

  it('drops a high surrogate the clip would strand before the ellipsis', () => {
    // The clip keeps 3,999 characters, so an emoji starting at index 3,998 would be cut in half.
    // Without the guard the display would be `x…` with a lone `\uD83D` before the ellipsis.
    const [display] = texts(longCard(accents.error, `${'x'.repeat(3998)}😀${'x'.repeat(10)}`));
    expect(display).toBe(`${'x'.repeat(3998)}…`);
    expect(display).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });

  it.each([3996, 3997, 3998, 3999, 4000])(
    'never leaves a lone high surrogate when an emoji starts at index %i',
    (index) => {
      const text = `${'x'.repeat(index)}😀${'x'.repeat(10)}`;
      const [display] = texts(longCard(accents.error, text));
      expect(display).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
      expect(display).not.toMatch(/[\uD800-\uDBFF]$/u);
      expect(display?.length).toBeLessThanOrEqual(4000);
      expect(display).toMatch(/…$/u);
    },
  );
});

describe('cardReply', () => {
  it('sets the components v2 flag', () => {
    const reply = cardReply(card(accents.win, 'a'));
    expect(reply.flags).toBe(MessageFlags.IsComponentsV2);
    expect(reply.components).toHaveLength(1);
  });

  it('adds ephemeral on request', () => {
    expect(cardReply(card(accents.win, 'a'), { ephemeral: true }).flags).toBe(
      MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    );
  });

  it('errorReply is an ephemeral error card', () => {
    const reply = errorReply('nope');
    expect(reply.flags).toBe(MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
    expect(texts(reply.components[0] as ReturnType<typeof card>)).toEqual(['nope']);
    expect((reply.components[0] as ReturnType<typeof card>).toJSON().accent_color).toBe(
      accents.error,
    );
  });
});

describe('withoutActionRows', () => {
  it('keeps the text displays and the accent, and drops the action rows', () => {
    const container = card(accents.gold, 'a', 'b').addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setLabel('Go').setCustomId('go').setStyle(ButtonStyle.Secondary),
      ),
    );
    const stripped = withoutActionRows(container.toJSON());

    expect(stripped.toJSON().accent_color).toBe(accents.gold);
    expect(stripped.toJSON().components.map((component) => component.type)).toEqual([
      ComponentType.TextDisplay,
      ComponentType.TextDisplay,
    ]);
    expect(texts(stripped)).toEqual(['a', 'b']);
  });
});

describe('formatting', () => {
  it('groups coins', () => {
    expect(coins(1234567)).toBe('1,234,567');
  });

  it('formats a relative discord time', () => {
    expect(discordTime(1_700_000_000_999)).toBe('<t:1700000000:R>');
  });
});

describe('balanceCard', () => {
  it('shows balance and rank', () => {
    const container = balanceCard('1', { balance: 1050, rank: 2 });
    expect(container.toJSON().accent_color).toBe(accents.brand);
    expect(texts(container)).toEqual([
      '## Balance',
      '<@1> has **1,050** coins',
      '-# Rank #2 by coins',
    ]);
  });

  it('shows an empty wallet as not ranked', () => {
    expect(texts(balanceCard('1', { balance: 0, rank: undefined }))).toEqual([
      '## Balance',
      '<@1> has **0** coins',
      '-# Not ranked by coins',
    ]);
  });

  it('says so when there is no wallet', () => {
    expect(texts(balanceCard('1', undefined))).toEqual(['## Balance', "<@1> hasn't played yet."]);
  });
});
