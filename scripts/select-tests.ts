// Which tests to run for a set of changed files: the plain mapping behind `pnpm test:changed`.
//
// Vitest follows imports, but Sapphire loads commands, listeners and handlers from their folders at
// run time, and migrations, docs and `.env.example` are read as files. No test imports any of them,
// so Vitest alone selects nothing for them and calls that a success.
import { posix } from 'node:path';

export interface Change {
  /** Relative to the repo root, with forward slashes. */
  path: string;
  deleted?: boolean;
}

export interface Tree {
  /** Every `.ts` file under `src/`, by path. */
  sources: ReadonlyMap<string, string>;
  /** Every `test/*.test.ts`, by path. */
  tests: ReadonlyMap<string, string>;
}

export interface Selection {
  /** The tests to run, guards included, sorted. */
  tests: string[];
  /** What each changed file selected, guards left out. */
  byChange: Map<string, string[]>;
  /** Changed source files no test covers. */
  uncovered: string[];
}

/**
 * Run for every change. They check the repo as a whole in a few seconds: that commands, settings and
 * jobs are registered as they should be, and that new tables and columns are cleaned up.
 */
export const guardTests = [
  'test/command-names.test.ts',
  'test/guild-cleanup.test.ts',
  'test/image-command-registration.test.ts',
  'test/install-types.test.ts',
  'test/members-purge.test.ts',
  'test/repo-invariants.test.ts',
  'test/scheduler-jobs.test.ts',
  'test/settings-cleanup.test.ts',
  'test/settings-registration.test.ts',
] as const;

const migrationTests = [
  'test/db-backup.test.ts',
  'test/db-migration-upgrade.test.ts',
  'test/db.test.ts',
];

/** Files read at run time, and the tests that read them. */
export const readBy: readonly { files: RegExp; tests: readonly string[] }[] = [
  { files: /^drizzle\/|^src\/db\/schema\.ts$/, tests: migrationTests },
  { files: /^drizzle\.config\.ts$/, tests: ['test/db-scripts.test.ts'] },
  { files: /^\.env\.example$/, tests: ['test/env.test.ts'] },
  {
    files: /^src\/commands\//,
    tests: ['test/command-size.test.ts', 'test/docs-commands.test.ts', 'test/help.test.ts'],
  },
  { files: /^(docs\/.*|README)\.md$/, tests: ['test/docs-commands.test.ts'] },
  { files: /^assets\/effects\//, tests: ['test/imaging-overlay-effects.test.ts'] },
  {
    files: /^assets\/fonts\//,
    tests: ['test/imaging-fonts.test.ts', 'test/imaging-template-glyphs.test.ts'],
  },
  { files: /^assets\/petpet\//, tests: ['test/imaging-render-frame-wise.test.ts'] },
];

const pieceFile = /^src\/(commands|interaction-handlers|listeners|preconditions)\/.*\.ts$/;
const sourceFile = /^(src|scripts)\/.*\.ts$/;

/** Features many pieces import for something other than their subject. */
const sharedFeatures = new Set(['animation', 'duration', 'install', 'logs', 'settings', 'ui']);
/** A piece importing more features than this (`ready.ts`) is about none of them in particular. */
const maxFeatures = 5;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Tests that load the stores, so run the piece, and name it: in their file name, or in quotes or
 * after a prefix (`'dice'`, `/dice`, `?dice`), which leaves out words like `logger.warn`.
 *
 * Tests reach a listener or a component handler through an event or a custom ID and seldom name
 * it, so for those the tests of the features it imports count too.
 */
function testsOfPiece(path: string, { sources, tests }: Tree): string[] {
  const source = sources.get(path) ?? '';
  const names = [
    posix.basename(path, '.ts'),
    ...[...source.matchAll(/\bname: '([\w-]+)'/g)].map((match) => match[1] as string),
    ...[...source.matchAll(/^export class (\w+)/gm)].map((match) => match[1] as string),
  ];
  // A command's options have names too: only its own counts.
  const own = path.startsWith('src/commands/') ? names.slice(0, 1) : names;
  const word = own.map(escaped).join('|');
  const inText = new RegExp(`['"\`/?](?:${word})(?![\\w-])`);
  const inFile = new RegExp(`(?:^|-)(?:${word})(?:-|$)`);

  const loading = [...tests].filter(([, content]) => content.includes('stores.load('));
  const found = loading
    .filter(
      ([file, content]) => inFile.test(posix.basename(file, '.test.ts')) || inText.test(content),
    )
    .map(([file]) => file);
  if (path.startsWith('src/commands/')) return found;

  const features = new Set(
    [...source.matchAll(/\/features\/([\w-]+)\//g)].map((match) => match[1] as string),
  );
  const about = (wanted: string[]) =>
    loading
      .filter(([, content]) => wanted.some((feature) => content.includes(`/features/${feature}/`)))
      .map(([file]) => file);
  if (features.size <= maxFeatures) {
    found.push(...about([...features].filter((feature) => !sharedFeatures.has(feature))));
  }
  return found.length > 0 ? found : about([...features]);
}

/** The pieces that import `path`, directly or through other files. */
function piecesUsing(path: string, sources: ReadonlyMap<string, string>): string[] {
  const importers = new Map<string, string[]>();
  for (const [file, content] of sources) {
    for (const match of content.matchAll(/\bfrom '(\.[^']+)\.js'/g)) {
      const target = `${posix.join(posix.dirname(file), match[1] as string)}.ts`;
      importers.set(target, [...(importers.get(target) ?? []), file]);
    }
  }
  const seen = new Set([path]);
  for (const file of seen) for (const importer of importers.get(file) ?? []) seen.add(importer);
  return [...seen].filter((file) => pieceFile.test(file));
}

/**
 * `related` is Vitest's own answer for each changed file, by path. A changed source file that
 * nothing covers is listed in `uncovered`: the caller must not call that run a success.
 */
export function selectTests(
  changes: readonly Change[],
  tree: Tree,
  related: ReadonlyMap<string, readonly string[]>,
): Selection {
  const byChange = new Map<string, string[]>();
  const uncovered: string[] = [];
  for (const { path, deleted } of changes) {
    const selected = new Set(related.get(path));
    for (const { files, tests } of readBy) {
      if (files.test(path)) for (const test of tests) selected.add(test);
    }
    const snapshot = /^(test\/)__snapshots__\/(.+)\.snap$/.exec(path);
    if (snapshot) selected.add(`${snapshot[1]}${snapshot[2]}`);

    let covered = related.get(path)?.length ?? 0;
    if (pieceFile.test(path)) {
      const tests = testsOfPiece(path, tree);
      covered += tests.length;
      for (const test of tests) selected.add(test);
    } else {
      // A document, a workflow or a script a test reads or runs by its path.
      for (const [test, content] of tree.tests) {
        if (!content.includes(`'${path}'`)) continue;
        covered++;
        selected.add(test);
      }
    }
    if (covered === 0 && sourceFile.test(path) && !deleted) {
      const tests = piecesUsing(path, tree.sources).flatMap((piece) => testsOfPiece(piece, tree));
      if (tests.length === 0) uncovered.push(path);
      for (const test of tests) selected.add(test);
    }
    byChange.set(path, [...selected].filter((test) => tree.tests.has(test)).sort());
  }
  const guards = changes.length > 0 ? guardTests.filter((test) => tree.tests.has(test)) : [];
  return {
    tests: [...new Set([...guards, ...[...byChange.values()].flat()])].sort(),
    byChange,
    uncovered,
  };
}
