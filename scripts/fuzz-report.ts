// The issue text for a failed nightly fuzz run (.github/workflows/nightly.yml), as Markdown on
// stdout, from the file Vitest's JSON reporter wrote: `tsx scripts/fuzz-report.ts <file>`.
import { existsSync, readFileSync } from 'node:fs';

interface VitestReport {
  testResults: {
    name: string;
    status: string;
    assertionResults: { fullName: string; status: string; failureMessages?: string[] }[];
  }[];
}

/** An issue nobody can read helps nobody: a broken base fails hundreds of tests at once. */
const maxFailures = 20;

/** `report` is undefined when the run stopped before Vitest wrote one. */
export function fuzzReport(report: VitestReport | undefined): string {
  if (!report) return 'The run stopped before it wrote a test report. The log says why.';

  const failures = report.testResults.flatMap(({ name, status, assertionResults }) => {
    const file = `test/${name.split(/[\\/]test[\\/]/).at(-1)}`;
    const failed = assertionResults.filter((test) => test.status === 'failed');
    if (failed.length === 0) {
      return status === 'failed' ? [`- \`${file}\` failed to load.`] : [];
    }
    return failed.map(({ fullName, failureMessages = [] }) => {
      // No counterexample here: it holds arbitrary text, which GitHub would read as mentions.
      const title = fullName.replaceAll('`', "'").replace(/\s+/g, ' ');
      const seed = /\bseed: (-?\d+)/.exec(failureMessages.join('\n'))?.[1];
      const replay = seed
        ? `seed ${seed}, replay with \`FUZZ_SEED=${seed} pnpm test ${file}\``
        : 'no seed: a timeout, or a test that is not a property';
      return `- \`${file}\`: \`${title}\`\n  ${replay}`;
    });
  });
  if (failures.length === 0) {
    return 'No test is marked as failed, so an error outside a test ended the run. The log has it.';
  }
  const more = failures.length - maxFailures;
  if (more > 0) failures.splice(maxFailures, more, `- and ${more} more in the log`);
  return failures.join('\n');
}

if (process.argv[1] === import.meta.filename) {
  const file = process.argv[2];
  const report =
    file && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as VitestReport) : undefined;
  process.stdout.write(`${fuzzReport(report)}\n`);
}
