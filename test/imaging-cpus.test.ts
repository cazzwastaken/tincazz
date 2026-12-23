import * as fc from 'fast-check';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cgroupCpuQuota,
  cgroupV2Path,
  configureImageWork,
  imageConcurrency,
  parseCfsQuota,
  parseCpuMax,
  usableCpus,
} from '../src/features/imaging/cpus.js';
import { imageJobs, limits } from '../src/features/imaging/index.js';

describe('parseCpuMax (cgroup v2 cpu.max)', () => {
  it('reads a quota over its period, and no limit as undefined', () => {
    expect(parseCpuMax('100000 100000\n')).toBe(1);
    expect(parseCpuMax('50000 100000')).toBe(0.5);
    expect(parseCpuMax('250000 100000')).toBe(2.5);
    expect(parseCpuMax('max 100000\n')).toBeUndefined();
    expect(parseCpuMax('max')).toBeUndefined();
    expect(parseCpuMax('150000')).toBe(1.5);
  });

  it('ignores anything else', () => {
    for (const text of ['', '\n', 'garbage', '0 100000', '100000 0', '-1 100000', '1e5 1e5']) {
      expect(parseCpuMax(text)).toBeUndefined();
    }
  });

  it('never throws and gives a positive finite number or undefined', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        const cpus = parseCpuMax(text);
        expect(cpus === undefined || (Number.isFinite(cpus) && cpus > 0)).toBe(true);
      }),
    );
  });
});

describe('parseCfsQuota (cgroup v1)', () => {
  it('reads a quota over its period, and -1 as no limit', () => {
    expect(parseCfsQuota('100000\n', '100000\n')).toBe(1);
    expect(parseCfsQuota('-1\n', '100000\n')).toBeUndefined();
    expect(parseCfsQuota('x', '100000')).toBeUndefined();
  });
});

describe('cgroupV2Path', () => {
  it('finds the unified hierarchy line', () => {
    expect(cgroupV2Path('0::/\n')).toBe('/');
    expect(cgroupV2Path('1:net_cls:/\n0::/system.slice/tincazz.service\n')).toBe(
      '/system.slice/tincazz.service',
    );
    expect(cgroupV2Path('4:cpu,cpuacct:/docker/abc\n')).toBeUndefined();
    expect(cgroupV2Path('')).toBeUndefined();
  });
});

const files = (entries: Record<string, string>) => (path: string) => {
  const text = entries[path];
  if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  return text;
};

describe('cgroupCpuQuota', () => {
  it("reads a container's own cpu.max (docker --cpus=1)", () => {
    expect(
      cgroupCpuQuota(
        files({ '/proc/self/cgroup': '0::/\n', '/sys/fs/cgroup/cpu.max': '100000 100000\n' }),
      ),
    ).toBe(1);
  });

  it('takes the tightest quota from its own group up to the root', () => {
    const read = files({
      '/proc/self/cgroup': '0::/a/b\n',
      '/sys/fs/cgroup/a/b/cpu.max': 'max 100000',
      '/sys/fs/cgroup/a/cpu.max': '50000 100000',
    });
    expect(cgroupCpuQuota(read)).toBe(0.5);
  });

  it('falls back to a cgroup v1 CFS quota', () => {
    const read = files({
      '/proc/self/cgroup': '4:cpu,cpuacct:/\n',
      '/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us': '200000\n',
      '/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_period_us': '100000\n',
    });
    expect(cgroupCpuQuota(read)).toBe(2);
  });

  it('is undefined with no limit, no cgroup files or unreadable ones', () => {
    expect(cgroupCpuQuota(files({}))).toBeUndefined();
    expect(
      cgroupCpuQuota(
        files({ '/proc/self/cgroup': '0::/\n', '/sys/fs/cgroup/cpu.max': 'max 100000\n' }),
      ),
    ).toBeUndefined();
    expect(
      cgroupCpuQuota(
        files({
          '/sys/fs/cgroup/cpu/cpu.cfs_quota_us': '-1',
          '/sys/fs/cgroup/cpu/cpu.cfs_period_us': '100000',
        }),
      ),
    ).toBeUndefined();
    expect(
      cgroupCpuQuota(() => {
        throw new Error('EACCES');
      }),
    ).toBeUndefined();
  });
});

describe('usableCpus and imageConcurrency', () => {
  it('cuts the scheduler CPUs to the quota, rounded down, at least 1', () => {
    expect(usableCpus(16, undefined)).toBe(16);
    expect(usableCpus(16, 1)).toBe(1);
    expect(usableCpus(16, 1.5)).toBe(1);
    expect(usableCpus(16, 0.5)).toBe(1);
    expect(usableCpus(1, 4)).toBe(1);
    expect(usableCpus(4, 2.5)).toBe(2);
  });

  it('runs one job per usable CPU up to the cap, unless overridden', () => {
    expect(limits.concurrency).toBe(2);
    expect(imageConcurrency(1)).toBe(1);
    expect(imageConcurrency(2)).toBe(2);
    expect(imageConcurrency(16)).toBe(2);
    expect(imageConcurrency(1, 4)).toBe(4);
  });

  it('stays within 1 and the cap for any machine', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1024 }),
        fc.option(fc.double({ min: 0.01, max: 1024, noNaN: true }), { nil: undefined }),
        (parallelism, quota) => {
          const jobs = imageConcurrency(usableCpus(parallelism, quota));
          expect(jobs).toBeGreaterThanOrEqual(1);
          expect(jobs).toBeLessThanOrEqual(limits.concurrency);
          if (quota !== undefined && quota < 2) expect(jobs).toBe(1);
        },
      ),
    );
  });
});

describe('configureImageWork', () => {
  const threads = sharp.concurrency();
  afterEach(() => {
    imageJobs.setConcurrency(limits.concurrency);
    sharp.concurrency(threads);
  });

  it('sizes the job queue and lowers libvips threads to a one-CPU quota', () => {
    sharp.concurrency(16);
    const work = configureImageWork({ parallelism: 16, quota: 1 });
    expect(work).toEqual({ cpus: 1, quota: 1, jobs: 1, threads: 1 });
    expect(imageJobs.concurrent).toBe(1);
    expect(sharp.concurrency()).toBe(1);
  });

  it('never raises libvips threads, and takes the override', () => {
    sharp.concurrency(1);
    const work = configureImageWork({ parallelism: 8, quota: undefined, override: 3 });
    expect(work).toEqual({ cpus: 8, quota: undefined, jobs: 3, threads: 1 });
    expect(imageJobs.concurrent).toBe(3);
  });

  it('reads the quota from the cgroup files', () => {
    const work = configureImageWork({
      parallelism: 16,
      read: files({ '/proc/self/cgroup': '0::/\n', '/sys/fs/cgroup/cpu.max': '100000 100000' }),
    });
    expect(work.quota).toBe(1);
    expect(work.jobs).toBe(1);
  });
});
