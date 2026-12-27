import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { withoutGitEnv } from '../../scripts/git.js';

/** Runs git in a test's own repo at `root`, never in the one a `GIT_DIR` points to. */
export function scratchGit(root: string, ...args: string[]): string {
  const identity = ['user.name=t', 'user.email=t@example.com', 'commit.gpgsign=false'];
  const { status, stdout, stderr } = spawnSync(
    'git',
    [...identity.flatMap((setting) => ['-c', setting]), ...args],
    { cwd: root, encoding: 'utf8', env: withoutGitEnv() },
  );
  if (status !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr}`);
  return stdout;
}

/**
 * Sets `GIT_DIR` to a repo that stands for the developer's, as git does for a hook or
 * `git rebase -x`. Call it before the test's first git command; `verify` afterwards fails when
 * anything touched that repo, and cleans up.
 */
export function decoyRepo(): { verify(): void } {
  const root = mkdtempSync(join(tmpdir(), 'tincazz-decoy-'));
  scratchGit(root, 'init', '-q');
  writeFileSync(join(root, 'file'), 'mine\n');
  scratchGit(root, 'add', '-A');
  scratchGit(root, 'commit', '-qm', 'mine');
  scratchGit(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const state = () => [
    scratchGit(root, 'rev-parse', 'HEAD'),
    scratchGit(root, 'for-each-ref'),
    scratchGit(root, 'ls-files', '--stage'),
  ];
  const before = state();
  vi.stubEnv('GIT_DIR', join(root, '.git'));
  return {
    verify() {
      vi.unstubAllEnvs();
      try {
        expect(state(), 'the repo GIT_DIR points to was changed').toEqual(before);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}
