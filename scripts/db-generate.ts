// `pnpm db:generate --name <change>`: drizzle-kit's `generate`, failing when it did nothing.
//
// drizzle-kit asks whether a new column or table is a renamed old one. Without a terminal it cannot
// ask: it prints an error, writes no migration and still exits 0. `--check` (CI) writes nothing and
// fails when the schema has changes no migration covers.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const noChanges = 'No schema changes, nothing to migrate';

export type Outcome =
  { kind: 'unchanged' } | { kind: 'written'; files: string[] } | { kind: 'failed'; reason: string };

/** The migrations in a folder, as file names. */
function sqlFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

/**
 * Runs `use` with the path of an empty folder outside the repo. Work happens there, so being killed
 * half way leaves `drizzle/` as it was.
 */
export function withStage<T>(use: (stage: string) => T): T {
  const stage = mkdtempSync(join(tmpdir(), 'tincazz-drizzle-'));
  try {
    return use(stage);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const renameHelp =
  'If it wanted to ask about a rename, it needs a terminal: src/db/AGENTS.md ("Generating a rename") has a command that gives it one.';

/**
 * Runs drizzle-kit in `root`. Its questions reach the user only when `interactive`. With a `stage`
 * it continues the migrations in `<stage>/drizzle` instead of the repo's.
 */
export function generate(
  root: string,
  args: readonly string[],
  interactive: boolean,
  stage?: string,
): Outcome {
  const folder = join(stage ?? root, 'drizzle');
  const before = new Set(sqlFiles(folder));
  const options = [...args];
  if (stage) {
    const config = join(stage, 'drizzle.config.ts');
    // drizzle-kit reads `out` as relative to where it runs.
    writeFileSync(
      config,
      `import config from ${JSON.stringify(join(root, 'drizzle.config.ts'))};\nexport default { ...config, out: ${JSON.stringify(relative(root, folder))} };\n`,
    );
    options.push('--config', relative(root, config));
  }
  const drizzleKit = join(root, 'node_modules', 'drizzle-kit', 'bin.cjs');
  const run = (terminal: boolean) => {
    const result = spawnSync(process.execPath, [drizzleKit, 'generate', ...options], {
      cwd: root,
      encoding: 'utf8',
      stdio: terminal ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    process.stdout.write(output);
    return { output, status: result.status };
  };
  const written = () => sqlFiles(folder).filter((name) => !before.has(name));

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

/** Whether `drizzle/` covers the schema. Never writes to it. */
export function check(root: string): Outcome {
  return withStage((stage) => {
    cpSync(join(root, 'drizzle'), join(stage, 'drizzle'), { recursive: true });
    const outcome = generate(root, ['--name', 'check'], false, stage);
    if (outcome.kind === 'unchanged') return outcome;
    return {
      kind: 'failed',
      reason:
        'src/db/schema.ts has changes no migration in drizzle/ covers. Run `pnpm db:generate --name <change>` and commit what it writes.',
    };
  });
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
