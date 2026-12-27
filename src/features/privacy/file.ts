import { createGzip } from 'node:zlib';
import { sql } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { type ExportLimits, privacyExport } from './config.js';
import {
  historySections,
  personalSections,
  type Scope,
  type Section,
  serverSections,
  withheldText,
} from './sections.js';

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

export interface ExportFile {
  name: string;
  data: Buffer;
  /** Whether older entries were left out to keep the file small enough to send. */
  truncated: boolean;
}

/** A list that did not fit: its newest `kept` entries are in the file. */
interface LeftOut {
  serverId?: string;
  list: string;
  kept: number;
  total?: number;
}

/**
 * Collects the file twice while it is written: as it is, until it is too large to send, and
 * compressed. So neither the size nor the memory depends on how much there is to write.
 */
class ExportWriter {
  private readonly gzip = createGzip();
  private readonly packed: Buffer[] = [];
  private packedBytes = 0;
  private plain: Buffer[] | undefined = [];
  private textBytes = 0;

  private readonly limits: ExportLimits;

  public constructor(limits: ExportLimits) {
    this.limits = limits;
    this.gzip.on('data', (chunk: Buffer) => {
      this.packed.push(chunk);
      this.packedBytes += chunk.length;
    });
    // `write` and `finish` reject with it; without a listener it would end the process.
    this.gzip.on('error', () => undefined);
  }

  /** Bytes of JSON that may still be written. */
  public get room(): number {
    if (this.packedBytes >= this.limits.maxFileBytes) return 0;
    return Math.max(0, this.limits.maxTextBytes - this.textBytes);
  }

  /** Resolves once the text is compressed, off the main thread. */
  public async write(text: string): Promise<void> {
    const chunk = Buffer.from(text);
    this.textBytes += chunk.length;
    if (this.textBytes > this.limits.maxFileBytes) this.plain = undefined;
    this.plain?.push(chunk);
    await new Promise<void>((resolve, reject) => {
      this.gzip.write(chunk, (error) => (error ? reject(error) : resolve()));
    });
  }

  /** The plain file when it can be sent: a phone opens it, and not a compressed one. */
  public async finish(): Promise<{ data: Buffer; compressed: boolean }> {
    if (this.plain) return { data: Buffer.concat(this.plain), compressed: false };
    await new Promise<void>((resolve, reject) => {
      this.gzip.once('error', reject).once('end', resolve).end();
    });
    return { data: Buffer.concat(this.packed), compressed: true };
  }

  public close(): void {
    this.gzip.destroy();
  }
}

/** Writes a section's entries as `[...]` within `budget` bytes; an entry is never cut in half. */
async function writeList(
  writer: ExportWriter,
  section: Section,
  scope: Scope,
  budget: number,
): Promise<{ kept: number; complete: boolean }> {
  let left = Math.min(budget, writer.room);
  let kept = 0;
  await writer.write('[');
  for (const page of section.pages(scope)) {
    let text = '';
    let fits = true;
    for (const entry of page) {
      const line = `${kept === 0 ? '' : ','}\n${JSON.stringify(entry)}`;
      left -= Buffer.byteLength(line);
      if (left < 0) {
        fits = false;
        break;
      }
      text += line;
      kept++;
    }
    await writer.write(text);
    await yieldToEventLoop();
    if (!fits || writer.room === 0) {
      await writer.write(']');
      return { kept, complete: false };
    }
  }
  await writer.write(']');
  return { kept, complete: true };
}

/** The servers that hold something the server sections or histories would look up, by ID. */
async function serversWith(db: Db, userId: string): Promise<string[]> {
  const found = new Set<string>();
  for (const { columns } of [...serverSections, ...historySections]) {
    for (const column of columns) {
      for (const { id } of db.$client
        .prepare<[string], { id: string }>(serversQuery(column))
        .all(userId)) {
        found.add(id);
      }
      await yieldToEventLoop();
    }
  }
  return [...found].sort();
}

/**
 * The servers where `column` holds one user. No index leads with the user, and a `select distinct`
 * would read a whole history table: this seeks from one server to the next instead, then asks each
 * server's own index.
 */
export function serversQuery(column: string): string {
  const [table, name] = column.split('.');
  return `
    with recursive server(id) as (
      select min(guild_id) from ${table}
      union all
      select (select min(guild_id) from ${table} where guild_id > server.id)
      from server where server.id is not null
    )
    select id from server
    where id is not null
      and exists (select 1 from ${table} where guild_id = server.id and ${name} = ?)`;
}

const readme = {
  about:
    'What the Discord bot Tincazz stores about you, in every server it is or was in. Only you were sent this file.',
  reading:
    'Times are UTC. Lists are newest first. `servers` and `histories` say which server by its ID. A server or list with nothing about you is not listed. null means not set.',
  moment:
    'The file is read bit by bit while the bot keeps running, so something that happened meanwhile may be missing.',
  sections: Object.fromEntries(
    [...personalSections, ...serverSections, ...historySections].map((section) => [
      section.name,
      section.about,
    ]),
  ),
  withheld: withheldText,
  elsewhere:
    "Not stored in the bot's database, so not here: messages it keeps in memory for a short time, what it posted in Discord (log channels, ticket transcripts), its technical logs, and backups.",
  leftOut:
    'The lists at the end of the file name what did not fit, with how many of the newest entries are here.',
  more: 'What is stored, for how long, and how to have it deleted: https://github.com/cazzwastaken/tincazz/blob/main/docs/privacy.md',
};

/**
 * Everything stored about `userId`, as one JSON file. It is read in pages with the event loop free
 * in between. The small sections come first; the histories, smallest first, share the room left,
 * each losing its oldest entries when its share is full.
 */
export async function buildExport(
  db: Db,
  userId: string,
  now: number,
  limits: ExportLimits = privacyExport,
): Promise<ExportFile> {
  const writer = new ExportWriter(limits);
  const leftOut: LeftOut[] = [];
  try {
    const head = JSON.stringify({ readme, created: new Date(now).toISOString(), userId });
    await writer.write(head.slice(0, -1));

    for (const section of personalSections) {
      await writer.write(`,\n"${section.name}":`);
      const { kept, complete } = await writeList(
        writer,
        section,
        { db, userId, guildId: '' },
        writer.room,
      );
      if (!complete) leftOut.push({ list: section.name, kept });
    }

    const servers = await serversWith(db, userId);
    await writer.write(',\n"servers":[');
    let first = true;
    for (const guildId of servers) {
      // Named only once something in it is written: a server that holds nothing but withheld
      // records must not show up.
      let named = false;
      for (const section of serverSections) {
        const scope = { db, userId, guildId };
        const [start] = section.pages(scope);
        if (!start) continue;
        await writer.write(
          `${named ? '' : `${first ? '' : ','}\n{"serverId":"${guildId}"`},\n"${section.name}":`,
        );
        named = true;
        first = false;
        if (section.single) {
          await writer.write(JSON.stringify(start[0]));
          continue;
        }
        const { kept, complete } = await writeList(writer, section, scope, writer.room);
        if (!complete) leftOut.push({ serverId: guildId, list: section.name, kept });
      }
      if (named) await writer.write('}');
      await yieldToEventLoop();
    }

    const histories: { section: Section; scope: Scope; total: number }[] = [];
    for (const guildId of servers) {
      const scope = { db, userId, guildId };
      for (const section of historySections) {
        const total = countRows(scope, section);
        if (total > 0) histories.push({ section, scope, total });
      }
      await yieldToEventLoop();
    }
    // Smallest first, so what a short list does not need goes to the long ones.
    histories.sort((a, b) => a.total - b.total);
    await writer.write('],\n"histories":[');
    for (const [index, { section, scope, total }] of histories.entries()) {
      const { guildId } = scope;
      await writer.write(
        `${index === 0 ? '' : ','}\n{"serverId":"${guildId}","list":"${section.name}","entries":`,
      );
      const share = Math.floor(writer.room / (histories.length - index));
      const { kept, complete } = await writeList(writer, section, scope, share);
      await writer.write('}');
      if (!complete && kept < total) {
        leftOut.push({ serverId: guildId, list: section.name, kept, total });
      }
    }
    await writer.write(`],\n"leftOut":${JSON.stringify(leftOut)}}\n`);

    const { data, compressed } = await writer.finish();
    return {
      name: `tincazz-data.json${compressed ? '.gz' : ''}`,
      data,
      truncated: leftOut.length > 0,
    };
  } finally {
    writer.close();
  }
}

function countRows({ db, guildId, userId }: Scope, { columns: [column = ''] }: Section): number {
  const [table = '', name = ''] = column.split('.');
  return (
    db.get<{ total: number }>(
      sql`select count(*) as total from ${sql.identifier(table)} where guild_id = ${guildId} and ${sql.identifier(name)} = ${userId}`,
    )?.total ?? 0
  );
}
