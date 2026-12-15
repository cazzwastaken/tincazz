import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { configureConnection, type Db, openDatabase } from '../../src/db/index.js';
import * as schema from '../../src/db/schema.js';

let template: Buffer | undefined;

/**
 * The migrated database `openDatabase` would give, as bytes: migrated once per test file and
 * copied after that. Applying every migration costs tens of milliseconds, many times that on a
 * loaded machine, which is what timed tests and hooks out when a test or fuzz run opened its own.
 */
export function migratedImage(): Buffer {
  template ??= openDatabase(':memory:').$client.serialize();
  return template;
}

/** A fresh in-memory database, the same as `openDatabase(':memory:')` gives, without migrating. */
export function testDatabase(): Db {
  const client = new Database(migratedImage());
  configureConnection(client);
  return drizzle({ client, schema });
}
