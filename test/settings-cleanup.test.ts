import { container } from '@sapphire/framework';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ChannelCleanup,
  type ChannelFollowUp,
  channelCleanups,
  channelFollowUps,
  type RoleCleanup,
  roleCleanups,
} from '../src/features/settings/cleanup.js';
import { testDatabase } from './support/db.js';

// Cleanups that log for themselves (tickets) would otherwise reach for a Discord client.
vi.mock('../src/features/logs/send.js', async (original) => ({
  ...(await original<typeof import('../src/features/logs/send.js')>()),
  logConfig: vi.fn(async () => undefined),
}));

/**
 * Columns that hold a channel or role ID and are deliberately not cleared when it is deleted.
 * Adding one here is a decision: say what handles the stale ID instead.
 */
const notCleared: Record<string, string> = {
  // The Hall of Fame runner drops the entries of a deleted source, parent or hall channel itself,
  // from the raw delete event (`halloffame/runner.ts`).
  'hall_of_fame_entries.channel_id': 'hall runner',
  'hall_of_fame_entries.parent_channel_id': 'hall runner',
  'hall_of_fame_entries.hall_channel_id': 'hall runner',
  // Short-lived rows; the expiry sweep drops a challenge whose channel or message is unknown.
  'pending_coinflip_challenges.channel_id': 'expiry sweep',
  // One giveaway's own state, not a setting: the runner ends or announces around a channel or
  // role that is gone when it next acts, and the card keeps naming what was asked for.
  'giveaways.channel_id': 'giveaway runner',
  'giveaways.ping_role_id': 'giveaway runner',
  'giveaways.winner_role_id': 'giveaway runner',
  'giveaway_roles.role_id': 'giveaway runner',
  // History: imported Dyno cases stay tied to the channel they were read from.
  'moderation_cases.import_channel_id': 'history',
  // What `/antinuke restore` gives back; it reports a role deleted since as skipped.
  'antinuke_quarantine_roles.role_id': 'restore skips it',
  // The card of an appeal; an open appeal is posted again when its user presses Appeal.
  'moderation_appeals.channel_id': 'reposted on demand',
  // Conversation memory, pruned by age. `parent_id` is a message ID, not a channel.
  'ai_chat_turns.channel_id': 'pruned by age',
  'ai_chat_turns.parent_id': 'a message ID',
  // A reminder whose channel is gone is delivered by DM instead (`reminders/deliver.ts`).
  'reminders.channel_id': 'falls back to DM',
};

/** Columns whose row is settled while the ID stays for the record. */
const settledNotCleared = new Set([
  // The ticket is closed; its channel ID stays in the closed ticket's history.
  'tickets.channel_id',
]);

const channelColumn = /(^|_)channel_id$|^parent_id$/;
const roleColumn = /(^|_)role_id$/;

type Column = { name: string; type: string; notnull: number; pk: number };

function tables(): string[] {
  return container.db.$client
    .prepare(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite\\_%' escape '\\' and name not like '\\_\\_%' escape '\\'",
    )
    .pluck()
    .all() as string[];
}

const columnsOf = (table: string) =>
  container.db.$client.prepare(`pragma table_info("${table}")`).all() as Column[];

/** Every `table.column` in the schema whose name says it stores a channel (or role) ID. */
function schemaColumns(pattern: RegExp): string[] {
  return tables().flatMap((table) =>
    columnsOf(table)
      .filter((column) => pattern.test(column.name))
      .map((column) => `${table}.${column.name}`),
  );
}

const declared = (cleanups: readonly (ChannelCleanup | ChannelFollowUp | RoleCleanup)[]) =>
  cleanups.flatMap((cleanup) => cleanup.columns);

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
});

describe('the cleanup registry covers the schema', () => {
  it('names only columns that exist', () => {
    const existing = new Set(
      tables().flatMap((table) => columnsOf(table).map((column) => `${table}.${column.name}`)),
    );
    for (const column of [
      ...declared(channelCleanups),
      ...declared(channelFollowUps),
      ...declared(roleCleanups),
      ...Object.keys(notCleared),
      ...settledNotCleared,
    ]) {
      expect(existing.has(column), `${column} is not a column of the schema`).toBe(true);
    }
  });

  it('has a cleanup, or a stated reason, for every channel ID column', () => {
    const covered = new Set([...declared(channelCleanups), ...declared(channelFollowUps)]);
    const columns = schemaColumns(channelColumn);
    expect(columns.length).toBeGreaterThan(15);
    for (const column of columns) {
      expect(
        covered.has(column) !== column in notCleared,
        `${column} stores a channel ID: clear it in a cleanup of features/settings/cleanup.ts, or say in notCleared why not (never both)`,
      ).toBe(true);
    }
  });

  it('has a cleanup, or a stated reason, for every role ID column', () => {
    const covered = new Set(declared(roleCleanups));
    const columns = schemaColumns(roleColumn);
    expect(columns.length).toBeGreaterThan(8);
    for (const column of columns) {
      expect(
        covered.has(column) !== column in notCleared,
        `${column} stores a role ID: clear it in a cleanup of features/settings/cleanup.ts, or say in notCleared why not (never both)`,
      ).toBe(true);
    }
  });
});

describe('the cleanups clear what they name', () => {
  const guildId = 'g';

  /** One row per table that has one of `columns`, each of them holding `id`. */
  function seed(columns: readonly string[], id: string) {
    const sqlite = container.db.$client;
    let n = 0;
    for (const table of new Set(columns.map((column) => column.split('.')[0] as string))) {
      const all = columnsOf(table);
      const values = all.map((column) => {
        if (column.name === 'guild_id') return guildId;
        if (columns.includes(`${table}.${column.name}`)) return id;
        n++;
        if (column.type.toUpperCase().startsWith('INT')) return n;
        // Left null where the schema allows, so no cleanup has to read a made-up value.
        return column.notnull || column.pk ? `${column.name}-${n}` : null;
      });
      try {
        sqlite
          .prepare(
            `insert into "${table}" (${all.map((c) => `"${c.name}"`).join(', ')}) values (${all.map(() => '?').join(', ')})`,
          )
          .run(...values);
      } catch (error) {
        throw new Error(`could not seed ${table}: ${String(error)}`);
      }
    }
  }

  const holding = (column: string, id: string) => {
    const [table, name] = column.split('.') as [string, string];
    return container.db.$client
      .prepare(`select count(*) from "${table}" where "${name}" = ?`)
      .pluck()
      .get(id) as number;
  };

  it('removes a deleted channel from every column a channel cleanup names', () => {
    const columns = [...new Set([...declared(channelCleanups), ...declared(channelFollowUps)])];
    seed(columns, 'gone');
    for (const column of columns) expect(holding(column, 'gone'), column).toBe(1);

    const deleted = { id: 'gone', guildId, hasThreads: false };
    const notices = container.db.transaction((tx) =>
      channelCleanups.flatMap((cleanup) => cleanup.run(tx, deleted, 1)),
    );
    for (const followUp of channelFollowUps) followUp.run(container.db, deleted, 1);

    for (const column of columns) {
      if (settledNotCleared.has(column)) continue;
      expect(holding(column, 'gone'), `${column} still holds the deleted channel`).toBe(0);
    }
    expect(
      container.db.$client
        .prepare("select count(*) from tickets where channel_id = 'gone' and status = 'open'")
        .pluck()
        .get(),
    ).toBe(0);
    expect(notices.length).toBeGreaterThan(5);
  });

  it('removes a deleted role from every column a role cleanup names', () => {
    const columns = [...new Set(declared(roleCleanups))];
    seed(columns, 'gone');
    // The blocklist holds users and roles; only a role row is a role.
    container.db.$client.prepare("update giveaway_blocks set kind = 'role'").run();
    // An auto-role row needs a real target to be found.
    container.db.$client.prepare("update guild_auto_roles set target = 'member'").run();
    for (const column of columns) expect(holding(column, 'gone'), column).toBe(1);

    const notices = roleCleanups.flatMap((cleanup) =>
      cleanup.run(container.db, { id: 'gone', guildId }, 1),
    );

    for (const column of columns) {
      expect(holding(column, 'gone'), `${column} still holds the deleted role`).toBe(0);
    }
    expect(notices.length).toBeGreaterThan(5);
  });
});
