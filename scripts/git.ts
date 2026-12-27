// Git for the scripts in this folder. They are always about the repo in `root`.
import { spawnSync } from 'node:child_process';

/**
 * The environment without `GIT_*`. Git hands hooks and `git rebase -x` commands a `GIT_DIR`, which
 * wins over the folder a git command runs in: a script, or a test with a repo of its own, would
 * then work on the wrong one.
 */
export function withoutGitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')),
  );
}

/** What git printed, or undefined when it failed. */
export function git(root: string, ...args: string[]): Buffer | undefined {
  const { status, stdout } = spawnSync('git', args, {
    cwd: root,
    env: withoutGitEnv(),
    maxBuffer: 1 << 28,
  });
  return status === 0 ? stdout : undefined;
}
