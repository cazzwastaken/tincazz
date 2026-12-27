import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The repo's own migrations. */
export const realMigrations = join(import.meta.dirname, '..', '..', 'drizzle');

export interface Journal {
  entries: { idx: number; when: number; tag: string }[];
}

export function readJournal(folder = realMigrations): Journal {
  return JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as Journal;
}

/**
 * Copies the oldest migrations of `source` into `target`, an older release's schema, and returns
 * `target`. `until` is how many, or the tag of the first one to leave out.
 */
export function copyMigrations(
  target: string,
  until: number | string,
  source = realMigrations,
): string {
  const journal = readJournal(source);
  const count =
    typeof until === 'number' ? until : journal.entries.findIndex(({ tag }) => tag === until);
  if (count < 0) throw new Error(`No migration is called ${until}`);
  const entries = journal.entries.slice(0, count);
  mkdirSync(join(target, 'meta'), { recursive: true });
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) cpSync(join(source, `${tag}.sql`), join(target, `${tag}.sql`));
  return target;
}
