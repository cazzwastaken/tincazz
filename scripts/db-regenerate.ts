// `pnpm db:regenerate --name <change>`: replaces this branch's migrations with one generated on top of
// origin/main's. A migration must be the newest when it merges, so this is what to run after
// rebasing onto a main that gained one, also while its journal still has conflict markers.
// `--base <branch>` is for a branch stacked on another one whose migrations are not on main yet.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { generate, isTerminal, type Outcome, report, withStage } from './db-generate.js';
import { git } from './git.js';

const main = 'origin/main';

const statementsOf = (sql: string) =>
  sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');

/** The file's content in the working tree, or undefined when it is missing. */
function working(root: string, path: string): Buffer | undefined {
  try {
    return readFileSync(join(root, path));
  } catch {
    return undefined;
  }
}

/** Every file in `<root>/drizzle`, relative to `root`. */
const migrationFiles = (root: string) =>
  readdirSync(join(root, 'drizzle'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));

function writeFiles(root: string, files: ReadonlyMap<string, Buffer>): void {
  for (const [path, content] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Replaces the branch's `own` files by what is in `stage`: the only step that changes `drizzle/`. */
function install(root: string, own: readonly string[], stage: string): void {
  const files = new Map(
    migrationFiles(stage).map((path) => [path, readFileSync(join(stage, path))]),
  );
  // Milliseconds of work: a handler, even an empty one, keeps a signal from cutting it in half.
  const finishFirst = () => undefined;
  for (const signal of signals) process.on(signal, finishFirst);
  try {
    writeFiles(root, files);
    for (const path of own) if (!files.has(path)) rmSync(join(root, path));
  } finally {
    for (const signal of signals) process.off(signal, finishFirst);
  }
}

const refused = (reason: string): Outcome => ({ kind: 'failed', reason });

export function regenerate(
  root: string,
  name: string | undefined,
  interactive: boolean,
  base: string = main,
): Outcome {
  if (!name || name.startsWith('-')) {
    return refused('Name the migration: pnpm db:regenerate --name <change> [--base <branch>]');
  }
  // A stacked branch has to be on top of main too: main may have gained a migration its base lacks.
  for (const ref of new Set([main, base])) {
    if (!git(root, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`)) {
      return refused(`There is no ${ref} here. Run \`git fetch origin\` first.`);
    }
    if (!git(root, 'merge-base', '--is-ancestor', ref, 'HEAD')) {
      return refused(
        `This branch is not on top of ${ref}, so the new migration could still be older than one there. Run \`git rebase ${ref}\` first.`,
      );
    }
  }
  const onBase = new Map<string, Buffer>();
  const listed = git(root, 'ls-tree', '-r', '-z', '--name-only', base, '--', 'drizzle');
  for (const path of (listed?.toString('utf8') ?? '').split('\0').filter(Boolean)) {
    const content = git(root, 'show', `${base}:${path}`);
    if (!content) return refused(`Could not read ${path} of ${base}.`);
    onBase.set(path, content);
  }
  // Those have run in production, or will before this branch does: they are never ours to change.
  const changed = [...onBase].filter(
    ([path, content]) => path.endsWith('.sql') && !working(root, path)?.equals(content),
  );
  if (changed.length > 0) {
    return refused(
      `These migrations are on ${base} and must not change: ${changed.map(([path]) => path).join(', ')}. Restore them with \`git checkout ${base} -- <file>\` and put the change in a new migration. Nothing was touched.`,
    );
  }

  const own = migrationFiles(root).filter((path) => !onBase.has(path));
  const old = own
    .filter((path) => path.endsWith('.sql'))
    .map((path) => ({ path, sql: readFileSync(join(root, path), 'utf8') }));

  const outcome = withStage((stage) => {
    // The journal, and a snapshot whose number both sides used, go back to what the base has.
    writeFiles(stage, onBase);
    const result = generate(root, ['--name', name], interactive, stage);
    if (result.kind !== 'failed') install(root, own, stage);
    return result;
  });
  if (outcome.kind === 'failed') return refused(`${outcome.reason} drizzle/ was not touched.`);

  const files = outcome.kind === 'written' ? outcome.files : [];
  const fresh = new Set(
    files.flatMap((file) => statementsOf(readFileSync(join(root, 'drizzle', file), 'utf8'))),
  );
  const deleted = old.map(({ path }) => path).join(', ') || 'none';
  process.stdout.write(
    `\nDeleted: ${deleted}\nWritten: ${files.map((file) => `drizzle/${file}`).join(', ') || `none, the schema is the same as on ${base}`}\n`,
  );
  // drizzle-kit only knows the schema: a backfill somebody wrote by hand is not generated again.
  const missing = old
    .flatMap(({ sql }) => statementsOf(sql))
    .filter((statement) => !fresh.has(statement));
  if (missing.length > 0) {
    process.stdout.write(
      `\nThe deleted migrations also had these statements. Add back the ones written by hand (a backfill), each after a \`--> statement-breakpoint\`:\n\n${missing.join('\n')}\n`,
    );
  }
  return outcome;
}

if (process.argv[1] === import.meta.filename) {
  const { values } = parseArgs({
    options: { name: { type: 'string' }, base: { type: 'string' } },
  });
  report(regenerate(process.cwd(), values.name, isTerminal(), values.base));
}
