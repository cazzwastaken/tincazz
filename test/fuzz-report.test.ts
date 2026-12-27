import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fuzzReport } from '../scripts/fuzz-report.js';

const repo = join(import.meta.dirname, '..');

const failed = (fullName: string, message: string) => ({
  fullName,
  status: 'failed',
  failureMessages: [message],
});

describe('the nightly fuzz report', () => {
  it('gives the seed and the replay command of each failed property, and no counterexample', () => {
    const text = fuzzReport({
      testResults: [
        { name: '/w/test/ok.test.ts', status: 'passed', assertionResults: [] },
        {
          name: '/w/test/duration.test.ts',
          status: 'failed',
          assertionResults: [
            { fullName: 'fine', status: 'passed' },
            failed(
              'parses `1h`\nand back',
              'Property failed after 1 tests\n{ seed: -83418901, path: "0:2" }\nCounterexample: ["@someone"]',
            ),
          ],
        },
      ],
    });
    expect(text).toContain("`test/duration.test.ts`: `parses '1h' and back`");
    expect(text).toContain('`FUZZ_SEED=-83418901 pnpm test test/duration.test.ts`');
    expect(text).not.toContain('@someone');
    expect(text).not.toContain('ok.test.ts');
  });

  it('still says something when no failed test names a seed', () => {
    const file = { name: '/w/test/a.test.ts', status: 'failed' };
    expect(fuzzReport(undefined)).toContain('before it wrote a test report');
    expect(fuzzReport({ testResults: [{ ...file, assertionResults: [] }] })).toContain(
      '`test/a.test.ts` failed to load',
    );
    expect(
      fuzzReport({ testResults: [{ ...file, assertionResults: [failed('slow', 'timed out')] }] }),
    ).toContain('no seed');
    expect(fuzzReport({ testResults: [] })).toContain('outside a test');
  });

  it('stays short when hundreds of tests fail', () => {
    const assertionResults = Array.from({ length: 300 }, (_, n) => failed(`t${n}`, 'seed: 1'));
    const text = fuzzReport({
      testResults: [{ name: '/w/test/a.test.ts', status: 'failed', assertionResults }],
    });
    expect(text).toContain('and 280 more');
    expect(text.length).toBeLessThan(5000);
  });

  describe('on a real run', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'tincazz-fuzz-'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('reads the seed from what Vitest and fast-check really print', () => {
      const node = (...args: string[]) =>
        spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8' });
      const fastCheck = JSON.stringify(import.meta.resolve('fast-check'));
      const vitest = JSON.stringify(import.meta.resolve('vitest'));
      writeFileSync(
        join(dir, 'broken.test.js'),
        `import * as fc from ${fastCheck};
        import { it } from ${vitest};
        it('breaks', () => fc.assert(fc.property(fc.integer(), () => false), { seed: 4711 }));`,
      );
      const json = join(dir, 'fuzz.json');
      node(
        join(repo, 'node_modules/vitest/vitest.mjs'),
        'run',
        `--root=${dir}`,
        '--reporter=json',
        `--outputFile.json=${json}`,
      );
      const report = node('--import', 'tsx', join(repo, 'scripts/fuzz-report.ts'), json);
      expect(report.stdout).toContain('`breaks`');
      expect(report.stdout).toContain('FUZZ_SEED=4711 pnpm test ');
    }, 60_000);
  });
});
