import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Job } from '../src/features/scheduler/index.js';

const src = join(import.meta.dirname, '..', 'src');

/** An exported `Job`, `create…Job()` or function returning a `Job`. */
const exportedJob =
  /^export (?:const (\w+)\s*:\s*Job\b|const (\w+Job)\b|function (create\w*Job)\b|function (\w+)\([^)]*\)\s*:\s*Job\b)/gm;

const jobs = readdirSync(join(src, 'features'), { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts'))
  .flatMap((file) =>
    [...readFileSync(join(src, 'features', file), 'utf8').matchAll(exportedJob)].map((match) => ({
      file: `src/features/${file}`,
      name: match.slice(1).find((name) => name !== undefined) as string,
    })),
  );

/** The names in a `startJobs(client, [...])` list: how each entry begins, whatever its arguments. */
function startedJobs(source: string): string[] {
  const code = source.replace(/\/\/.*$/gm, '');
  const start = /startJobs\(client, \[/.exec(code);
  if (!start) throw new Error('Could not find startJobs(client, [...]) in the source');
  const names: string[] = [];
  let depth = 0;
  let entry = '';
  for (const char of code.slice(start.index + start[0].length)) {
    if (depth === 0 && (char === ',' || char === ']')) {
      const name = /^\s*(\w+)/.exec(entry)?.[1];
      if (name) names.push(name);
      if (char === ']') break;
      entry = '';
      continue;
    }
    if ('([{'.includes(char)) depth++;
    if (')]}'.includes(char)) depth--;
    entry += char;
  }
  return names;
}

describe('scheduled jobs', () => {
  it('starts every job a feature exports', () => {
    expect(jobs.length).toBeGreaterThan(8);
    const started = startedJobs(readFileSync(join(src, 'listeners', 'ready.ts'), 'utf8'));
    expect(
      jobs
        .filter(({ name }) => !started.includes(name))
        .map(({ file, name }) => `${file}: ${name}`),
      'These jobs never run: add each to the startJobs list in src/listeners/ready.ts.',
    ).toEqual([]);
    expect(
      started.filter((name) => !jobs.some((job) => job.name === name)),
      'startJobs runs something this test does not recognise as a job: export it from its feature as a `Job` or a `create…Job()`.',
    ).toEqual([]);
  });

  it('reads only the job names from the list, not their arguments', () => {
    expect(
      startedJobs(`startJobs(client, [
        plainJob, // a comment, with a comma
        createA(),
        createB(this.container.db, [1, 2]),
        createC({ batch: 50, days: [1] }),
      ]); other([notAJob]);`),
    ).toEqual(['plainJob', 'createA', 'createB', 'createC']);
  });

  it('gives each job its own name, which startJobs insists on', async () => {
    const names = await Promise.all(
      jobs.map(async ({ file, name }) => {
        const module = (await import(join(src, '..', file))) as Record<string, Job | (() => Job)>;
        const job = module[name];
        try {
          return (typeof job === 'function' ? job() : job)?.name;
        } catch (error) {
          throw new Error(
            `${file}: ${name}() must work without arguments, so that this test can read the job's name. Give its parameters defaults, or read them from \`container\` in \`run\`.`,
            { cause: error },
          );
        }
      }),
    );
    expect(names).not.toContain(undefined);
    expect(
      names.filter((name, index) => names.indexOf(name) !== index),
      'Two jobs have this name, so startJobs would throw at startup: rename the new one.',
    ).toEqual([]);
  });
});
