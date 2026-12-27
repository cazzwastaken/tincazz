import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { check, generate } from '../scripts/db-generate.js';
import { regenerate } from '../scripts/db-regenerate.js';
import { decoyRepo, scratchGit } from './support/git.js';

const repo = join(import.meta.dirname, '..');

// These run the real drizzle-kit and git in a small project of their own.
let root: string;
let decoy: ReturnType<typeof decoyRepo>;

const git = (...args: string[]) => scratchGit(root, ...args);

const commit = () => {
  git('add', '-A');
  git('commit', '-qm', 'change');
};

/** Writes a schema with one table per entry, each with these text columns. */
function schema(tables: Record<string, string[]>): void {
  const lines = Object.entries(tables).map(
    ([name, columns]) =>
      `export const ${name} = sqliteTable('${name}', { ${columns.map((c) => `${c}: text('${c}')`).join(', ')} });`,
  );
  writeFileSync(
    join(root, 'src/db/schema.ts'),
    `import { sqliteTable, text } from 'drizzle-orm/sqlite-core';\n${lines.join('\n')}\n`,
  );
}

/** Everything in `drizzle/`, by path. */
const migrations = () =>
  Object.fromEntries(
    readdirSync(join(root, 'drizzle'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [path.slice(root.length + 1), readFileSync(path, 'utf8')]),
  );
const sql = () => Object.keys(migrations()).filter((path) => path.endsWith('.sql'));

let printed: string;

beforeEach(() => {
  decoy = decoyRepo();
  printed = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    printed += String(text);
    return true;
  });
  root = mkdtempSync(join(tmpdir(), 'tincazz-dbkit-'));
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
  mkdirSync(join(root, 'src/db'), { recursive: true });
  writeFileSync(
    join(root, 'drizzle.config.ts'),
    readFileSync(join(repo, 'drizzle.config.ts'), 'utf8'),
  );
  writeFileSync(join(root, '.gitignore'), 'node_modules\n');
  schema({ a: ['id', 'old'] });
  git('init', '-q');
  generate(root, ['--name', 'init'], false);
  commit();
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
  decoy.verify();
});

describe('pnpm db:generate', () => {
  it('writes a named migration, then finds nothing left to do', () => {
    schema({ a: ['id', 'old', 'extra'] });
    expect(generate(root, ['--name', 'more'], false)).toEqual({
      kind: 'written',
      files: ['0001_more.sql'],
    });
    expect(generate(root, ['--name', 'again'], false)).toEqual({ kind: 'unchanged' });
  }, 60_000);

  it('fails when drizzle-kit wants to ask about a rename, which it reports as a success', () => {
    schema({ a: ['id', 'fresh'] });
    const before = migrations();
    expect(generate(root, ['--name', 'rename'], false)).toEqual({
      kind: 'failed',
      reason: expect.stringContaining('Generating a rename'),
    });
    expect(migrations()).toEqual(before);
  }, 60_000);

  it('fails when drizzle-kit does', () => {
    writeFileSync(join(root, 'src/db/schema.ts'), 'export const a = ;');
    expect(generate(root, [], false).kind).toBe('failed');
  }, 60_000);
});

describe('pnpm db:generate --check', () => {
  it('passes only when the migrations cover the schema, and writes nothing', () => {
    const before = migrations();
    const { mode } = statSync(join(root, 'drizzle'));
    expect(check(root)).toEqual({ kind: 'unchanged' });
    schema({ a: ['id', 'old', 'extra'] });
    expect(check(root)).toEqual({ kind: 'failed', reason: expect.stringContaining('covers') });
    // The question about a rename is a change too.
    schema({ a: ['id', 'fresh'] });
    expect(check(root).kind).toBe('failed');
    expect(migrations()).toEqual(before);
    expect(statSync(join(root, 'drizzle')).mode).toBe(mode);
  }, 60_000);
});

describe('pnpm db:regenerate', () => {
  /** A branch with its own 0001, on a main that gained another 0001 since. */
  function rebasedBranch(): void {
    schema({ a: ['id', 'old'], theirs: ['id'] });
    generate(root, ['--name', 'theirs'], false);
    commit();
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    // What a rebase leaves: main's files, ours beside them, and a journal nobody can parse.
    writeFileSync(
      join(root, 'drizzle/0001_ours.sql'),
      'CREATE TABLE `ours` (\n\t`id` text\n);\n--> statement-breakpoint\nUPDATE `a` SET `old` = 1;',
    );
    writeFileSync(join(root, 'drizzle/meta/0001_snapshot.json'), '<<<<<<< HEAD\n');
    writeFileSync(join(root, 'drizzle/meta/_journal.json'), '<<<<<<< HEAD\n');
    schema({ a: ['id', 'old'], theirs: ['id'], ours: ['id'] });
  }

  it("replaces the branch's migration with one after main's newest", () => {
    rebasedBranch();
    expect(regenerate(root, 'ours', false)).toEqual({
      kind: 'written',
      files: ['0002_ours.sql'],
    });
    expect(sql()).toEqual([
      'drizzle/0000_init.sql',
      'drizzle/0001_theirs.sql',
      'drizzle/0002_ours.sql',
    ]);
    const journal = JSON.parse(migrations()['drizzle/meta/_journal.json'] as string);
    expect(journal.entries.map(({ tag }: { tag: string }) => tag)).toEqual([
      '0000_init',
      '0001_theirs',
      '0002_ours',
    ]);
    expect(check(root)).toEqual({ kind: 'unchanged' });
    // The backfill cannot be generated, so it is handed back; the table can, so it is not.
    expect(printed).toContain('UPDATE `a` SET `old` = 1;');
    expect(printed.split('Written:')[1]).not.toContain('CREATE TABLE');
  }, 60_000);

  it('keeps the migration of a branch this one is stacked on, given as the base', () => {
    schema({ a: ['id', 'old'], below: ['id'] });
    generate(root, ['--name', 'below'], false);
    commit();
    git('branch', 'below');
    schema({ a: ['id', 'old'], below: ['id'], ours: ['id'] });
    generate(root, ['--name', 'ours'], false);
    commit();
    const below = migrations()['drizzle/0001_below.sql'];
    expect(regenerate(root, 'renamed', false, 'below')).toEqual({
      kind: 'written',
      files: ['0002_renamed.sql'],
    });
    expect(sql()).toEqual([
      'drizzle/0000_init.sql',
      'drizzle/0001_below.sql',
      'drizzle/0002_renamed.sql',
    ]);
    expect(migrations()['drizzle/0001_below.sql']).toBe(below);
  }, 60_000);

  it('leaves everything as it was when nothing could be generated', () => {
    rebasedBranch();
    schema({ a: ['id', 'fresh'], theirs: ['id'] });
    const before = migrations();
    expect(regenerate(root, 'ours', false)).toEqual({
      kind: 'failed',
      reason: expect.stringContaining('not touched'),
    });
    expect(migrations()).toEqual(before);
  }, 60_000);

  it.each([
    ['db-regenerate.ts', '--name', 'ours'],
    ['db-generate.ts', '--check'],
  ])(
    'leaves everything as it was when %s is killed half way',
    async (script, ...args) => {
      rebasedBranch();
      const before = migrations();
      // A drizzle-kit that never finishes, and says when it was started.
      rmSync(join(root, 'node_modules'));
      mkdirSync(join(root, 'node_modules/drizzle-kit'), { recursive: true });
      writeFileSync(
        join(root, 'node_modules/drizzle-kit/bin.cjs'),
        "require('node:fs').writeFileSync('started', ''); setInterval(() => {}, 1000);",
      );
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL'] as const) {
        const child = spawn(
          process.execPath,
          ['--import', import.meta.resolve('tsx'), join(repo, 'scripts', script), ...args],
          { cwd: root, detached: true, stdio: 'ignore' },
        );
        const exited = new Promise((resolve) => child.once('exit', resolve));
        await vi.waitFor(() => expect(existsSync(join(root, 'started'))).toBe(true), 20_000);
        // The whole group, as Ctrl-C and a timeout do.
        process.kill(-(child.pid as number), signal);
        await exited;
        expect(migrations(), signal).toEqual(before);
        rmSync(join(root, 'started'));
      }
    },
    60_000,
  );

  it('refuses when a migration that is on main was changed or deleted here', () => {
    const path = join(root, 'drizzle/0000_init.sql');
    const original = readFileSync(path, 'utf8');
    schema({ a: ['id', 'old', 'extra'] });
    for (const spoil of [() => writeFileSync(path, `${original}\n-- edited`), () => rmSync(path)]) {
      spoil();
      const before = migrations();
      expect(regenerate(root, 'x', false)).toEqual({
        kind: 'failed',
        reason: expect.stringContaining('drizzle/0000_init.sql'),
      });
      expect(migrations()).toEqual(before);
    }
  }, 60_000);

  it('refuses without a name, a base or a finished rebase', () => {
    const before = migrations();
    expect(regenerate(root, undefined, false)).toMatchObject({ kind: 'failed' });
    expect(regenerate(root, '--custom', false)).toMatchObject({ kind: 'failed' });

    // Main moved on, and this branch has not been rebased onto it.
    git('commit', '-q', '--allow-empty', '-m', 'main moves on');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('reset', '-q', '--hard', 'HEAD~1');
    expect(regenerate(root, 'x', false)).toEqual({
      kind: 'failed',
      reason: expect.stringContaining('git rebase origin/main'),
    });

    // A base that main has moved past is no better.
    expect(regenerate(root, 'x', false, 'HEAD')).toEqual({
      kind: 'failed',
      reason: expect.stringContaining('git rebase origin/main'),
    });

    git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(regenerate(root, 'x', false)).toEqual({
      kind: 'failed',
      reason: expect.stringContaining('git fetch origin'),
    });
    expect(migrations()).toEqual(before);
  }, 60_000);
});
