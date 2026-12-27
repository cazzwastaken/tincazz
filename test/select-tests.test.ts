import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { guardTests, readBy, selectTests, type Tree } from '../scripts/select-tests.js';

const root = join(import.meta.dirname, '..');

function read(folder: string, suffix: string): Map<string, string> {
  return new Map(
    readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith(suffix))
      .map((name) => [`${folder}/${name}`, readFileSync(join(root, folder, name), 'utf8')]),
  );
}
const repo: Tree = { sources: read('src', '.ts'), tests: read('test', '.test.ts') };

/** A small repo: what Vitest itself relates is passed per test. */
const tree: Tree = {
  sources: new Map([
    ['src/commands/games/dice.ts', "import { play } from '../../features/dice/index.js';"],
    [
      'src/listeners/entry-gone.ts',
      "import { forget } from '../features/halls/index.js';\nimport { card } from '../features/ui/index.js';\nexport class EntryGone {}",
    ],
    ['src/commands/games/unnamed.ts', "import { forget } from '../../features/halls/index.js';"],
    ['src/listeners/lonely.ts', 'export class Lonely {}'],
    [
      'src/features/dice/index.ts',
      "export { play } from './play.js';\nexport * from './types.js';",
    ],
    ['src/features/dice/play.ts', ''],
    ['src/features/dice/types.ts', ''],
    ['src/features/unused.ts', ''],
  ]),
  tests: new Map([
    ...guardTests.map((path): [string, string] => [path, '']),
    ['test/dice-command.test.ts', "await client.stores.load(); find('dice')"],
    ['test/dice-rules.test.ts', "import { play } from '../src/features/dice/index.js';"],
    ['test/halls.test.ts', "import '../src/features/halls/index.js'; await client.stores.load();"],
    ['test/cards.test.ts', "import '../src/features/ui/index.js'; await client.stores.load();"],
    ['test/guide.test.ts', "readFileSync(join(root, 'docs/games.md'))"],
    ['test/db.test.ts', ''],
    ['test/db-migration-upgrade.test.ts', ''],
    ['test/env.test.ts', ''],
  ]),
};

const select = (path: string, related: string[] = [], deleted = false) => {
  const { byChange, uncovered } = selectTests(
    [{ path, deleted }],
    tree,
    new Map([[path, related]]),
  );
  return { tests: byChange.get(path), uncovered };
};

describe('the tests for a change', () => {
  it('runs a command through the tests that load it and name it', () => {
    expect(select('src/commands/games/dice.ts')).toEqual({
      tests: ['test/dice-command.test.ts'],
      uncovered: [],
    });
  });

  it('runs a listener through the tests of its feature, not of shared helpers', () => {
    expect(select('src/listeners/entry-gone.ts').tests).toEqual(['test/halls.test.ts']);
  });

  it("keeps Vitest's own selection", () => {
    expect(select('src/features/dice/play.ts', ['test/dice-rules.test.ts'])).toEqual({
      tests: ['test/dice-rules.test.ts'],
      uncovered: [],
    });
  });

  it('reaches a file only type imports lead to through the pieces that use it', () => {
    expect(select('src/features/dice/types.ts').tests).toEqual(['test/dice-command.test.ts']);
  });

  it('runs the tests that read a file which is not code', () => {
    expect(select('docs/games.md').tests).toEqual(['test/guide.test.ts']);
    expect(select('.env.example').tests).toEqual(['test/env.test.ts']);
    expect(select('drizzle/0054_new.sql').tests).toEqual([
      'test/db-migration-upgrade.test.ts',
      'test/db.test.ts',
    ]);
    expect(select('test/__snapshots__/halls.test.ts.snap').tests).toEqual(['test/halls.test.ts']);
  });

  it('reports a source file nothing covers, also when the guards run', () => {
    for (const path of ['src/listeners/lonely.ts', 'src/features/unused.ts', 'src/new.ts']) {
      expect(select(path).uncovered, path).toEqual([path]);
    }
    // Nothing to test in a deleted file or a guide.
    expect(select('src/features/unused.ts', [], true).uncovered).toEqual([]);
    expect(select('README.md').uncovered).toEqual([]);
  });

  it('does not take the tests of its feature for those of a command nobody tests', () => {
    expect(select('src/commands/games/unnamed.ts')).toEqual({
      tests: [],
      uncovered: ['src/commands/games/unnamed.ts'],
    });
  });

  it('always adds the guards, and nothing when nothing changed', () => {
    const readme = selectTests([{ path: 'README.md' }], tree, new Map());
    expect(readme.tests).toEqual([...guardTests]);
    expect(selectTests([], tree, new Map()).tests).toEqual([]);
  });

  it('leaves out a test that was deleted', () => {
    expect(select('src/features/dice/play.ts', ['test/gone.test.ts']).tests).toEqual([]);
  });
});

describe('the mapping on this repo', () => {
  it('names only tests that exist', () => {
    const named = [...guardTests, ...readBy.flatMap(({ tests }) => tests)];
    expect(
      named.filter((test) => !repo.tests.has(test)),
      'Renamed or deleted a test? Update scripts/select-tests.ts.',
    ).toEqual([]);
  });

  it('finds a test for every command, handler and listener', () => {
    const pieces = [...repo.sources.keys()].filter((path) =>
      /^src\/(commands|interaction-handlers|listeners|preconditions)\//.test(path),
    );
    expect(pieces.length).toBeGreaterThan(100);
    // Vitest's own part for a piece, which counts only where a test imports the file itself.
    const imported = new Map(
      pieces.map((path) => [
        path,
        [...repo.tests]
          .filter(([, content]) => content.includes(`'../${path.replace(/\.ts$/, '.js')}'`))
          .map(([test]) => test),
      ]),
    );
    const { uncovered } = selectTests(
      pieces.map((path) => ({ path })),
      repo,
      imported,
    );
    expect(
      uncovered,
      'pnpm test:changed finds no test for these. Add one that loads the stores (createClient + stores.load) and names the piece in quotes.',
    ).toEqual([]);
  });
});
