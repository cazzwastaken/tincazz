import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { decoyRepo, scratchGit } from './support/git.js';

// Runs the real command in a small repo of its own.
const repo = join(import.meta.dirname, '..');
let root: string;
let decoy: ReturnType<typeof decoyRepo>;

function run(command: string, args: string[]): { status: number | null; output: string } {
  const env = { ...process.env, NO_COLOR: '1', VITEST: undefined, VITEST_WORKER_ID: undefined };
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', env });
  return { status: result.status, output: result.stdout + result.stderr };
}
const testChanged = (...args: string[]) =>
  run(process.execPath, [
    join(repo, 'node_modules/tsx/dist/cli.mjs'),
    join(repo, 'scripts/test-changed.ts'),
    ...args,
  ]);

function write(path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

beforeEach(() => {
  decoy = decoyRepo();
  root = mkdtempSync(join(tmpdir(), 'tincazz-changed-'));
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
  write('.gitignore', 'node_modules\n');
  write('package.json', '{ "type": "module" }');
  write('src/add.ts', 'export const add = (a: number, b: number) => a + b;\n');
  write('src/commands/hi.ts', 'export {};\n');
  write(
    'test/add.test.ts',
    "import { expect, it } from 'vitest';\nimport { add } from '../src/add.js';\nit('adds', () => expect(add(1, 2)).toBe(3));\n",
  );
  scratchGit(root, 'init', '-q');
  scratchGit(root, 'add', '-A');
  scratchGit(root, 'commit', '-qm', 'base');
  scratchGit(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  decoy.verify();
});

it('passes or fails with the tests of what changed, committed or not', () => {
  expect(testChanged()).toMatchObject({ status: 0, output: expect.stringContaining('Nothing') });

  write('src/add.ts', 'export const add = (a: number, b: number) => b + a;\n');
  const good = testChanged();
  expect(good.output).toContain('src/add.ts: 1 test file');
  expect(good.output).toMatch(/Tests +1 passed/);
  expect(good.status).toBe(0);

  write('src/add.ts', 'export const add = (a: number, b: number) => a - b;\n');
  scratchGit(root, 'commit', '-qam', 'break it');
  const bad = testChanged();
  expect(bad.output).toMatch(/Tests +1 failed/);
  expect(bad.status).toBe(1);
}, 60_000);

it('fails when no test covers a changed or new source file', () => {
  write('src/commands/hi.ts', 'export const broken = ;\n');
  write('src/new.ts', 'export {};\n');
  const { status, output } = testChanged('--list');
  expect(status).toBe(1);
  const uncovered = output.split('No test covers')[1];
  expect(uncovered).toContain('src/commands/hi.ts');
  expect(uncovered).toContain('src/new.ts');
}, 60_000);

it('fails, rather than testing nothing, without origin/main', () => {
  scratchGit(root, 'update-ref', '-d', 'refs/remotes/origin/main');
  const { status, output } = testChanged();
  expect(status).toBe(1);
  expect(output).toContain('git fetch origin');
}, 60_000);
