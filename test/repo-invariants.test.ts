import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

/** Every file under `dir` (relative to the repo root), skipping dot folders and node_modules. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

const srcFiles = walk('src');
const testFiles = walk('test');
/** Every nested guide: the ones under `src/`, and the tests' own. */
const nestedGuides = [...srcFiles, ...testFiles].filter((file) => file.endsWith('/AGENTS.md'));
const stripComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('repo invariants', () => {
  it('reads process.env only in the entry points', () => {
    const allowed = new Set(['src/index.ts', 'src/healthcheck.ts']);
    const offenders = srcFiles.filter(
      (file) =>
        file.endsWith('.ts') &&
        !allowed.has(file) &&
        /\bprocess\.env\b/.test(stripComments(read(file))),
    );
    expect(
      offenders,
      'Read configuration only through parseEnv (src/config/env.ts): add the variable to the zod schema and .env.example, then pass it in. Do not read process.env elsewhere.',
    ).toEqual([]);
  });

  it('keeps the env schema and .env.example in step', () => {
    const schema = read('src/config/env.ts');
    const block = schema.slice(schema.indexOf('z.object({'), schema.indexOf('\n});'));
    const schemaKeys = [...block.matchAll(/^ {2}([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]);
    const exampleKeys = [...read('.env.example').matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(
      (m) => m[1],
    );
    expect(
      schemaKeys.length,
      'could not find the env schema keys in src/config/env.ts',
    ).toBeGreaterThan(0);
    const msg =
      'Every key of the zod schema in src/config/env.ts needs a line in .env.example, and every .env.example key a schema entry.';
    expect(
      schemaKeys.filter((k) => !exampleKeys.includes(k)),
      msg,
    ).toEqual([]);
    expect(
      exampleKeys.filter((k) => !schemaKeys.includes(k)),
      msg,
    ).toEqual([]);
  });

  it('lists every src/features folder in the AGENTS.md layout', () => {
    const agents = read('AGENTS.md');
    const layout = agents.slice(agents.indexOf('## Layout'));
    const block = layout.slice(
      layout.indexOf('```'),
      layout.indexOf('```', layout.indexOf('```') + 3),
    );
    const lines = block.split('\n');
    const start = lines.findIndex((line) => /^ {2}features\/\s/.test(line));
    expect(start, 'could not find features/ in the Layout block of AGENTS.md').toBeGreaterThan(-1);
    const end = lines.findIndex((line, index) => index > start && /^ {2}\S/.test(line));
    // Each folder on its own line, right under features/: not a mention in another entry's text.
    const listed = new Set(
      lines
        .slice(start + 1, end === -1 ? undefined : end)
        .map((line) => /^ {4}([\w-]+)\/\s/.exec(line)?.[1])
        .filter((name) => name !== undefined),
    );
    const missing = readdirSync(join(root, 'src/features'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !listed.has(entry.name))
      .map((entry) => entry.name);
    expect(
      missing,
      'Add each new src/features/<name>/ folder to the Layout section of the root AGENTS.md.',
    ).toEqual([]);
  });

  it('pairs every nested AGENTS.md with a CLAUDE.md that imports it', () => {
    const nested = nestedGuides;
    expect(nested.length).toBeGreaterThan(0);
    expect(nested, 'test/AGENTS.md is the guide to writing tests').toContain('test/AGENTS.md');
    const bad = nested.filter((file) => {
      const sibling = join(root, dirname(file), 'CLAUDE.md');
      return !existsSync(sibling) || readFileSync(sibling, 'utf8').trim() !== '@AGENTS.md';
    });
    expect(
      bad,
      'Each nested AGENTS.md needs a sibling CLAUDE.md containing exactly "@AGENTS.md".',
    ).toEqual([]);
    const orphans = [...srcFiles, ...testFiles].filter(
      (file) => file.endsWith('/CLAUDE.md') && !nested.includes(`${dirname(file)}/AGENTS.md`),
    );
    expect(
      orphans,
      'A nested CLAUDE.md without a sibling AGENTS.md: add the AGENTS.md or remove it.',
    ).toEqual([]);
  });

  it('keeps every AGENTS.md small enough to read whole', () => {
    // Agents load these whole before working in a folder, so they stay rules and pointers.
    const tooBig = ['AGENTS.md', ...nestedGuides]
      .map((file) => ({
        file,
        bytes: statSync(join(root, file)).size,
        limit: file === 'AGENTS.md' ? 22_000 : 20_000,
      }))
      .filter(({ bytes, limit }) => bytes > limit)
      .map(({ file, bytes, limit }) => `${file}: ${bytes} bytes, limit ${limit}`);
    expect(
      tooBig,
      'Trim the file instead of raising the limit: keep rules and where to change things, move feature detail into the nested AGENTS.md or a topic file in docs/internals/ linked from it, and state each rule once.',
    ).toEqual([]);
  });

  it('only points at docs and nested AGENTS.md files that exist', () => {
    const missing: string[] = [];
    const docs = [
      'AGENTS.md',
      'README.md',
      'CONTRIBUTING.md',
      // Top-level guides and docs/internals; docs/superpowers is local scratch, not in git.
      ...['docs', 'docs/internals'].flatMap((dir) =>
        readdirSync(join(root, dir))
          .filter((name) => name.endsWith('.md'))
          .map((name) => `${dir}/${name}`),
      ),
      ...nestedGuides,
    ];
    for (const doc of docs) {
      const text = read(doc);
      const refs = new Set<string>();
      // A Markdown link is relative to its file; the backticked paths are from the repo root.
      for (const m of text.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
        const target = m[1] as string;
        if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) refs.add(join(dirname(doc), target));
      }
      for (const m of text.matchAll(/`(docs\/[\w./-]+\.md)`/g)) refs.add(m[1] as string);
      for (const m of text.matchAll(/((?:src|test)\/[\w./-]*AGENTS\.md)/g))
        refs.add(m[1] as string);
      for (const ref of refs) {
        if (!existsSync(resolve(root, ref))) missing.push(`${doc}: ${ref}`);
      }
    }
    expect(
      missing,
      'These paths are referenced but do not exist. Fix the link or create the file.',
    ).toEqual([]);
  });

  it('names only identifiers that exist in the developer guides', () => {
    // A backticked camelCase name (`settleStake`, `runAnimatedGame()`) in an AGENTS.md or in
    // docs/internals must be a word somewhere in the code, the tests or a config file: a guide
    // that names a renamed or removed function sends its reader looking for nothing.
    const code = [
      ...[...srcFiles, ...testFiles, ...walk('scripts')].filter((file) => !file.endsWith('.md')),
      'biome.json',
      'tsconfig.json',
      'pnpm-workspace.yaml',
    ]
      .map(read)
      .join('\n');
    const known = new Set(code.match(/[A-Za-z_$][\w$]*/g));
    const guides = [
      'AGENTS.md',
      ...nestedGuides,
      ...readdirSync(join(root, 'docs/internals'))
        .filter((name) => name.endsWith('.md'))
        .map((name) => `docs/internals/${name}`),
    ];
    const unknown = guides.flatMap((guide) =>
      [...read(guide).matchAll(/`([a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+)(?:\([^`\n]*\))?`/g)]
        .map((m) => m[1] as string)
        .filter((name) => !known.has(name))
        .map((name) => `${guide}: ${name}`),
    );
    expect(
      unknown,
      'These guides name an identifier that is nowhere in src/, test/ or the config files. It was renamed or removed: fix the guide.',
    ).toEqual([]);
  });

  it('keeps only loadable pieces in the auto-loaded folders', () => {
    const stray = ['commands', 'listeners', 'interaction-handlers', 'preconditions'].flatMap(
      (dir) =>
        walk(`src/${dir}`).filter(
          (file) => !file.endsWith('.ts') && !/\/(AGENTS|CLAUDE)\.md$/.test(file),
        ),
    );
    expect(
      stray,
      'Sapphire loads every file in these folders. Move non-piece files elsewhere (src/features/<name>/).',
    ).toEqual([]);
    const notPieces = ['commands', 'listeners', 'interaction-handlers', 'preconditions']
      .flatMap((dir) => walk(`src/${dir}`))
      .filter((file) => file.endsWith('.ts') && !/\bexport (default )?class\b/.test(read(file)));
    expect(
      notPieces,
      'Sapphire auto-loads every .ts here and rejects a file without a piece class export. Put helpers in src/features/<name>/.',
    ).toEqual([]);
  });

  it('opens test databases through testDatabase, not by migrating each one', () => {
    // Only what tests migrating itself, and the helper that migrates once to copy it.
    const allowed = new Set(['test/db.test.ts', 'test/support/db.ts']);
    const slow = testFiles.filter(
      (file) =>
        file.endsWith('.ts') &&
        !allowed.has(file) &&
        /\bopenDatabase\(\s*(['"`]):memory:\1/.test(stripComments(read(file))),
    );
    expect(
      slow,
      "openDatabase on ':memory:' runs every migration, about 30 ms a call. Use testDatabase() from test/support/db.ts instead: the same database, copied in about 2 ms. Keep openDatabase for a test that needs a file.",
    ).toEqual([]);
  });

  it('keeps the migration journal in order', () => {
    const journal = JSON.parse(read('drizzle/meta/_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const msg =
      'drizzle/meta/_journal.json must list migrations with sequential idx and strictly increasing when: the migrator applies only entries newer than the last one it ran, so an older `when` merged after a newer one is silently skipped in production. Regenerate the migration after rebasing.';
    let previous = 0;
    journal.entries.forEach((entry, i) => {
      expect(entry.idx, msg).toBe(i);
      expect(entry.when, `${msg} (${entry.tag})`).toBeGreaterThan(previous);
      previous = entry.when;
    });
  });
});
