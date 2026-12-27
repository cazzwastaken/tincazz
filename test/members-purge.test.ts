import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { purgeWallet } from '../src/features/economy/prune.js';
import { purgeMemberActions } from '../src/features/social/index.js';
import { testDatabase } from './support/db.js';

/**
 * Columns naming a member that the purge of a departed member (`purgeWallet` and
 * `purgeMemberActions`, 30 days after leaving) leaves alone. Adding one here is a decision: say
 * what the row is kept for or what else deletes it, and keep docs/privacy.md true.
 */
const notPurged: Record<string, string> = {
  // On another member's coin row: the staff member who granted or took the coins. It goes with that
  // row, after a year (`economy/retention.ts`) or when the other member is purged.
  'ledger.actor_id': "part of another member's history",
  // Records docs/privacy.md says stay until the server's data is deleted.
  'hall_of_fame_entries.author_id': 'Hall of Fame record',
  'giveaways.host_id': 'giveaway record',
  'giveaways.sponsor_id': 'giveaway record',
  'giveaway_winners.user_id': 'giveaway record; a reroll must not draw them again',
  'moderation_cases.actor_id': 'moderation record',
  'moderation_cases.target_id': 'moderation record; leaving must not clear it',
  'moderation_appeals.user_id': 'moderation record; one appeal per ban',
  'moderation_appeals.decided_by': 'moderation record',
  'tickets.opener_id': 'ticket record',
  'tickets.claimed_by': 'ticket record',
  'tickets.closed_by': 'ticket record',
  'ticket_panels.created_by': 'staff who made the panel; goes with the panel',
  // Staff configuration, kept until staff change it. Leaving must not lift a block.
  'giveaway_blocks.target_id': 'server setting',
  'antinuke_trusted.user_id': 'server setting',
  // Until lifted or restored: the member is banned or quarantined, often because they left.
  'moderation_temp_bans.user_id': 'deleted when the ban ends',
  'antinuke_quarantines.user_id': 'deleted by /antinuke restore',
  'antinuke_quarantine_roles.user_id': 'deleted by /antinuke restore',
  // Deleted sooner, or on their own schedule, by something else.
  'giveaway_entries.user_id': 'leaving drops open entries; the rest go 30 days after the end',
  'pending_screenings.user_id': 'forgotten when the member leaves (member-leave.ts, hourly job)',
  'pending_coinflip_challenges.challenger_id': 'deleted once its card is closed',
  'pending_coinflip_challenges.opponent_id': 'deleted once its card is closed',
  'ai_chat_turns.user_id': 'pruned after 6 hours',
  // The member's own, still wanted after leaving: a channel reminder then arrives by DM or fails.
  'reminders.user_id': "the member's own; pruned 7 days after delivery",
};

/** Text IDs that name something other than a person. Any other `_id` or `_by` counts as a member. */
const notAMember =
  /(^|_)(guild|channel|role|message|creation|interaction|parent|reply|question)_id$/;

/** The winner of a flip is always one of its two players, which is what the purge goes by. */
const sameMember: Record<string, string> = { 'flips.winner_id': 'challenger_id' };

type Column = { name: string; type: string };

let db: Db;
beforeEach(() => {
  db = testDatabase();
});

const columnsOf = (table: string) =>
  db.$client.prepare(`pragma table_info("${table}")`).all() as Column[];

/** Every table with a `guild_id`. */
function guildTables(): string[] {
  const tables = db.$client
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite%'")
    .pluck()
    .all() as string[];
  return tables.filter((table) => columnsOf(table).some(({ name }) => name === 'guild_id'));
}

const memberColumns = (table: string) =>
  columnsOf(table)
    .filter(
      ({ name, type }) =>
        type.toUpperCase() === 'TEXT' && /_(id|by)$/.test(name) && !notAMember.test(name),
    )
    .map(({ name }) => name);

/** Rows of `table` in a server that name `user` in `column`. */
const naming = (table: string, column: string, guild: string, user: string) =>
  db.$client
    .prepare(`select count(*) from "${table}" where guild_id = ? and "${column}" = ?`)
    .pluck()
    .get(guild, user) as number;

/**
 * For every member column one row per server and member that names the member there and somebody
 * else in the table's other member columns, so each column is purged on its own account.
 */
function seed(): void {
  let n = 0;
  for (const table of guildTables()) {
    const columns = columnsOf(table);
    const people = memberColumns(table);
    // `pots` has one row per server, so only one member can be on it.
    const users = table === 'pots' ? ['gone'] : ['gone', 'stays'];
    const insert = db.$client.prepare(
      `insert into "${table}" (${columns.map((c) => `"${c.name}"`).join(', ')}) values (${columns.map(() => '?').join(', ')})`,
    );
    for (const guild of ['left', 'other']) {
      for (const user of users) {
        for (const person of people) {
          n++;
          const row = n;
          try {
            insert.run(
              ...columns.map(({ name, type }) => {
                if (name === 'guild_id') return guild;
                if (name === person || name === sameMember[`${table}.${person}`]) return user;
                return type.toUpperCase().startsWith('INT') ? row : `${name}-${row}`;
              }),
            );
          } catch (error) {
            throw new Error(`could not seed ${table}: ${String(error)}`);
          }
        }
      }
    }
  }
}

describe('the purge of a departed member', () => {
  it('names only member columns that exist among those it leaves', () => {
    const existing = guildTables().flatMap((table) =>
      memberColumns(table).map((column) => `${table}.${column}`),
    );
    expect(Object.keys(notPurged).filter((column) => !existing.includes(column))).toEqual([]);
  });

  it('deletes the member from every column, or has a stated reason not to', () => {
    seed();
    const all = guildTables().flatMap((table) =>
      memberColumns(table).map((column) => ({ table, column, name: `${table}.${column}` })),
    );
    expect(all.length).toBeGreaterThan(30);
    for (const { table, column, name } of all) {
      expect(naming(table, column, 'left', 'gone'), `${name} was not seeded`).toBeGreaterThan(0);
    }
    /** What the others have: the same member elsewhere, and everybody else here. */
    const others = () =>
      Object.fromEntries(
        all.flatMap(({ table, column, name }) => [
          [`${name} in another server`, naming(table, column, 'other', 'gone')],
          [`${name} of another member`, naming(table, column, 'left', 'stays')],
        ]),
      );
    const before = others();

    db.transaction((tx) => {
      purgeWallet(tx, 'left', 'gone', 1);
      purgeMemberActions(tx, 'left', 'gone');
    });

    const kept = all.filter(({ table, column }) => naming(table, column, 'left', 'gone') > 0);
    expect(
      kept.map(({ name }) => name).filter((name) => !(name in notPurged)),
      "These columns still name a member 30 days after they left. Delete the rows in purgeWallet (features/economy/prune.ts) or purgeMemberActions (features/social/counts.ts), or say in notPurged why they stay and check docs/privacy.md. A column that holds no member's ID belongs in notAMember.",
    ).toEqual([]);
    expect(
      Object.keys(notPurged).filter((name) => !kept.some((column) => column.name === name)),
      'The purge does delete these: take them out of notPurged.',
    ).toEqual([]);

    expect(others(), 'the purge deleted rows of somebody else').toEqual(before);
  });
});
