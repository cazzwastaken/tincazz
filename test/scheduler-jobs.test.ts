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

/** The names in the `startJobs(client, [...])` list, comments left out. */
function startedJobs(): string[] {
  const ready = readFileSync(join(src, 'listeners', 'ready.ts'), 'utf8').replace(/\/\/.*$/gm, '');
  const list = /startJobs\(client, \[([^\]]*)\]/.exec(ready)?.[1];
  expect(list, 'could not find startJobs(client, [...]) in src/listeners/ready.ts').toBeDefined();
  return [...(list as string).matchAll(/\w+/g)].map(([name]) => name);
}

describe('scheduled jobs', () => {
  it('starts every job a feature exports', () => {
    expect(jobs.length).toBeGreaterThan(8);
    const started = startedJobs();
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

  it('gives each job its own name, which startJobs insists on', async () => {
    const names = await Promise.all(
      jobs.map(async ({ file, name }) => {
        const module = (await import(join(src, '..', file))) as Record<string, Job | (() => Job)>;
        const job = module[name];
        return (typeof job === 'function' ? job() : job)?.name;
      }),
    );
    expect(names).not.toContain(undefined);
    expect(
      names.filter((name, index) => names.indexOf(name) !== index),
      'Two jobs have this name, so startJobs would throw at startup: rename the new one.',
    ).toEqual([]);
  });
});
