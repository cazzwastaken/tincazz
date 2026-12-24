// PostToolUse hook for Edit and Write: formats the edited file with Biome.
// Reads the hook's JSON from stdin. Always exits 0, so it can never fail the tool call.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';

const handled = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json', '.jsonc', '.md']);

try {
  const file = JSON.parse(readFileSync(0, 'utf8'))?.tool_input?.file_path;
  if (typeof file === 'string' && handled.has(extname(file)) && existsSync(file)) {
    // The nearest biome.json, so a file in a git worktree uses that worktree's checkout.
    let root = dirname(file);
    while (!existsSync(join(root, 'biome.json')) && dirname(root) !== root) root = dirname(root);
    if (existsSync(join(root, 'node_modules', '.bin', 'biome'))) {
      spawnSync(join(root, 'node_modules', '.bin', 'biome'), ['check', '--write', file], {
        cwd: root,
        stdio: 'ignore',
        timeout: 20_000,
      });
    }
  }
} catch {
  // A formatting problem is reported by `pnpm lint`, never by this hook.
}
process.exit(0);
