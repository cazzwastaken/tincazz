// `pnpm db:regenerate --name <change>`: replaces this branch's migrations with one generated on top of
// origin/main's. A migration must be the newest when it merges, so this is what to run after
// rebasing onto a main that gained one, also while its journal still has conflict markers.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generate, isTerminal, type Outcome, report, saveMigrations } from './db-generate.js';

const base = 'origin/main';

function git(root: string, ...args: string[]): Buffer | undefined {
  const { status, stdout } = spawnSync('git', args, { cwd: root, maxBuffer: 1 << 28 });
  return status === 0 ? stdout : undefined;
}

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

const refused = (reason: string): Outcome => ({ kind: 'failed', reason });

export function regenerate(root: string, name: string | undefined, interactive: boolean): Outcome {
  if (!name || name.startsWith('-')) {
    return refused('Name the migration: pnpm db:regenerate --name <change>');
  }
  if (!git(root, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`)) {
    return refused(`There is no ${base} here. Run \`git fetch origin\` first.`);
  }
  if (!git(root, 'merge-base', '--is-ancestor', base, 'HEAD')) {
    return refused(
      `This branch is not on top of ${base}, so the new migration could still be older than one there. Run \`git rebase ${base}\` first.`,
    );
  }
  const onMain = new Map<string, Buffer>();
  const listed = git(root, 'ls-tree', '-r', '-z', '--name-only', base, '--', 'drizzle');
  for (const path of (listed?.toString('utf8') ?? '').split('\0').filter(Boolean)) {
    const content = git(root, 'show', `${base}:${path}`);
    if (!content) return refused(`Could not read ${path} of ${base}.`);
    onMain.set(path, content);
  }
  // Those have run in production, or will before this branch does: they are never ours to change.
  const changed = [...onMain].filter(
    ([path, content]) => path.endsWith('.sql') && !working(root, path)?.equals(content),
  );
  if (changed.length > 0) {
    return refused(
      `These migrations are on ${base} and must not change: ${changed.map(([path]) => path).join(', ')}. Restore them with \`git checkout ${base} -- <file>\` and put the change in a new migration. Nothing was touched.`,
    );
  }

  const own = readdirSync(join(root, 'drizzle'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .filter((path) => !onMain.has(path));
  const old = own
    .filter((path) => path.endsWith('.sql'))
    .map((path) => ({ path, sql: readFileSync(join(root, path), 'utf8') }));

  const saved = saveMigrations(root);
  let outcome: Outcome;
  try {
    for (const path of own) rmSync(join(root, path));
    // The journal, and a snapshot whose number both sides used, go back to what main has.
    for (const [path, content] of onMain) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    outcome = generate(root, ['--name', name], interactive);
  } catch (error) {
    saved.restore();
    throw error;
  }
  if (outcome.kind === 'failed') {
    saved.restore();
    return refused(`${outcome.reason} drizzle/ is as it was before.`);
  }
  saved.discard();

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
  const args = process.argv.slice(2);
  const [flag, name] = args;
  report(
    regenerate(
      process.cwd(),
      flag === '--name' && args.length === 2 ? name : undefined,
      isTerminal(),
    ),
  );
}
