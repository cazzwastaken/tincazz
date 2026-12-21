import { container, type SapphireClient } from '@sapphire/framework';
import { Collection, Events, MessageFlags } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import { giveaway } from '../src/features/giveaways/config.js';
import { encodeGiveawayId, type GiveawayCustomId } from '../src/features/giveaways/custom-ids.js';
import {
  claimButton,
  detailsButton,
  enterGiveawayButton,
  entrantsButton,
  leaveGiveawayButton,
} from '../src/features/giveaways/interactions.js';
import { blockFromGiveaways } from '../src/features/giveaways/settings.js';
import {
  cancelGiveaway,
  enterGiveaway,
  entryOf,
  type Giveaway,
  getGiveaway,
  giveawayWinners,
  recordDraw,
  removeEntrant,
  updateGiveaway,
} from '../src/features/giveaways/store.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { enterAll, type GiveawayOptions, openGiveaway } from './support/giveaways.js';
import { makeButton } from './support/interaction.js';

const now = Date.UTC(2026, 9, 15);
const hour = 3_600_000;
const day = 24 * hour;
const guildId = '123456789012345678';
const otherGuild = '223456789012345678';
const host = '81';

let db: Db;

beforeEach(() => {
  db = testDatabase();
  container.db = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
});

afterEach(() => {
  vi.useRealTimers();
});

let posts = 0;
function open(options: GiveawayOptions = {}, endsAt = now + hour): Giveaway {
  posts++;
  return openGiveaway(db, guildId, '20', `post-${posts}`, 'Nitro', host, endsAt, now - 1000, {
    ...options,
  });
}

const id = (row: Giveaway, kind: GiveawayCustomId['kind'], page?: number) =>
  encodeGiveawayId(
    kind === 'entrants'
      ? { kind, guildId: row.guildId, giveawayId: row.id, ...(page === undefined ? {} : { page }) }
      : { kind, guildId: row.guildId, giveawayId: row.id },
  );

interface MemberOptions {
  roles?: string[];
  joinedAt?: number | null;
  premiumSince?: number | null;
  bot?: boolean;
  guildId?: string;
}

/** A member as an interaction from a cached server carries it. */
function cachedMember(userId: string, options: MemberOptions = {}) {
  const guild = options.guildId ?? guildId;
  return {
    id: userId,
    guild: { id: guild },
    roles: {
      cache: new Collection(
        [guild, ...(options.roles ?? [])].map((roleId) => [roleId, { id: roleId }]),
      ),
    },
    joinedTimestamp: options.joinedAt === undefined ? now - 30 * day : options.joinedAt,
    premiumSinceTimestamp: options.premiumSince ?? null,
    user: { id: userId, bot: options.bot ?? false, createdTimestamp: now - 365 * day },
  };
}

type Answer = (options: unknown) => Promise<undefined>;

/** What a test reads back from a press: its private answer, as a reply or an update. */
interface Press {
  reply: Mock<Answer>;
  update: Mock<Answer>;
}

/** A button press stub, as the giveaway button functions read it. */
function press(customId: string, userId: string, options: MemberOptions = {}) {
  return {
    customId,
    guildId: options.guildId ?? guildId,
    user: { id: userId },
    member: cachedMember(userId, options),
    inCachedGuild: () => true,
    inRawGuild: () => false,
    reply: vi.fn<Answer>(async () => undefined),
    update: vi.fn<Answer>(async () => undefined),
  };
}

/** The one private answer a press got. */
function answer(interaction: Press) {
  const calls = [...interaction.reply.mock.calls, ...interaction.update.mock.calls];
  expect(calls).toHaveLength(1);
  return calls[0]?.[0] as { flags?: number; components: unknown[] };
}

const isEphemeral = (body: { flags?: number }) =>
  ((body.flags ?? 0) & MessageFlags.Ephemeral) === MessageFlags.Ephemeral;

async function enter(row: Giveaway, userId: string, options?: MemberOptions) {
  const interaction = press(id(row, 'enter'), userId, options);
  await enterGiveawayButton(interaction as never);
  return interaction;
}

describe('Enter', () => {
  it('enters an eligible member privately, with Leave, and brings the card update forward', async () => {
    const row = open();
    updateGiveaway(db, row, { nextSyncAt: now + hour });
    const interaction = await enter(row, '501');
    const body = answer(interaction);
    expect(interaction.reply).toHaveBeenCalledOnce();
    expect(isEphemeral(body)).toBe(true);
    expect(cardText(body)).toContain("You're in!");
    expect(cardText(body)).toContain('You have **1** entry.');
    expect(cardButtons(body)).toEqual([id(row, 'leave')]);
    expect(entryOf(db, row, '501')?.entries).toBe(1);
    expect(getGiveaway(db, guildId, row.id)?.nextSyncAt).toBe(now + giveaway.debounceMs);
  });

  it('counts bonus entries from the member’s roles and explains them', async () => {
    const row = open({ roles: { bonus: [{ roleId: '900', bonus: 2 }] } });
    const body = answer(await enter(row, '501', { roles: ['900'] }));
    expect(cardText(body)).toContain('**3** entries: 1 + 2 bonus from your roles');
    expect(entryOf(db, row, '501')?.entries).toBe(3);
  });

  it('refuses a member who misses a requirement with the full checklist', async () => {
    const row = open({ roles: { requiredRoleIds: ['901'] }, minAccountAgeMs: day });
    const body = answer(await enter(row, '501'));
    const text = cardText(body);
    expect(isEphemeral(body)).toBe(true);
    expect(text).toContain("You can't enter yet");
    expect(text).toContain('❌ You need the <@&901> role.');
    expect(text).toContain('✅ An account at least 1 day old');
    expect(text).toContain('Fixed it? Press the button again.');
    expect(entryOf(db, row, '501')).toBeUndefined();
  });

  it('refuses the host, bots and blocked members without asking them to retry', async () => {
    const row = open();
    blockFromGiveaways(db, guildId, 'user', '502');
    for (const [userId, options, reason] of [
      [host, {}, "You're hosting this giveaway"],
      ['501', { bot: true }, "Bots can't enter"],
      ['502', {}, 'blocklist'],
    ] as const) {
      const text = cardText(answer(await enter(row, userId, options)));
      expect(text).toContain(reason);
      expect(text).not.toContain('Fixed it?');
      expect(entryOf(db, row, userId)).toBeUndefined();
    }
  });

  it('says a member is already in, even once they lost a required role, with Leave', async () => {
    const row = open({ roles: { requiredRoleIds: ['901'] } });
    await enter(row, '501', { roles: ['901'] });
    const body = answer(await enter(row, '501'));
    expect(cardText(body)).toContain("You're already in");
    expect(cardButtons(body)).toEqual([id(row, 'leave')]);
  });

  it('refuses a member staff removed, for good', async () => {
    const row = open();
    await enter(row, '501');
    expect(removeEntrant(db, row, '501', now)).toBe('removed');

    const again = answer(await enter(row, '501'));
    expect(cardText(again)).toContain('A moderator removed you from this giveaway.');
    expect(cardButtons(again)).toEqual([]);
    expect(entryOf(db, row, '501')).toBeUndefined();
  });

  it('tells a barred member they were removed even when they also miss a requirement', async () => {
    const row = open({ roles: { requiredRoleIds: ['901'] } });
    expect(removeEntrant(db, row, '501', now)).toBe('barred');

    const text = cardText(answer(await enter(row, '501')));
    expect(text).toContain('A moderator removed you from this giveaway.');
    expect(text).not.toContain('Fixed it?');
  });

  it('reads the member from a server the bot has not cached', async () => {
    const row = open({ roles: { requiredRoleIds: ['901'] } });
    const interaction = {
      ...press(id(row, 'enter'), '501'),
      inCachedGuild: () => false,
      inRawGuild: () => true,
      member: {
        user: { id: '501', username: 'x', discriminator: '0', global_name: null, avatar: null },
        roles: ['901'],
        joined_at: new Date(now - day).toISOString(),
        premium_since: null,
      },
    };
    await enterGiveawayButton(interaction as never);
    expect(cardText(answer(interaction))).toContain("You're in!");
  });

  it('answers privately when the giveaway is not open', async () => {
    const cancelled = open();
    cancelGiveaway(db, guildId, cancelled.id, now);
    expect(cardText(answer(await enter(cancelled, '501')))).toContain('no longer running');

    const due = open({}, now);
    expect(cardText(answer(await enter(due, '501')))).toContain("Time's up");

    const missing = { ...open(), id: 999 };
    expect(cardText(answer(await enter(missing, '501')))).toContain('no longer running');

    const drawn = open();
    recordDraw(db, drawn, { winners: [], entryCount: 0, poolHash: null }, now);
    expect(cardText(answer(await enter(drawn, '501')))).toContain('has ended');
    expect(entryOf(db, drawn, '501')).toBeUndefined();
  });

  it('refuses an entry once the giveaway holds the most entrants', async () => {
    const row = open();
    db.$client.exec(
      `with recursive n(i) as (select 1 union all select i + 1 from n where i < ${giveaway.maxEntries})
       insert into giveaway_entries (guild_id, giveaway_id, user_id, entries, entered_at)
       select '${guildId}', ${row.id}, 'u' || i, 1, 0 from n`,
    );
    expect(cardText(answer(await enter(row, '501')))).toContain('50,000 entrants');
    expect(entryOf(db, row, '501')).toBeUndefined();
  });

  it('ignores a button naming another server', async () => {
    const row = open();
    const interaction = press(
      encodeGiveawayId({ kind: 'enter', guildId: otherGuild, giveawayId: row.id }),
      '501',
    );
    await enterGiveawayButton(interaction as never);
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(entryOf(db, row, '501')).toBeUndefined();
  });
});

describe('drops', () => {
  it('gives the first people their spots and ends the drop on the last one', async () => {
    const row = open({ kind: 'drop', winnerCount: 2 });
    expect(cardText(answer(await enter(row, '501')))).toContain('You got a spot!');
    expect(getGiveaway(db, guildId, row.id)?.status).toBe('open');

    const last = answer(await enter(row, '502'));
    expect(cardText(last)).toContain('That was the last spot');
    expect(cardButtons(last)).toEqual([]);
    const ended = getGiveaway(db, guildId, row.id);
    expect(ended?.status).toBe('ended');
    expect(ended?.nextSyncAt).toBe(now);
    expect(giveawayWinners(db, guildId, row.id).map((winner) => winner.userId)).toEqual([
      '501',
      '502',
    ]);

    expect(cardText(answer(await enter(row, '503')))).toContain('This drop has ended');
  });

  describe('logs', () => {
    const modChannel = '600000000000000001';
    const economyChannel = '600000000000000002';
    let sends: Record<string, Mock<(options: unknown) => Promise<unknown>>>;
    let savedClient: SapphireClient;
    let savedLogger: typeof container.logger;

    beforeEach(() => {
      sends = {
        [modChannel]: vi.fn(async () => ({})),
        [economyChannel]: vi.fn(async () => ({})),
      };
      savedClient = container.client;
      savedLogger = container.logger;
      container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
      container.client = {
        channels: {
          cache: new Collection(
            Object.entries(sends).map(([channelId, send]) => [
              channelId,
              { id: channelId, isSendable: () => true, send },
            ]),
          ),
          fetch: vi.fn(async () => null),
        },
      } as never;
      setLogChannel(db, guildId, 'mod', modChannel, now);
      setLogChannel(db, guildId, 'economy', economyChannel, now);
    });

    afterEach(() => {
      container.client = savedClient;
      container.logger = savedLogger;
    });

    const logged = (channelId: string) =>
      (sends[channelId]?.mock.calls ?? []).map(([options]) => cardText(options as never));

    it('logs a coin drop that fills once: its end and its payout', async () => {
      const row = open({ kind: 'drop', winnerCount: 2, coinPrize: 250 });
      await enter(row, '501');
      expect(logged(modChannel)).toEqual([]);
      expect(logged(economyChannel)).toEqual([]);

      await enter(row, '502');
      await vi.waitFor(() => expect(logged(economyChannel)).toHaveLength(1));
      const [ended] = logged(modChannel);
      expect(logged(modChannel)).toHaveLength(1);
      expect(ended).toContain(`Giveaway #${row.id} in <#20> was drawn from 2 entrants`);
      expect(ended).toContain('**Winners (2 of 2):** <@501> · `501`, <@502> · `502`');
      expect(ended).toContain('Each winner was paid 250 coins (500 in total).');
      expect(logged(economyChannel)[0]).toContain(
        `Giveaway #${row.id} paid 250 coins to each of 2 winners: 500 in total`,
      );
    });

    it('answers the press that fills a drop even when its logs cannot be sent', async () => {
      for (const send of Object.values(sends)) send.mockRejectedValue(new Error('Missing Access'));
      const row = open({ kind: 'drop', winnerCount: 1, coinPrize: 10 });

      expect(cardText(answer(await enter(row, '501')))).toContain('That was the last spot');
      await vi.waitFor(() => expect(container.logger.warn).toHaveBeenCalledTimes(2));
      expect(getGiveaway(db, guildId, row.id)?.status).toBe('ended');
    });
  });

  it('keeps a spot taken: a drop has no Leave', async () => {
    const row = open({ kind: 'drop', winnerCount: 3 });
    await enter(row, '501');
    const interaction = press(id(row, 'leave'), '501');
    await leaveGiveawayButton(interaction as never);
    expect(cardText(answer(interaction))).toContain('spots are final');
    expect(entryOf(db, row, '501')).toBeDefined();
  });
});

describe('Leave', () => {
  it('takes the entry out and says so on the same private message', async () => {
    const row = open();
    await enter(row, '501');
    updateGiveaway(db, row, { nextSyncAt: now + hour });
    const interaction = press(id(row, 'leave'), '501');
    await leaveGiveawayButton(interaction as never);
    expect(interaction.update).toHaveBeenCalledOnce();
    expect(cardText(answer(interaction))).toContain('You left the giveaway');
    expect(entryOf(db, row, '501')).toBeUndefined();
    expect(getGiveaway(db, guildId, row.id)?.nextSyncAt).toBe(now + giveaway.debounceMs);

    const again = press(id(row, 'leave'), '501');
    await leaveGiveawayButton(again as never);
    expect(cardText(answer(again))).toContain("You're not in this giveaway.");
  });

  it('cannot leave once time is up', async () => {
    const row = open();
    await enter(row, '501');
    vi.setSystemTime(now + 2 * hour);
    const interaction = press(id(row, 'leave'), '501');
    await leaveGiveawayButton(interaction as never);
    expect(cardText(answer(interaction))).toContain("Time's up");
    expect(entryOf(db, row, '501')).toBeDefined();
  });
});

describe('Entrants', () => {
  it('answers with the first page, then pages the same private message', async () => {
    const row = open();
    const users = Array.from({ length: 25 }, (_, n) => `u${n + 1}`);
    enterAll(db, row, users, now - 100);

    const first = press(id(row, 'entrants'), 'u3');
    await entrantsButton(first as never);
    const shown = answer(first);
    expect(first.reply).toHaveBeenCalledOnce();
    expect(isEphemeral(shown)).toBe(true);
    expect(cardText(shown)).toContain('**→ 3.** <@u3> · **you**');
    expect(cardText(shown)).toContain('-# Page 1 of 3 · 25 entrants');
    expect(cardButtons(shown)).toEqual([id(row, 'entrants', 1)]);

    const next = press(id(row, 'entrants', 1), 'u3');
    await entrantsButton(next as never);
    expect(next.update).toHaveBeenCalledOnce();
    const text = cardText(answer(next));
    expect(text).toContain('`11.` <@u11>');
    expect(text).toContain("you're #3");
  });

  it('shows the last page when the one asked for is gone', async () => {
    const row = open();
    enterAll(db, row, ['u1', 'u2'], now - 100);
    const interaction = press(id(row, 'entrants', 7), 'u9');
    await entrantsButton(interaction as never);
    expect(cardText(answer(interaction))).toContain('`2.` <@u2>');
  });
});

describe('Details', () => {
  it('shows the presser’s checklist and their odds from the entry totals', async () => {
    const row = open({ roles: { bonus: [{ roleId: '900', bonus: 1 }] } });
    enterAll(
      db,
      row,
      Array.from({ length: 10 }, (_, n) => `u${n}`),
      now - 100,
    );
    const before = press(id(row, 'details'), '501');
    await detailsButton(before as never);
    expect(cardText(answer(before))).toContain('If you enter, your odds right now: about 1 in 11.');

    enterGiveaway(db, row, '501', 2, now);
    const after = press(id(row, 'details'), '501', { roles: ['900'] });
    await detailsButton(after as never);
    const text = cardText(answer(after));
    expect(isEphemeral(answer(after))).toBe(true);
    expect(text).toContain("You're in with **2** entries");
    expect(text).toContain('Your odds right now: about 1 in 6.');
    expect(text).toContain('**Entrants:** 11 · **Entries:** 12');
  });

  it('tells a member staff removed so instead of how to enter', async () => {
    const row = open();
    enterAll(db, row, ['502'], now - 100);
    expect(removeEntrant(db, row, '501', now)).toBe('barred');
    const interaction = press(id(row, 'details'), '501');
    await detailsButton(interaction as never);
    const text = cardText(answer(interaction));
    expect(text).toContain('❌ A moderator removed you from this giveaway.');
    expect(text).not.toContain('You can');
    expect(text).not.toContain('odds');
  });
});

describe('Claim', () => {
  it('lets each winner claim once, before their deadline', async () => {
    const row = open({ claimWithinMs: hour });
    enterAll(db, row, ['501', '502', '503'], now - 100);
    recordDraw(db, row, { winners: ['501', '502'], entryCount: 3, poolHash: 'abc' }, now);

    const claim = async (userId: string) => {
      const interaction = press(id(row, 'claim'), userId);
      await claimButton(interaction as never);
      const body = answer(interaction);
      expect(isEphemeral(body)).toBe(true);
      return cardText(body);
    };
    const claimed = await claim('501');
    expect(claimed).toContain('Prize claimed');
    expect(claimed).toContain(`Contact <@${host}> to get your prize.`);
    expect(await claim('501')).toContain('already claimed');
    expect(await claim('503')).toContain("Only this giveaway's winners");
    vi.setSystemTime(now + 2 * hour);
    expect(await claim('502')).toContain('Your time to claim ran out');
  });

  it('refuses a claim on a cancelled giveaway', async () => {
    const row = open({ claimWithinMs: hour });
    cancelGiveaway(db, guildId, row.id, now);
    const interaction = press(id(row, 'claim'), '501');
    await claimButton(interaction as never);
    expect(cardText(answer(interaction))).toContain("can't be claimed anymore");
  });
});

describe('the giveaway buttons handler', () => {
  let client: SapphireClient;

  beforeAll(async () => {
    client = createClient(testEnv);
    await client.stores.load();
  });

  const click = (customId: string, userId: string, buttonGuild = guildId) => ({
    ...makeButton(client as never, { customId, userId, guildId: buttonGuild }),
    guild: { id: buttonGuild },
    member: cachedMember(userId, { guildId: buttonGuild }),
    inRawGuild: () => false,
  });

  it('routes a press to its action', async () => {
    const row = open();
    const interaction = click(id(row, 'enter'), '501');
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledOnce(), { timeout: 2000 });
    expect(cardText(interaction.reply.mock.calls[0]?.[0])).toContain("You're in!");
  });

  it('does not take a button whose server is not the interaction’s', async () => {
    const row = open();
    const handler = client.stores.get('interaction-handlers').get('giveaway-buttons');
    expect(handler, 'giveaway-buttons is loaded').toBeDefined();
    const elsewhere = click(id(row, 'enter'), '501', otherGuild);
    expect((await handler?.parse(elsewhere as never))?.isNone()).toBe(true);
    const unknown = click('gw:e:nope', '501');
    expect((await handler?.parse(unknown as never))?.isNone()).toBe(true);
    expect(elsewhere.reply).not.toHaveBeenCalled();
  });
});
