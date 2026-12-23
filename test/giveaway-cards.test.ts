import {
  type APIButtonComponentWithCustomId,
  type APIButtonComponentWithURL,
  ButtonStyle,
  ComponentType,
  type ContainerBuilder,
  MessageFlags,
} from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  announcementMessage,
  detailsCard,
  entrantsCard,
  entryClosedCard,
  type GiveawayView,
  giveawayCard,
  giveawayInfoCard,
  giveawayList,
  giveawayMarker,
  hasGiveawayCard,
  oddsOneIn,
  showsGiveaway,
  unlinkDomains,
  winnerDm,
} from '../src/features/giveaways/cards.js';
import { giveaway } from '../src/features/giveaways/config.js';
import { decodeGiveawayId } from '../src/features/giveaways/custom-ids.js';
import type {
  Giveaway,
  GiveawayRoleRules,
  GiveawayWinner,
} from '../src/features/giveaways/store.js';
import { accents } from '../src/features/ui/index.js';
import { cardButtons, cardText } from './support/card.js';
import { liveMarkup } from './support/markdown.js';

const now = Date.UTC(2026, 9, 15);
const hour = 3_600_000;
const guildId = '123456789012345678';
const t = (ms: number, style: string) => `<t:${Math.floor(ms / 1000)}:${style}>`;

const row = (changes: Partial<Giveaway> = {}): Giveaway => ({
  id: 3,
  guildId,
  channelId: '223456789012345678',
  messageId: '323456789012345678',
  creationId: '323456789012345678',
  durationMs: 24 * hour,
  hostId: '81',
  prize: 'Nitro',
  description: null,
  kind: 'classic',
  winnerCount: 1,
  sponsorId: null,
  startsAt: null,
  endsAt: now + hour,
  status: 'open',
  pingRoleId: null,
  winnerRoleId: null,
  coinPrize: null,
  minAccountAgeMs: null,
  minMemberAgeMs: null,
  boostersOnly: false,
  loyalty: false,
  requireAllRoles: false,
  claimWithinMs: null,
  repeatEveryMs: null,
  repeatedAt: null,
  accessFailures: 0,
  entryCount: null,
  round: 0,
  announcedRound: 0,
  poolHash: null,
  drawnAt: null,
  cardSyncedAt: null,
  legacyReactions: false,
  nextSyncAt: null,
  ...changes,
});

const noRules: GiveawayRoleRules = {
  requiredRoleIds: [],
  blockedRoleIds: [],
  bypassRoleIds: [],
  bonus: [],
};

const winner = (userId: string, changes: Partial<GiveawayWinner> = {}): GiveawayWinner => ({
  guildId,
  giveawayId: 3,
  userId,
  round: 1,
  state: 'won',
  drawnAt: now,
  claimDeadline: null,
  claimedAt: null,
  replacedAt: null,
  dmAt: null,
  ...changes,
});

const view = (changes: Partial<GiveawayView> = {}): GiveawayView => ({
  row: row(),
  rules: noRules,
  entryCount: 12,
  winners: [],
  ...changes,
});

interface Node {
  type: number;
  content?: string;
  components?: Node[];
  accessory?: Node;
}

const json = (container: ContainerBuilder) => container.toJSON() as unknown as Node;
const shown = (container: ContainerBuilder) => cardText({ components: [container] });

/** Every component in a message, nested ones included: Discord allows 40. */
function componentCount(nodes: readonly Node[]): number {
  return nodes.reduce(
    (sum, node) => sum + 1 + componentCount(node.components ?? []) + (node.accessory ? 1 : 0),
    0,
  );
}

/** The characters of every text display in a message: Discord allows 4,000 in all. */
function textLength(nodes: readonly Node[]): number {
  return nodes.reduce(
    (sum, node) => sum + (node.content?.length ?? 0) + textLength(node.components ?? []),
    0,
  );
}

const buttonsOf = (nodes: readonly Node[]): (Node & Record<string, unknown>)[] =>
  nodes.flatMap((node) => [
    ...(node.type === ComponentType.Button ? [node as Node & Record<string, unknown>] : []),
    ...buttonsOf(node.components ?? []),
  ]);

const textDisplays = (container: ContainerBuilder) =>
  (json(container).components ?? []).filter((node) => node.type === ComponentType.TextDisplay);

const roleIds = (first: number) =>
  Array.from({ length: giveaway.maxRolesPerList }, (_, i) => `${first + i}00000000000000000`);

const fullRules: GiveawayRoleRules = {
  requiredRoleIds: roleIds(10),
  blockedRoleIds: roleIds(20),
  bypassRoleIds: roleIds(30),
  bonus: roleIds(40).map((roleId) => ({ roleId, bonus: giveaway.maxBonusPerRole })),
};

describe('the open card', () => {
  const rules: GiveawayRoleRules = {
    ...noRules,
    requiredRoleIds: ['900000000000000001'],
    bonus: [{ roleId: '900000000000000002', bonus: 2 }],
  };
  const open = view({
    rules,
    row: row({
      winnerCount: 3,
      sponsorId: '82',
      description: 'Two months of **Nitro**.',
      claimWithinMs: 24 * hour,
      repeatEveryMs: giveaway.repeatEveryMs.weekly,
      minAccountAgeMs: 7 * 24 * hour,
    }),
  });

  it('shows the prize, the end, the winners, the host, the sponsor, the entries and the rules', () => {
    const card = giveawayCard(open);
    expect(card.toJSON().accent_color).toBe(accents.brand);
    const text = shown(card);
    expect(text).toContain('### 🎁 Giveaway\n## Nitro');
    expect(text).toContain('Two months of \\*\\*Nitro\\*\\*.');
    expect(text).toContain(`**Ends:** ${t(now + hour, 'R')} (${t(now + hour, 'f')})`);
    expect(text).toContain('**Winners:** 3 · **Entrants:** 12');
    expect(text).toContain('**Hosted by:** <@81> · **Sponsor:** <@82>');
    expect(text).toContain('**Requirements**\n- The <@&900000000000000001> role');
    expect(text).toContain('- An account at least 1 week old');
    expect(text).toContain('**Bonus entries**\n<@&900000000000000002> +2');
    expect(text).toContain('Winners have **1 day** to press Claim');
    expect(text).toContain('🔁 Repeats weekly.');
  });

  it('ends with one row of Enter, Entrants and Details, then the marker', () => {
    const card = giveawayCard(open);
    const nodes = json(card).components ?? [];
    expect(nodes.map((node) => node.type).slice(-3)).toEqual([
      ComponentType.Separator,
      ComponentType.ActionRow,
      ComponentType.TextDisplay,
    ]);
    expect(textDisplays(card).at(-1)?.content).toBe(giveawayMarker(3));
    const buttons = buttonsOf(nodes) as unknown as APIButtonComponentWithCustomId[];
    expect(buttons.map((button) => button.label)).toEqual(['Enter (12)', 'Entrants', 'Details']);
    expect(buttons[0]?.style).toBe(ButtonStyle.Success);
    expect(buttons.map((button) => decodeGiveawayId(button.custom_id))).toEqual([
      { kind: 'enter', guildId, giveawayId: 3 },
      { kind: 'entrants', guildId, giveawayId: 3 },
      { kind: 'details', guildId, giveawayId: 3 },
    ]);
    expect(hasGiveawayCard({ components: [card.toJSON()] }, 3)).toBe(true);
  });

  it('shows the same card with its buttons while it is being posted', () => {
    const posting = view({ row: row({ status: 'publishing', endsAt: null }) });
    const text = shown(giveawayCard(posting));
    expect(text).toContain('**Runs for:** 1 day');
    expect(cardButtons({ components: [giveawayCard(posting)] })).toHaveLength(3);
  });

  it('shows a drop with its spots and a Grab it button', () => {
    const drop = view({ entryCount: 1, row: row({ kind: 'drop', winnerCount: 3 }) });
    const card = giveawayCard(drop);
    const text = shown(card);
    expect(text).toContain('### 💧 Drop');
    expect(text).toContain('The first 3 people to press **Grab it** win.');
    expect(text).toContain('**Spots:** 1 of 3 taken');
    expect(text).toContain(`**Closes:** ${t(now + hour, 'R')}`);
    const [grab] = buttonsOf(json(card).components ?? []);
    expect(grab?.label).toBe('Grab it (1/3)');
  });

  it('shows coins and leaves out the claim window a coin prize does not use', () => {
    const coins = view({ row: row({ coinPrize: 1500, claimWithinMs: hour }) });
    const text = shown(giveawayCard(coins));
    expect(text).toContain('🪙 Each winner gets **1,500** coins.');
    expect(text).not.toContain('Claim');
  });

  it('shows the prize and the description as typed, never as markup or a mention', () => {
    const hostile = view({
      row: row({ prize: '**free** <@&1> @everyone', description: '[x](https://e.example) <#2>' }),
    });
    const text = shown(giveawayCard(hostile));
    expect(text).toContain('\\*\\*free\\*\\* \\<@&1> @everyone');
    expect(liveMarkup(text)).not.toContain('<@&1>');
    expect(liveMarkup(text)).not.toContain('<#2>');
    expect(liveMarkup(text)).not.toContain('[x](');
  });
});

describe('the scheduled card', () => {
  it('says when it starts and has no buttons', () => {
    const scheduled = view({
      row: row({ status: 'scheduled', startsAt: now + 2 * hour, endsAt: null }),
    });
    const card = giveawayCard(scheduled);
    const text = shown(card);
    expect(text).toContain(`**Starts:** ${t(now + 2 * hour, 'R')}`);
    expect(text).toContain('**Runs for:** 1 day');
    expect(cardButtons({ components: [card] })).toEqual([]);
    expect(textDisplays(card).at(-1)?.content).toBe(giveawayMarker(3));
  });
});

describe('the ended card', () => {
  const ended = (winners: GiveawayWinner[], changes: Partial<Giveaway> = {}) =>
    view({
      winners,
      row: row({
        status: 'ended',
        round: 2,
        drawnAt: now,
        entryCount: 40,
        poolHash: 'abc123def456',
        winnerCount: 3,
        ...changes,
      }),
    });

  it('shows each winner with their claim state, the replaced ones muted', () => {
    const card = giveawayCard(
      ended([
        winner('101', { state: 'claimed', claimedAt: now }),
        winner('102', { state: 'replaced', replacedAt: now + hour }),
        winner('103', { claimDeadline: now + 2 * hour, round: 2, drawnAt: now + hour }),
        winner('104', { round: 2, drawnAt: now + hour }),
      ]),
    );
    expect(card.toJSON().accent_color).toBe(accents.gold);
    const text = shown(card);
    expect(text).toContain('**Winners**\n✅ <@101> · claimed');
    expect(text).toContain(`⏳ <@103> · claim by ${t(now + 2 * hour, 'R')}`);
    expect(text).toContain('🏆 <@104>');
    expect(text).toContain('-# Replaced: <@102>');
    expect(text).not.toMatch(/✅ <@102>|⏳ <@102>|🏆 <@102>/);
    expect(text).toContain(`**Entrants:** 40 · **Drawn:** ${t(now, 'f')}`);
    expect(text).toContain(`**Redrawn:** ${t(now + hour, 'R')}`);
    expect(text).toContain('-# Draw fingerprint `abc123def456`');
    expect(text).toContain('press **Claim** under the announcement');
    expect(text).not.toContain('Contact <@81>');
    expect(cardButtons({ components: [card] })).toEqual([]);
    expect(textDisplays(card).at(-1)?.content).toBe(giveawayMarker(3));
  });

  it('tells winners to contact the host once no claim is pending', () => {
    const text = shown(
      giveawayCard(
        ended([winner('101', { state: 'claimed', claimedAt: now }), winner('102')], {
          claimWithinMs: hour,
        }),
      ),
    );
    expect(text).toContain('Contact <@81> to get your prize.');
    expect(text).not.toContain('claim by');
    expect(text).not.toContain('press **Claim**');
  });

  it('says so when no one eligible entered', () => {
    const card = giveawayCard(ended([], { round: 1, entryCount: 0 }));
    expect(card.toJSON().accent_color).toBe(accents.loss);
    expect(shown(card)).toContain('No one eligible entered.');
  });

  it('names a drop and the coins its winners got', () => {
    const text = shown(
      giveawayCard(ended([winner('101')], { kind: 'drop', coinPrize: 50, poolHash: null })),
    );
    expect(text).toContain('### 💧 Drop ended');
    expect(text).toContain('🪙 Each winner got **50** coins.');
    expect(text).not.toContain('fingerprint');
  });
});

describe('the cancelled card', () => {
  it('has no buttons and the loss colour', () => {
    const card = giveawayCard(view({ row: row({ status: 'cancelled' }) }));
    expect(card.toJSON().accent_color).toBe(accents.loss);
    expect(shown(card)).toContain('Giveaway cancelled');
    expect(cardButtons({ components: [card] })).toEqual([]);
    expect(showsGiveaway({ components: [card.toJSON()] }, 3)).toBe(true);
  });
});

describe('card limits', () => {
  // A prize and a description that double in length once escaped, every rule at its limit,
  // the most winners, and replaced winners from many rerolls.
  const prize = '*'.repeat(giveaway.maxPrizeLength);
  const description = '<'.repeat(giveaway.maxDescriptionLength);
  const id = (n: number) => `${1000 + n}0000000000000000`;
  const winners = [
    ...Array.from({ length: 100 }, (_, n) =>
      winner(id(n), { state: 'replaced', replacedAt: now, round: 1 + (n % 4) }),
    ),
    ...Array.from({ length: giveaway.maxWinners }, (_, n) =>
      winner(id(200 + n), { round: 5, claimDeadline: now + hour }),
    ),
  ];
  const worst = (status: Giveaway['status'], changes: Partial<Giveaway> = {}): GiveawayView => ({
    rules: fullRules,
    entryCount: giveaway.maxEntries,
    winners: status === 'ended' ? winners : [],
    row: row({
      id: 999_999_999,
      status,
      prize,
      description,
      sponsorId: id(500),
      winnerCount: giveaway.maxWinners,
      minAccountAgeMs: 365 * 24 * hour,
      minMemberAgeMs: 365 * 24 * hour,
      boostersOnly: true,
      loyalty: true,
      requireAllRoles: true,
      claimWithinMs: 7 * 24 * hour,
      repeatEveryMs: giveaway.repeatEveryMs.monthly,
      startsAt: status === 'scheduled' ? now + hour : null,
      round: status === 'ended' ? 5 : 0,
      drawnAt: status === 'ended' ? now : null,
      entryCount: status === 'ended' ? giveaway.maxEntries : null,
      poolHash: status === 'ended' ? 'abc123def456' : null,
      pingRoleId: id(600),
      winnerRoleId: id(601),
      accessFailures: 1,
      ...changes,
    }),
  });

  const within = (label: string, components: readonly Node[]) => {
    expect(textLength(components), label).toBeLessThanOrEqual(4000);
    expect(componentCount(components), label).toBeLessThanOrEqual(40);
  };

  it('keeps every card and message within 4,000 characters and 40 components', () => {
    for (const status of ['scheduled', 'publishing', 'open', 'ended', 'cancelled'] as const) {
      for (const kind of ['classic', 'drop'] as const) {
        const full = worst(status, { kind });
        within(`${status} ${kind} card`, [json(giveawayCard(full))]);
        within(`${status} ${kind} info`, [json(giveawayInfoCard(full, now))]);
        within(`${status} ${kind} details`, [
          json(
            detailsCard(full, {
              checklist: Array.from({ length: 9 }, () => `❌ ${'x'.repeat(150)}`),
              eligible: { ok: false },
              entry: { entries: 26, enteredAt: now },
              loyalty: { tenure: 80, messages: 60, during: 60, total: 200 },
              removed: false,
              totals: { entrants: giveaway.maxEntries, entries: 26 * giveaway.maxEntries },
            }),
          ),
        ]);
      }
    }
    const ended = worst('ended');
    for (let round = 1; round <= 5; round++) {
      within(`announcement round ${round}`, announcementMessage(ended, round).components as never);
    }
    within(
      'winner DM',
      winnerDm(ended, winners.at(-1) as GiveawayWinner, 'x'.repeat(100), 'y'.repeat(32))
        .components as never,
    );
    const page = {
      total: giveaway.maxEntries,
      rows: Array.from({ length: giveaway.entrantsPageSize }, (_, n) => ({
        userId: id(n),
        entries: 26,
        enteredAt: now,
        loyalty: 200,
      })),
    };
    within('entrants', [json(entrantsCard(ended, 4999, page, id(3), 49_999))]);
    const listed = Array.from({ length: 8 }, (_, n) => worst('open', { id: 999_999_990 + n }).row);
    for (const status of ['running', 'scheduled', 'ended'] as const) {
      within(`${status} list`, [json(giveawayList(listed, 1, now, status))]);
    }
  });
});

describe('the winners announcement', () => {
  const winners = [
    winner('101', { claimDeadline: now + hour }),
    winner('102', { state: 'replaced', replacedAt: now + hour, claimDeadline: now + hour }),
    winner('103', { round: 2, claimDeadline: now + 3 * hour, drawnAt: now + hour }),
  ];
  const claimed = view({
    winners,
    row: row({
      status: 'ended',
      round: 2,
      winnerCount: 2,
      claimWithinMs: 2 * hour,
      prize: '@everyone <@&5> free',
    }),
  });

  it('pings only the winners of that round, whatever the prize says', () => {
    const first = announcementMessage(claimed, 1);
    expect(first.allowed_mentions).toEqual({ parse: [], users: ['101'], replied_user: false });
    expect(first.flags).toBe(MessageFlags.IsComponentsV2);
    const text = cardText(first);
    expect(text).toContain('### 🎉 Congratulations');
    expect(text).toContain('<@101> won **@everyone \\<@&5> free**!');
    expect(text).not.toContain('<@102>');
    expect(liveMarkup(text)).not.toContain('<@&5>');

    const second = announcementMessage(claimed, 2);
    expect(second.allowed_mentions.users).toEqual(['103']);
    expect(cardText(second)).toContain('### 🔁 New winners');
    expect(cardText(second)).toContain(`Press **Claim** before ${t(now + 3 * hour, 'R')}`);
  });

  it('carries a Jump link and, while winners must claim, the Claim button', () => {
    const buttons = buttonsOf(announcementMessage(claimed, 1).components as never);
    const [jump, claim] = buttons as unknown as [
      APIButtonComponentWithURL,
      APIButtonComponentWithCustomId,
    ];
    expect(jump.style).toBe(ButtonStyle.Link);
    expect(jump.url).toBe(
      `https://discord.com/channels/${guildId}/223456789012345678/323456789012345678`,
    );
    expect(decodeGiveawayId(claim.custom_id)).toEqual({ kind: 'claim', guildId, giveawayId: 3 });
  });

  it('has no Claim button for coins or without a claim window', () => {
    const coins = view({
      winners: [winner('101')],
      row: row({ status: 'ended', round: 1, coinPrize: 100, claimWithinMs: hour }),
    });
    expect(cardButtons(announcementMessage(coins, 1))).toEqual([]);
    expect(cardText(announcementMessage(coins, 1))).toContain('**100** coins are already');
    const plain = view({ winners: [winner('101')], row: row({ status: 'ended', round: 1 }) });
    expect(cardButtons(announcementMessage(plain, 1))).toEqual([]);
    expect(cardText(announcementMessage(plain, 1))).toContain('Contact <@81>');
  });

  it('promises and threatens nothing for a final round drawn without deadlines', () => {
    const final = view({
      winners: [winner('101', { round: 4 }), winner('102', { round: 4 })],
      row: row({ status: 'ended', round: 4, winnerCount: 2, claimWithinMs: hour }),
    });
    const message = announcementMessage(final, 4);
    const text = cardText(message);
    expect(text).toContain('Contact <@81> to get your prize.');
    expect(text).not.toContain('someone else');
    expect(text).not.toContain('Claim');
    expect(buttonsOf(message.components as never).map((button) => button.style ?? null)).toEqual([
      ButtonStyle.Link,
    ]);

    const card = shown(giveawayCard(final));
    expect(card).toContain('🏆 <@101>');
    expect(card).not.toContain('claim by');
    expect(card).not.toContain('press **Claim**');
    expect(card).toContain('Contact <@81> to get your prize.');

    const dm = cardText(winnerDm(final, winner('101', { round: 4 }), 'S', 'Hosty'));
    expect(dm).not.toContain('Claim');
    expect(dm).toContain('Contact **Hosty** in **S** to get your prize.');
  });

  it('pings nobody when no one could be drawn', () => {
    const empty = announcementMessage(view({ row: row({ status: 'ended', round: 1 }) }), 1);
    expect(empty.allowed_mentions.users).toEqual([]);
    expect(cardText(empty)).toContain('No one eligible could be drawn');
  });
});

describe('the winner DM', () => {
  it('says what was won, how to claim it, and links only to the giveaway', () => {
    const won = winner('101', { claimDeadline: now + hour });
    const dm = winnerDm(
      view({ winners: [won], row: row({ status: 'ended', claimWithinMs: hour }) }),
      won,
      'Test Server',
    );
    const text = cardText(dm);
    expect(text).toContain('You won **Nitro** in **Test Server**.');
    expect(text).toContain(`before ${t(now + hour, 'R')}`);
    expect(text).toContain('never asks for a password');
    const [jump] = buttonsOf(dm.components as never);
    expect(jump?.style).toBe(ButtonStyle.Link);
  });

  it('never turns the prize into a link, an invite, a mention or markup', () => {
    const prize = '[x](https://e.example) discord.gg/abc <@&1> **b**';
    const won = winner('101');
    const text = cardText(winnerDm(view({ winners: [won], row: row({ prize }) }), won, 'S'));
    for (const needle of ['](', '://', 'discord.gg/']) expect(text).not.toContain(needle);
    expect(liveMarkup(text)).not.toContain('<@&1>');
    expect(text).toContain('\\*\\*b\\*\\*');
  });

  it('tells the winner to contact the host by name, never that the host will reach out', () => {
    const won = winner('101');
    const prizeView = view({ winners: [won], row: row({ status: 'ended' }) });
    const named = cardText(winnerDm(prizeView, won, 'Test Server', '**Host** discord.gg/x'));
    expect(named).toContain('Contact **\\*\\*Host\\*\\* discord.');
    expect(named).toContain('in **Test Server** to get your prize.');
    expect(named).not.toContain('discord.gg/');
    expect(cardText(winnerDm(prizeView, won, 'Test Server'))).toContain(
      'Contact the host in **Test Server** to get your prize.',
    );
    expect(named).not.toMatch(/get in touch|will (DM|message)/);
  });

  it('breaks a bare domain in the prize, and leaves ordinary prizes as typed', () => {
    const won = winner('101');
    const dmFor = (prize: string) =>
      cardText(winnerDm(view({ winners: [won], row: row({ prize }) }), won, 'S'));
    const text = dmFor('claim at evil.example now');
    expect(text).not.toMatch(/[\p{L}\p{N}-]\.\p{L}{2,}/u);
    expect(text).toContain('claim at evil.\u200bexample now');
    expect(dmFor('Nitro 1.5 months')).toContain('You won **Nitro 1.5 months** in');
    expect(dmFor('$50 gift card')).toContain('You won **$50 gift card** in');
    expect(unlinkDomains('a.b.example x.co')).toBe('a.b.\u200bexample x.\u200bco');
    expect(unlinkDomains('cafe\u0301.com')).toBe('cafe\u0301.\u200bcom');
  });

  it('names coins already paid instead of a claim', () => {
    const won = winner('101');
    const text = cardText(
      winnerDm(view({ winners: [won], row: row({ coinPrize: 20 }) }), won, 'S'),
    );
    expect(text).toContain('**20** coins were added');
  });
});

describe('giveaway list', () => {
  it('lists one page of eight giveaways', () => {
    const rows = Array.from({ length: 9 }, (_, index) =>
      row({ id: index + 1, prize: `Prize ${index + 1}`, entryCount: index }),
    );
    const text = shown(giveawayList(rows, 1, now));
    expect(text).toContain('🎁 Current giveaways');
    expect(text).toContain('#1 · Prize 1');
    expect(text).toContain('#8 · Prize 8');
    expect(text).not.toContain('#9 · Prize 9');
    expect(text).toContain('Page 1 of 2');
    expect(text).toContain(`Ends ${t(now + hour, 'R')}`);
    expect(text).toContain('[View post](https://discord.com/channels/');
  });

  it('shows scheduled and ended giveaways', () => {
    const scheduled = shown(
      giveawayList(
        [
          row({
            status: 'scheduled',
            startsAt: now + hour,
            repeatEveryMs: giveaway.repeatEveryMs.daily,
          }),
        ],
        1,
        now,
        'scheduled',
      ),
    );
    expect(scheduled).toContain('Scheduled giveaways');
    expect(scheduled).toContain(`Starts ${t(now + hour, 'R')} · repeats daily`);
    const ended = shown(
      giveawayList(
        [row({ status: 'ended', drawnAt: now }), row({ id: 4, status: 'cancelled' })],
        1,
        now,
        'ended',
      ),
    );
    expect(ended).toContain(`Ended ${t(now, 'R')}`);
    expect(ended).toContain('Cancelled');
  });

  it('says so when there is nothing to show or the page is past the last one', () => {
    expect(shown(giveawayList([], 1, now))).toContain(
      'There are no active giveaways in the channels you can read.',
    );
    expect(shown(giveawayList([], 1, now, 'ended'))).toContain('There are no ended giveaways');
    expect(shown(giveawayList([row()], 3, now))).toContain(
      'This server has 1 page of active giveaways you can see.',
    );
  });

  it('shows a giveaway the bot cannot reach', () => {
    expect(shown(giveawayList([row({ accessFailures: 1 })], 1, now))).toContain(
      'Bot access blocked',
    );
  });
});

describe('the info card', () => {
  it('shows staff everything about the giveaway and each winner by round', () => {
    const text = shown(
      giveawayInfoCard(
        view({
          rules: { ...noRules, bonus: [{ roleId: '900000000000000002', bonus: 3 }] },
          winners: [
            winner('101', { state: 'replaced', replacedAt: now }),
            winner('102', { round: 2, state: 'claimed', claimedAt: now }),
          ],
          row: row({
            status: 'ended',
            round: 2,
            drawnAt: now,
            entryCount: 7,
            poolHash: 'abc123def456',
            sponsorId: '82',
            claimWithinMs: hour,
            repeatEveryMs: giveaway.repeatEveryMs.weekly,
            winnerRoleId: '700000000000000000',
          }),
        }),
        now,
      ),
    );
    expect(text).toContain('## 🎁 Giveaway #3 · Nitro');
    expect(text).toContain(`**Status:** Ended · drawn ${t(now, 'f')}`);
    expect(text).toContain('**Kind:** Classic, 1 winner');
    expect(text).toContain('**Channel:** <#223456789012345678> · [View post](');
    expect(text).toContain('**Hosted by:** <@81> · **Sponsor:** <@82>');
    expect(text).toContain('**Entrants:** 7');
    expect(text).toContain('**Claim window:** 1 hour');
    expect(text).toContain('**Repeats:** weekly');
    expect(text).toContain('**Winner role:** <@&700000000000000000>');
    expect(text).toContain('**Draws:** 2 · **Fingerprint:** `abc123def456`');
    expect(text).toContain('**Requirements:** none');
    expect(text).toContain('<@&900000000000000002> +3');
    expect(text).toContain('✅ <@102> · claimed · round 2');
    expect(text).toContain('-# Replaced: <@101>');
  });
});

describe('the entrants card', () => {
  const page = (first: number, count: number) =>
    Array.from({ length: count }, (_, n) => ({
      userId: String(500 + first + n),
      entries: (first + n) % 3 === 0 ? 3 : 1,
      enteredAt: now,
    }));

  it('numbers a page of ten, shows extra entries and highlights the viewer', () => {
    const card = entrantsCard(view(), 1, { total: 25, rows: page(10, 10) }, '512');
    const text = shown(card);
    expect(text).toContain('`11.` <@510>');
    expect(text).toContain('**→ 13.** <@512> · 3 entries · **you**');
    expect(text).toContain('`12.` <@511>\n');
    expect(text).toContain('-# Page 2 of 3 · 25 entrants');
    const [prev, next] = buttonsOf(
      json(card).components ?? [],
    ) as unknown as APIButtonComponentWithCustomId[];
    expect(decodeGiveawayId(prev?.custom_id ?? '')).toMatchObject({ kind: 'entrants', page: 0 });
    expect(decodeGiveawayId(next?.custom_id ?? '')).toMatchObject({ kind: 'entrants', page: 2 });
    expect(prev?.disabled).toBe(false);
    expect(next?.disabled).toBe(false);
  });

  it('names the viewer’s place when they are on another page, and disables Prev on the first', () => {
    const card = entrantsCard(view(), 0, { total: 25, rows: page(0, 10) }, '999', 23);
    expect(shown(card)).toContain("you're #23");
    const [prev, next] = buttonsOf(json(card).components ?? []);
    expect(prev?.disabled).toBe(true);
    expect(next?.disabled).toBe(false);
  });

  it('has no buttons for one page, and says when nobody entered', () => {
    expect(
      cardButtons({ components: [entrantsCard(view(), 0, { total: 2, rows: page(0, 2) })] }),
    ).toEqual([]);
    expect(shown(entrantsCard(view(), 0, { total: 0, rows: [] }))).toContain(
      'No one has entered yet.',
    );
    const pruned = view({ row: row({ status: 'ended', round: 1, entryCount: 40 }) });
    const gone = shown(entrantsCard(pruned, 0, { total: 0, rows: [] }));
    expect(gone).toContain('The entries were deleted 30 days after the end.');
    expect(gone).not.toContain('No one has entered');
    const emptied = view({ row: row({ status: 'open', entryCount: 40 }) });
    expect(shown(entrantsCard(emptied, 0, { total: 0, rows: [] }))).toContain(
      'No one has entered yet.',
    );
    expect(shown(entrantsCard(view(), 9, { total: 12, rows: [] }))).toContain(
      'There are 2 pages of entrants.',
    );
  });
});

describe('details and odds', () => {
  it('reads odds as about 1 in N, and none when every entrant wins', () => {
    expect(oddsOneIn(1, 100, 100, 1)).toBe(100);
    expect(oddsOneIn(5, 100, 96, 1)).toBe(20);
    expect(oddsOneIn(1, 100, 100, 2)).toBe(50);
    expect(oddsOneIn(1, 3, 3, 3)).toBeNull();
    expect(oddsOneIn(5, 5, 1, 1)).toBeNull();
  });

  it('shows the rules, the presser’s checklist, entries and odds', () => {
    const text = shown(
      detailsCard(view(), {
        checklist: ['✅ The <@&1> role'],
        eligible: { ok: true, weight: 1 },
        entry: { entries: 2, enteredAt: now },
        loyalty: null,
        removed: false,
        totals: { entrants: 50, entries: 100 },
      }),
    );
    expect(text).toContain('Anyone in the server can enter.');
    expect(text).toContain('✅ The <@&1> role');
    expect(text).toContain("You're in with **2** entries: 1 + 1 bonus from your roles.");
    expect(text).toContain('Your odds right now: about 1 in 50.');
    expect(text).toContain('**Entrants:** 50 · **Entries:** 100');
  });

  it('shows what the odds would be before entering', () => {
    const text = shown(
      detailsCard(view(), {
        checklist: [],
        eligible: { ok: true, weight: 1 },
        entry: undefined,
        loyalty: null,
        removed: false,
        totals: { entrants: 9, entries: 9 },
      }),
    );
    expect(text).toContain('If you enter, your odds right now: about 1 in 10.');
  });

  it('tells a member staff removed so, without a way in or odds', () => {
    const text = shown(
      detailsCard(view(), {
        checklist: ['✅ The <@&1> role'],
        eligible: { ok: true, weight: 1 },
        entry: undefined,
        loyalty: null,
        removed: true,
        totals: { entrants: 9, entries: 9 },
      }),
    );
    expect(text).toContain('❌ A moderator removed you from this giveaway.');
    expect(text).not.toContain('You can');
    expect(text).not.toContain('odds');
    expect(text).not.toContain('✅ The <@&1> role');
  });
});

describe('closed answers', () => {
  it('says why an entry was refused', () => {
    expect(shown(entryClosedCard(undefined, now))).toContain('no longer running');
    expect(shown(entryClosedCard(row({ status: 'scheduled' }), now))).toContain("isn't open yet");
    expect(shown(entryClosedCard(row({ endsAt: now }), now))).toContain("Time's up");
    expect(shown(entryClosedCard(row({ kind: 'drop' }), now))).toContain('Every spot');
    expect(shown(entryClosedCard(row({ status: 'ended' }), now))).toContain('has ended');
    expect(shown(entryClosedCard(row(), now, true))).toContain('50,000 entrants');
  });
});

describe('showsGiveaway', () => {
  it('recognises a card and a legacy embed', () => {
    const card = giveawayCard(view()).toJSON();
    expect(showsGiveaway({ components: [card] }, 3)).toBe(true);
    expect(showsGiveaway({ embeds: [{ footer: { text: 'Giveaway #3' } }] }, 3)).toBe(true);
    expect(showsGiveaway({ components: [card] }, 2)).toBe(false);
    expect(showsGiveaway({}, 3)).toBe(false);
  });
});
