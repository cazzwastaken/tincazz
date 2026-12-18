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
    const missing = readdirSync(join(root, 'src/features'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !agents.includes(`${entry.name}/`))
      .map((entry) => entry.name);
    expect(
      missing,
      'Add each new src/features/<name>/ folder to the Layout section of the root AGENTS.md.',
    ).toEqual([]);
  });

  it('pairs every nested AGENTS.md with a CLAUDE.md that imports it', () => {
    const nested = srcFiles.filter((file) => file.endsWith('/AGENTS.md'));
    expect(nested.length).toBeGreaterThan(0);
    const bad = nested.filter((file) => {
      const sibling = join(root, dirname(file), 'CLAUDE.md');
      return !existsSync(sibling) || readFileSync(sibling, 'utf8').trim() !== '@AGENTS.md';
    });
    expect(
      bad,
      'Each src/**/AGENTS.md needs a sibling CLAUDE.md containing exactly "@AGENTS.md".',
    ).toEqual([]);
    const orphans = srcFiles.filter(
      (file) => file.endsWith('/CLAUDE.md') && !nested.includes(`${dirname(file)}/AGENTS.md`),
    );
    expect(
      orphans,
      'A src/**/CLAUDE.md without a sibling AGENTS.md: add the AGENTS.md or remove it.',
    ).toEqual([]);
  });

  it('only points at docs and nested AGENTS.md files that exist', () => {
    const missing: string[] = [];
    for (const doc of ['AGENTS.md', 'README.md', 'CONTRIBUTING.md']) {
      const text = read(doc);
      const refs = new Set<string>();
      for (const m of text.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
        const target = m[1] as string;
        if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) refs.add(target);
      }
      for (const m of text.matchAll(/`(docs\/[\w./-]+\.md)`/g)) refs.add(m[1] as string);
      for (const m of text.matchAll(/(src\/[\w./-]*AGENTS\.md)/g)) refs.add(m[1] as string);
      for (const ref of refs) {
        if (!existsSync(resolve(root, ref))) missing.push(`${doc}: ${ref}`);
      }
    }
    expect(
      missing,
      'These paths are referenced but do not exist. Fix the link or create the file.',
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
