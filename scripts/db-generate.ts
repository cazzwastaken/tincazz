// `pnpm db:generate --name <change>`: drizzle-kit's `generate`, failing when it did nothing.
//
// drizzle-kit asks whether a new column or table is a renamed old one. Without a terminal it cannot
// ask: it prints an error, writes no migration and still exits 0. `--check` (CI) writes nothing and
// fails when the schema has changes no migration covers.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const noChanges = 'No schema changes, nothing to migrate';

export type Outcome =
  { kind: 'unchanged' } | { kind: 'written'; files: string[] } | { kind: 'failed'; reason: string };

/** The migrations in `drizzle/`, as file names. */
export function sqlFiles(root: string): string[] {
  const folder = join(root, 'drizzle');
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

/** Copies `drizzle/` aside; `restore` puts it back as it was, `discard` drops the copy. */
export function saveMigrations(root: string): { restore(): void; discard(): void } {
  const folder = join(root, 'drizzle');
  const copy = mkdtempSync(join(tmpdir(), 'tincazz-drizzle-'));
  const existed = existsSync(folder);
  if (existed) cpSync(folder, copy, { recursive: true });
  const discard = () => rmSync(copy, { recursive: true, force: true });
  return {
    restore() {
      rmSync(folder, { recursive: true, force: true });
      if (existed) cpSync(copy, folder, { recursive: true });
      discard();
    },
    discard,
  };
}

const renameHelp =
  'If it wanted to ask about a rename, it needs a terminal: src/db/AGENTS.md ("Generating a rename") has a command that gives it one.';

/** Runs drizzle-kit in `root`. Its questions reach the user only when `interactive`. */
export function generate(root: string, args: readonly string[], interactive: boolean): Outcome {
  const before = new Set(sqlFiles(root));
  const drizzleKit = join(root, 'node_modules', 'drizzle-kit', 'bin.cjs');
  const run = (terminal: boolean) => {
    const result = spawnSync(process.execPath, [drizzleKit, 'generate', ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: terminal ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    process.stdout.write(output);
    return { output, status: result.status };
  };
  const written = () => sqlFiles(root).filter((name) => !before.has(name));

  let { output, status } = run(interactive);
  // In a terminal the output went straight to it. With nothing written, ask again without one.
  if (interactive && status === 0 && written().length === 0) ({ output, status } = run(false));

  const files = written();
  if (status !== 0) return { kind: 'failed', reason: `drizzle-kit exited with ${status}.` };
  if (files.length > 0) return { kind: 'written', files };
  if (output.includes(noChanges)) return { kind: 'unchanged' };
  return {
    kind: 'failed',
    reason: `drizzle-kit wrote no migration, although the schema changed. ${renameHelp}`,
  };
}

/** Whether `drizzle/` covers the schema. Leaves `drizzle/` as it was. */
export function check(root: string): Outcome {
  const saved = saveMigrations(root);
  try {
    const outcome = generate(root, ['--name', 'check'], false);
    if (outcome.kind === 'unchanged') return outcome;
    return {
      kind: 'failed',
      reason:
        'src/db/schema.ts has changes no migration in drizzle/ covers. Run `pnpm db:generate --name <change>` and commit what it writes.',
    };
  } finally {
    saved.restore();
  }
}

export const isTerminal = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

export function report(outcome: Outcome): void {
  if (outcome.kind !== 'failed') return;
  process.stderr.write(`\n${outcome.reason}\n`);
  process.exitCode = 1;
}

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const root = process.cwd();
  if (args.includes('--check')) report(check(root));
  else report(generate(root, args, isTerminal()));
}
