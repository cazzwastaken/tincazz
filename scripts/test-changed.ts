// `pnpm test:changed`: runs the tests for everything that differs from where this branch left
// origin/main, uncommitted and untracked files included. `--list` only prints them; any other
// argument goes to Vitest. The mapping is in select-tests.ts.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createVitest } from 'vitest/node';
import { type Change, selectTests } from './select-tests.js';

const base = 'origin/main';
const root = process.cwd();

function git(...args: string[]): string {
  const { status, stdout, stderr } = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (status !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr.trim()}`);
  return stdout;
}

function changedFiles(): Change[] {
  let from: string;
  try {
    from = git('merge-base', base, 'HEAD').trim();
  } catch (error) {
    throw new Error(`Cannot compare with ${base}: run \`git fetch origin\` first.`, {
      cause: error,
    });
  }
  const tracked = git('diff', '--name-only', '--no-renames', '-z', from).split('\0');
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z').split('\0');
  return [...new Set([...tracked, ...untracked])]
    .filter(Boolean)
    .sort()
    .map((path) => ({ path, deleted: !existsSync(join(root, path)) }));
}

function readTree(folder: string, suffix: string): Map<string, string> {
  return new Map(
    readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith(suffix))
      .map((name) => {
        const path = `${folder}/${name.split(sep).join('/')}`;
        return [path, readFileSync(join(root, path), 'utf8')];
      }),
  );
}

/** The tests Vitest itself runs for each file: what imports it, or all of them for its config. */
async function relatedTests(changes: readonly Change[]): Promise<Map<string, string[]>> {
  const vitest = await createVitest({ watch: false, run: true, reporters: [] });
  try {
    const related = new Map<string, string[]>();
    for (const { path, deleted } of changes) {
      if (deleted) continue;
      vitest.config.related = [resolve(root, path)];
      const found = await vitest.getRelevantTestSpecifications();
      related.set(
        path,
        found.map(({ moduleId }) => relative(root, moduleId).split(sep).join('/')),
      );
    }
    return related;
  } finally {
    await vitest.close();
  }
}

const say = (text: string) => process.stdout.write(`${text}\n`);

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const changes = changedFiles();
  if (changes.length === 0) {
    say(`Nothing changed since ${base}.`);
    return 0;
  }
  const tree = { sources: readTree('src', '.ts'), tests: readTree('test', '.test.ts') };
  const { tests, byChange, uncovered } = selectTests(changes, tree, await relatedTests(changes));
  for (const [path, { length }] of byChange) {
    // Vitest's own rule for its config, the setup files and package.json.
    const all = length > 1 && length === tree.tests.size ? ', which is every one' : '';
    say(`${path}: ${length} test ${length === 1 ? 'file' : 'files'}${all}`);
  }
  say(`${tests.length} test files to run, the repo-wide guards included.`);

  let status = 0;
  if (args.includes('--list')) for (const test of tests) say(`  ${test}`);
  else {
    const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs');
    const run = spawnSync(process.execPath, [vitest, 'run', ...tests, ...args], {
      cwd: root,
      stdio: 'inherit',
    });
    status = run.status ?? 1;
  }
  if (uncovered.length > 0) {
    process.stderr.write(
      `\nNo test covers these changed files, so this run says nothing about them:\n${uncovered.map((path) => `  ${path}\n`).join('')}Add a test that imports the file, or that loads the stores and names the piece (test/AGENTS.md). If it cannot have one, check it by hand and run \`pnpm check\`.\n`,
    );
    status ||= 1;
  }
  return status;
}

process.exitCode = await main();
