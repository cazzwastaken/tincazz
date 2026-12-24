import { getTableName } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from './index.js';

export interface RowChangeWatch {
  /** Names the SQL function and triggers: letters, digits and `_`. */
  name: string;
  table: SQLiteTable;
  /** The columns of the changed row handed to `listener`, in order. */
  keys: readonly SQLiteColumn[];
  /** Only updates that set one of these columns are reported; omitted: every update. */
  updateOf?: readonly SQLiteColumn[];
  /** Inserts are reported unless this is false. */
  inserts?: boolean;
}

/**
 * Calls `listener` with the key columns of every row of `table` this connection inserts, updates
 * or deletes, whoever wrote it (a store function, a transaction, raw SQL), through TEMP triggers
 * that live as long as the connection. This is what lets an in-memory copy of a table be dropped
 * on every write without each writer having to remember to.
 *
 * The listener runs inside the write, before it commits and also when it later rolls back: only
 * ever drop cached values in it, never store one, and never touch the database. Install it outside
 * a transaction (a rollback would remove the triggers).
 */
export function watchRowChanges(
  db: Db,
  watch: RowChangeWatch,
  listener: (...keys: string[]) => void,
): void {
  const client = db.$client;
  if (client.inTransaction) {
    throw new Error(`watchRowChanges(${watch.name}): called inside a transaction`);
  }
  // Each watch gets a function and triggers of its own, so a second one under the same name (the
  // same module loaded twice, as Vitest and Sapphire's loader do) adds to the first, not replaces.
  const taken = client
    .prepare("SELECT 1 FROM sqlite_temp_master WHERE type = 'trigger' AND name = ?")
    .pluck();
  let fn = `tincazz_${watch.name}_changed`;
  for (let copy = 2; taken.get(`${fn}_delete`); copy += 1) {
    fn = `tincazz_${watch.name}_changed_${copy}`;
  }
  client.function(fn, { varargs: true }, (...keys: unknown[]) => {
    listener(...keys.map(String));
    return 0;
  });
  const table = `main.${quote(getTableName(watch.table))}`;
  const call = (row: 'NEW' | 'OLD') =>
    `BEGIN SELECT ${fn}(${watch.keys.map((key) => `${row}.${quote(key.name)}`).join(', ')}); END`;
  const updateOf = watch.updateOf?.length
    ? ` OF ${watch.updateOf.map((column) => quote(column.name)).join(', ')}`
    : '';
  const triggers = [
    ...(watch.inserts === false ? [] : [`insert AFTER INSERT ON ${table} ${call('NEW')}`]),
    `update AFTER UPDATE${updateOf} ON ${table} ${call('NEW')}`,
    // A changed key leaves the old row's copy behind as well.
    `rekey AFTER UPDATE ON ${table} WHEN ${watch.keys
      .map((key) => `OLD.${quote(key.name)} IS NOT NEW.${quote(key.name)}`)
      .join(' OR ')} ${call('OLD')}`,
    `delete AFTER DELETE ON ${table} ${call('OLD')}`,
  ];
  for (const trigger of triggers) {
    client.exec(`CREATE TEMP TRIGGER ${fn}_${trigger}`);
  }
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}
