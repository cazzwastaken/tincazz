import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type EconomyEvent,
  economyLogCard,
  type GiveawayModEvent,
  modLogCard,
} from '../src/features/logs/index.js';
import { cardText } from './support/card.js';

const now = 1_700_000_000_000;
const ids = (prefix: string) =>
  Array.from({ length: 25 }, (_, i) => `${prefix}${String(i).padStart(2, '0')}`.padEnd(19, '7'));
const winners = ids('1');
const replaced = ids('2');
/** 100 characters of everything a prize could try: markdown, mentions, a masked link, an invite. */
const hostilePrize =
  '**@everyone** <@123> <@&456> <#789> [free](https://evil.example) discord.gg/x __~~`||'.padEnd(
    100,
    '_',
  );

const facts = { giveawayId: 3, prize: 'Nitro 1 month', channelId: '40' };

function events(prize: string): GiveawayModEvent[] {
  const base = { ...facts, prize };
  return [
    {
      ...base,
      type: 'giveaway_created',
      actorId: '9',
      kind: 'classic',
      winnerCount: 25,
      endsAt: now + 3_600_000,
      startsAt: now + 60_000,
      coinPrize: 1_000_000,
      repeatEveryMs: 7 * 86_400_000,
      sponsorId: '8',
    },
    { ...base, type: 'giveaway_ended', actorId: '9', winnerCount: 25, coinPrize: null },
    {
      ...base,
      type: 'giveaway_ended',
      actorId: null,
      winnerCount: 25,
      winners,
      entryCount: 50_000,
      coinPrize: 200_000,
      poolHash: 'abcdef012345',
    },
    {
      ...base,
      type: 'giveaway_rerolled',
      actorId: '9',
      replaced,
      winners,
      round: 4,
      poolHash: 'abcdef012345',
    },
    { ...base, type: 'giveaway_rerolled', actorId: null, replaced, winners: [], round: 2 },
    {
      ...base,
      type: 'giveaway_entrant_removed',
      actorId: '9',
      userId: winners[0] as string,
      wasEntered: true,
    },
    { ...base, type: 'giveaway_entrant_removed', actorId: '9', userId: '5', wasEntered: false },
    { ...base, type: 'giveaway_cancelled', actorId: '9' },
    { ...base, type: 'giveaway_cancelled', actorId: null, reason: 'x'.repeat(500) },
    {
      ...base,
      type: 'giveaway_edited',
      actorId: '9',
      fields: ['prize', 'description', 'winnerCount', 'endsAt', 'repeat'],
      previousPrize: prize,
      winnerCount: 25,
      endsAt: now + 60_000,
      repeatEveryMs: null,
    },
  ];
}

const payout = (prize: string): EconomyEvent => ({
  type: 'giveaway_payout',
  giveawayId: 3,
  prize,
  coinsEach: 200_000,
  winners,
  total: 5_000_000,
});

function cards(prize: string) {
  return [
    ...events(prize).map((event) => modLogCard(event, now).toJSON()),
    economyLogCard(payout(prize), now).toJSON(),
  ];
}

function countComponents(component: { components?: unknown[] }): number {
  return (component.components ?? []).reduce<number>(
    (sum, child) => sum + countComponents(child as { components?: unknown[] }),
    1,
  );
}

/** The lines showing the prize: they must hold no live markup at all. */
const prizeLines = (text: string) =>
  text.split('\n').filter((line) => line.startsWith('**Prize:**'));
// A character with an even run of backslashes before it is live: a `<` starts a mention, channel or
// other token, a `[` before `](` a masked link.
const liveToken = /(?<!\\)(?:\\\\)*(?:<|\[[^\]]*\]\()/u;
/** Emphasis, code, strikethrough and spoiler marks, for a prize without links. */
const liveFormatting = /(?<!\\)(?:\\\\)*(?:[*_`]|~~|\|\|)/u;

describe('giveaway log cards', () => {
  it('renders every giveaway event with its people, numbers and prize', () => {
    const [created, early, drawn, rerolled, redrawn, removed, barred, cancelled, stopped, edited] =
      events(facts.prize).map((event) => cardText({ components: [modLogCard(event, now)] }));
    expect(created).toContain('### Giveaway scheduled');
    expect(created).toContain('<@9> scheduled giveaway #3 in <#40>');
    expect(created).toContain('**Prize:** Nitro 1 month');
    expect(created).toContain('**Coins:** 1,000,000 each, up to 25,000,000 in total');
    expect(created).toContain('**Repeats:** every 1 week');
    expect(created).toContain('**Sponsor:** <@8>');
    expect(early).toContain('<@9> ended giveaway #3 in <#40> early');
    expect(drawn).toContain('### Giveaway drawn');
    expect(drawn).toContain('was drawn from 50,000 entrants');
    expect(drawn).toContain(
      '**Winners (25 of 25):** <@1007777777777777777> · `1007777777777777777`',
    );
    expect(drawn).toContain('Each winner was paid 200,000 coins (5,000,000 in total).');
    expect(drawn).toContain('`abcdef012345`');
    expect(rerolled).toContain('<@9> rerolled giveaway #3 in <#40> (round 4)');
    expect(rerolled).toContain(`**Replaced:** <@${replaced[0]}>`);
    expect(redrawn).toContain('### Giveaway winners redrawn');
    expect(redrawn).toContain('none: nobody eligible was left');
    expect(redrawn).toContain('25 places left empty');
    expect(removed).toContain('### Giveaway entrant removed');
    expect(removed).toContain(
      `<@9> removed <@${winners[0]}> · \`${winners[0]}\` from giveaway #3 in <#40>`,
    );
    expect(removed).toContain('**Prize:** Nitro 1 month');
    expect(barred).toContain('### Entrant barred from giveaway');
    expect(barred).toContain('<@9> barred <@5> · `5` from entering giveaway #3 in <#40>');
    expect(cancelled).toContain('<@9> cancelled giveaway #3 in <#40>');
    expect(stopped).toContain('Tincazz cancelled giveaway #3');
    expect(stopped).toContain(`${'x'.repeat(99)}…`);
    expect(edited).toContain(
      'edited giveaway #3 in <#40>: prize, description, winners, end time, repeat',
    );
    expect(edited).toContain('**Repeats:** off');
    const paid = cardText({ components: [economyLogCard(payout(facts.prize), now)] });
    expect(paid).toContain(
      'Giveaway #3 paid 200,000 coins to each of 25 winners: 5,000,000 in total',
    );
  });

  it('lists only a drop as a drop and a post-now giveaway as created', () => {
    const [created] = events(facts.prize);
    const text = cardText({
      components: [
        modLogCard(
          { ...created, kind: 'drop', startsAt: null, coinPrize: null } as GiveawayModEvent,
          now,
        ),
      ],
    });
    expect(text).toContain('### Drop created');
    expect(text).toContain('started drop #3');
    expect(text).not.toContain('**Coins:**');
  });

  it('keeps the maximal cards (25 winners, a hostile 100-character prize) within limits', () => {
    expect(hostilePrize).toHaveLength(100);
    for (const json of cards(hostilePrize)) {
      const text = cardText({ components: [json] });
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text).not.toContain('…\n-#');
      expect(countComponents(json)).toBeLessThanOrEqual(40);
      for (const line of prizeLines(text)) {
        const shown = line.slice('**Prize:**'.length);
        expect(shown).not.toMatch(liveToken);
        // The prize's only link has no formatting characters, so every one of them is escaped.
        expect(shown).not.toMatch(liveFormatting);
      }
    }
  });

  it('never shows a prize as markup, a mention or a masked link', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ unit: 'grapheme', maxLength: 100 }),
          fc.stringMatching(/^[<@&#>[\]()*_~`|\\\n a-z0-9:/.]{0,100}$/u),
        ),
        (prize) => {
          for (const json of cards(prize)) {
            const text = cardText({ components: [json] });
            expect(text.length).toBeLessThanOrEqual(4000);
            const lines = prizeLines(text);
            expect(lines.length).toBeGreaterThan(0);
            for (const line of lines) {
              expect(line.slice('**Prize:**'.length)).not.toMatch(liveToken);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
