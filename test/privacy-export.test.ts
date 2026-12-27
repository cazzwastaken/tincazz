import { gunzipSync } from 'node:zlib';
import { is } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import * as schema from '../src/db/schema.js';
import { privacyExport } from '../src/features/privacy/config.js';
import { buildExport, type ExportFile, serversQuery } from '../src/features/privacy/file.js';
import {
  historySections,
  notExported,
  personalSections,
  serverSections,
} from '../src/features/privacy/sections.js';
import { testDatabase } from './support/db.js';

const me = '100000000000000001';
const guildId = '200000000000000001';
const sections = [...personalSections, ...serverSections, ...historySections];

let db: Db;
beforeEach(() => {
  db = testDatabase();
});

const tables = Object.values(schema as Record<string, unknown>)
  .filter((entry): entry is SQLiteTable => is(entry, SQLiteTable))
  .map((table) => getTableConfig(table));

/** Every `table.column` of the schema that can hold a user ID by its name. */
const idColumns = tables.flatMap((table) =>
  table.columns
    .filter((column) => /(^|_)(ids?|by)$|user|member|author/.test(column.name))
    .filter((column) => column.getSQLType() === 'text')
    .map((column) => `${table.name}.${column.name}`),
);

/** IDs that are not a user's, by column name. */
const notUserIds = new Set([
  'guild_id',
  'message_id',
  'role_id',
  // A name from the shop's catalogue.
  'item_id',
  'interaction_id',
  // Snowflakes that name a message: AI chat's question, its reply and the answer before it, and
  // the post of a giveaway.
  'question_id',
  'reply_id',
  'parent_id',
  'creation_id',
]);
const isUserColumn = (column: string) => {
  const name = column.split('.')[1] ?? '';
  return !notUserIds.has(name) && !/_(channel|message|role)_id$|^channel_id$/.test(name);
};
const userColumns = idColumns.filter(isUserColumn);
const exported = sections.flatMap((section) => [...section.columns, ...(section.shows ?? [])]);

interface Parsed {
  servers: (Record<string, unknown> & { serverId: string })[];
  histories: { serverId: string; list: string; entries: Record<string, unknown>[] }[];
  leftOut: { serverId?: string; list: string; kept: number; total?: number }[];
  [key: string]: unknown;
}

const textOf = (file: ExportFile) =>
  (file.name.endsWith('.gz') ? gunzipSync(file.data) : file.data).toString();
const parse = (file: ExportFile) => JSON.parse(textOf(file)) as Parsed;

/**
 * A row of `table` with `me` in the `mine` columns, another ID in every other user column, and
 * `leak:<column>` in every other text column.
 */
function seedRow(
  database: Db,
  table: (typeof tables)[number],
  mine: readonly string[],
  overrides: Record<string, unknown> = {},
) {
  seedRow.count++;
  const values = table.columns.map((column) => {
    const name = `${table.name}.${column.name}`;
    if (column.name in overrides) return overrides[column.name];
    if (mine.includes(name)) return me;
    if (column.name === 'guild_id') return guildId;
    if (userColumns.includes(name)) return `someone-else-${seedRow.count}`;
    if (column.getSQLType() !== 'text') return seedRow.count;
    return column.enumValues?.[0] ?? `leak:${name}:${seedRow.count}`;
  });
  database.$client
    .prepare(
      `insert into "${table.name}" (${table.columns.map((c) => `"${c.name}"`).join(', ')}) values (${values.map(() => '?').join(', ')})`,
    )
    .run(...values);
}
seedRow.count = 0;

const tableOf = (column: string) => {
  const table = tables.find(({ name }) => name === column.split('.')[0]);
  if (!table) throw new Error(`no table for ${column}`);
  return table;
};

describe('every user ID column', () => {
  it('is in the export, or left out for a stated reason', () => {
    expect(userColumns.length).toBeGreaterThan(30);
    for (const column of userColumns) {
      expect(
        exported.includes(column) !== column in notExported,
        `${column} looks like it stores a user ID. In src/features/privacy/sections.ts, add a section to /privacy export that reads it (name it in \`columns\`), or say in notExported why the file leaves it out (never both). If it is some other ID, add its name to notUserIds in this test.`,
      ).toBe(true);
    }
  });

  it('is named by the export only when it exists', () => {
    for (const column of [...exported, ...Object.keys(notExported)]) {
      expect(userColumns, `${column} is not a user ID column of the schema`).toContain(column);
    }
  });

  it('is really read: a row found only through that column shows up', async () => {
    for (const section of sections) {
      for (const column of section.columns) {
        const one = testDatabase();
        seedRow(one, tableOf(column), [column]);
        const file = parse(await buildExport(one, me, 0));
        const found =
          (file[section.name] as unknown[] | undefined)?.length ||
          file.servers.some((server) => section.name in server) ||
          file.histories.some((list) => list.list === section.name);
        expect(
          Boolean(found),
          `${column} is named by "${section.name}", which does not show its row`,
        ).toBe(true);
      }
    }
  });
});

describe('the shop', () => {
  it('gives the freeze, what is owned and worn, and every role purchase, newest first', async () => {
    const mine = { guild_id: guildId, user_id: me };
    const table = (name: string) => tableOf(`${name}.user_id`);
    seedRow(db, table('wallets'), [], { ...mine, streak_freeze: 1 });
    const cosmetic = { ...mine, kind: 'accent', price_paid: 2_000 };
    seedRow(db, table('shop_cosmetics'), [], {
      ...cosmetic,
      item_id: 'rose',
      equipped: 0,
      bought_at: 1,
    });
    seedRow(db, table('shop_cosmetics'), [], {
      ...cosmetic,
      item_id: 'mint',
      equipped: 1,
      bought_at: 2,
    });
    const role = { ...mine, role_id: '7', price: 900, duration_ms: null, expires_at: null };
    seedRow(db, table('shop_role_purchases'), [], { ...role, id: 1, status: 'refunded' });
    seedRow(db, table('shop_role_purchases'), [], {
      ...role,
      id: 2,
      status: 'active',
      duration_ms: 1_000,
      expires_at: 5_000,
    });
    expect(parse(await buildExport(db, me, 0)).servers[0]).toMatchObject({
      wallet: { streakFreeze: true },
      shopCosmetics: [
        { item: 'mint', kind: 'accent', wearing: true, price: 2_000 },
        { item: 'rose', wearing: false },
      ],
      shopRoles: [
        { number: 2, roleId: '7', status: 'active', ends: '1970-01-01T00:00:05.000Z' },
        { number: 1, status: 'refunded', ends: null },
      ],
    });
  });
});

describe('other people', () => {
  /** The text that is the user's own, an ID of a channel or message of theirs, or a purchase. */
  const shown = [
    'ai_chat_turns.answer',
    'ai_chat_turns.channel_id',
    'ai_chat_turns.question',
    'giveaways.description',
    'giveaways.prize',
    'hall_of_fame_entries.channel_id',
    'hall_of_fame_entries.hall_message_id',
    'hall_of_fame_entries.message_id',
    'moderation_appeals.text',
    'reminders.channel_id',
    'reminders.source_url',
    'reminders.text',
    // What they bought in the shop: a catalogue item and a server role.
    'shop_cosmetics.item_id',
    'shop_role_purchases.role_id',
    // The name of the act, not who it was with.
    'social_actions.action',
    'spins.reels',
  ];

  it('never appear: no ID of theirs, and no text but the listed columns', async () => {
    // One row per user column with only that column holding the user, and one row without them.
    for (const column of userColumns) seedRow(db, tableOf(column), [column]);
    for (const table of new Set(userColumns.map(tableOf))) {
      // One pot per server.
      if (table.name !== 'pots') seedRow(db, table, []);
    }

    const text = textOf(await buildExport(db, me, 0));

    expect(text).not.toContain('someone-else');
    const leaked = [...text.matchAll(/leak:(\w+\.\w+)/g)].map((match) => match[1]);
    expect(
      [...new Set(leaked)].sort(),
      'the file shows a text column this test does not know: only add one that holds the own words of the user, an ID of their own message or channel, or what they bought',
    ).toEqual(shown);
  });

  it('do not lend their giveaway text to the sponsor', async () => {
    seedRow(db, tableOf('giveaways.host_id'), ['giveaways.sponsor_id']);
    const file = await buildExport(db, me, 0);
    expect(parse(file).servers[0]?.giveawaysSponsored).toHaveLength(1);
    expect(textOf(file)).not.toContain('leak:');
  });

  it('keep the words of the message a question replied to', async () => {
    seedRow(db, tableOf('ai_chat_turns.user_id'), ['ai_chat_turns.user_id'], {
      question: '[replying to Pedro: "my "] address"] is this true?',
    });
    const text = textOf(await buildExport(db, me, 0));
    expect(text).toContain('"is this true?"');
    expect(text).not.toMatch(/Pedro|address/);
  });

  it('keep their close reason; the user keeps their own', async () => {
    const table = tableOf('tickets.opener_id');
    seedRow(db, table, ['tickets.opener_id'], { close_reason: 'staff words' });
    seedRow(db, table, ['tickets.opener_id', 'tickets.closed_by'], { close_reason: 'my words' });
    const text = textOf(await buildExport(db, me, 0));
    expect(text).toContain('my words');
    expect(text).not.toContain('staff words');
  });
});

describe('moderation', () => {
  const cases = tableOf('moderation_cases.target_id');
  const mine = ['moderation_cases.target_id'];

  it('gives the case without its reason or moderator, and never an internal note', async () => {
    seedRow(db, cases, mine, { id: 7, action: 'timeout', created_at: 1000, expires_at: 61_000 });
    seedRow(db, cases, mine, { id: 8, action: 'note' });
    const [server] = parse(await buildExport(db, me, 0)).servers;
    expect(server?.moderationCases).toEqual([
      expect.objectContaining({ number: 7, action: 'timeout', durationMs: 60_000 }),
    ]);
    expect(JSON.stringify(server)).not.toMatch(/leak|someone-else|note/);
  });

  it('does not name a server that only holds a note or protection records', async () => {
    seedRow(db, cases, mine, { action: 'note' });
    for (const column of Object.keys(notExported)) seedRow(db, tableOf(column), [column]);
    const file = await buildExport(db, me, 0);
    expect(parse(file).servers).toEqual([]);
    expect(textOf(file)).not.toContain(guildId);
  });
});

describe('size', () => {
  const spins = tableOf('spins.user_id');
  const rolls = tableOf('rolls.user_id');

  function seedMany(table: typeof spins, rows: number, extra: Record<string, unknown> = {}) {
    db.transaction(() => {
      for (let id = 1; id <= rows; id++) {
        seedRow(db, table, [`${table.name}.user_id`], { id, created_at: id, ...extra });
      }
    });
  }

  it('gives every row once across pages, newest first', async () => {
    const rows = privacyExport.pageRows * 2 + 1;
    seedMany(spins, rows);
    // One time for all of them: the page boundary falls between rows of the same moment.
    seedMany(rolls, rows, { created_at: 5 });
    const file = parse(await buildExport(db, me, 0));
    expect(file.leftOut).toEqual([]);
    const newestFirst = Array.from({ length: rows }, (_, index) => rows - index);
    for (const list of ['spins', 'diceRolls']) {
      const entries = file.histories.find((history) => history.list === list)?.entries;
      expect(entries?.map((entry) => entry.number)).toEqual(newestFirst);
    }
  });

  it('drops the oldest entries of the long list, keeps the short one, and says so', async () => {
    seedMany(spins, 3_000);
    seedMany(rolls, 20);
    const file = await buildExport(db, me, 0, { ...privacyExport, maxTextBytes: 100_000 });
    const parsed = parse(file);
    expect(file.truncated).toBe(true);
    expect(textOf(file).length).toBeLessThan(101_000);
    const entries = (list: string) =>
      parsed.histories.find((history) => history.list === list)?.entries ?? [];
    expect(entries('diceRolls')).toHaveLength(20);
    expect(entries('spins')[0]?.number).toBe(3_000);
    expect(entries('spins').length).toBeGreaterThan(300);
    expect(parsed.leftOut).toEqual([
      { serverId: guildId, list: 'spins', kept: entries('spins').length, total: 3_000 },
    ]);
  });

  it('compresses a file too large to send as it is, and stays under the limit', async () => {
    seedMany(spins, 6_000);
    const whole = await buildExport(db, me, 0, { ...privacyExport, maxFileBytes: 400_000 });
    expect(whole.name).toBe('tincazz-data.json.gz');
    expect(whole.truncated).toBe(false);
    expect(parse(whole).histories[0]?.entries).toHaveLength(6_000);

    // Compressed it does not fit either: it stops, within the slack `maxFileBytes` leaves.
    const cut = await buildExport(db, me, 0, { ...privacyExport, maxFileBytes: 20_000 });
    expect(cut.truncated).toBe(true);
    expect(cut.data.length).toBeLessThan(80_000);
    expect(parse(cut).leftOut).toHaveLength(1);
  });

  it('leaves the event loop free between pages', async () => {
    seedMany(spins, 5_000);
    let turns = 0;
    let building = true;
    const tick = () => {
      turns++;
      if (building) setImmediate(tick);
    };
    setImmediate(tick);
    await buildExport(db, me, 0);
    building = false;
    expect(turns).toBeGreaterThan(5_000 / privacyExport.pageRows);
  });
});

describe('queries', () => {
  const plan = (query: string, params: unknown[]) =>
    (db.$client.prepare(`explain query plan ${query}`).all(...params) as { detail: string }[]).map(
      (row) => row.detail,
    );

  it("reads the large tables through the user's own index, on every page", () => {
    const large = ['ledger', 'spins', 'rolls', 'flips', 'giveaway_entries', 'moderation_cases'];
    const queries: { query: string; params: unknown[] }[] = [];
    const logged = drizzle({
      client: db.$client,
      schema,
      logger: { logQuery: (query, params) => queries.push({ query, params }) },
    });
    for (const section of sections) {
      const column = section.columns[0] ?? '';
      if (!large.includes(column.split('.')[0] ?? '')) continue;
      db.transaction(() => {
        for (let n = 0; n <= privacyExport.pageRows; n++) seedRow(db, tableOf(column), [column]);
      });
      queries.length = 0;
      expect([...section.pages({ db: logged, userId: me, guildId })].length).toBeGreaterThan(0);
      for (const { query, params } of queries) {
        const steps = plan(query, params);
        // A member has few entries, so sorting them is cheaper than reading the server's.
        if (column === 'giveaway_entries.user_id') steps.length = 1;
        expect(steps, section.name).toHaveLength(1);
        expect(steps[0], section.name).toMatch(/^SEARCH .*guild_id=\? AND \w+_id=\?/);
      }
    }
  });

  it('finds the servers without reading a table whole', () => {
    for (const { columns } of [...serverSections, ...historySections]) {
      for (const column of columns) {
        const steps = plan(serversQuery(column), [me]);
        const scans = steps.filter((step) => step.startsWith('SCAN') && step !== 'SCAN server');
        expect(scans, column).toEqual([]);
      }
    }
  });
});
