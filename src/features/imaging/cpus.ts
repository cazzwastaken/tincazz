import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import sharp from 'sharp';
import { limits } from './config.js';
import { imageJobs } from './jobs.js';

/**
 * CPUs a cgroup v2 `cpu.max` allows ("quota period", e.g. "50000 100000" is half a CPU), or
 * `undefined` for no limit ("max ...") or anything unreadable.
 */
export function parseCpuMax(text: string): number | undefined {
  const [quota, period = '100000'] = text.trim().split(/\s+/);
  if (quota === undefined || quota === 'max') return undefined;
  return quotaCpus(quota, period);
}

/** CPUs a cgroup v1 CFS quota allows (`cpu.cfs_quota_us` over `cpu.cfs_period_us`; -1 is none). */
export function parseCfsQuota(quota: string, period: string): number | undefined {
  return quotaCpus(quota.trim(), period.trim());
}

function quotaCpus(quota: string, period: string): number | undefined {
  if (!/^\d+$/.test(quota) || !/^\d+$/.test(period)) return undefined;
  const cpus = Number(quota) / Number(period);
  return Number.isFinite(cpus) && cpus > 0 ? cpus : undefined;
}

/** The cgroup v2 path of this process (the `0::<path>` line of `/proc/self/cgroup`). */
export function cgroupV2Path(procSelfCgroup: string): string | undefined {
  const line = procSelfCgroup.split('\n').find((entry) => entry.startsWith('0::'));
  const path = line?.slice(3).trim();
  return path?.startsWith('/') ? path : undefined;
}

/**
 * The CPU quota of this process's cgroup, best effort: the tightest `cpu.max` from its own
 * cgroup v2 group up to the root (a container sees its own group as the root), else a cgroup v1
 * CFS quota, else `undefined`. `read` throws for a file that is not there.
 */
export function cgroupCpuQuota(read: (path: string) => string): number | undefined {
  const attempt = (path: string) => {
    try {
      return read(path);
    } catch {
      return undefined;
    }
  };
  const root = '/sys/fs/cgroup';
  const own = cgroupV2Path(attempt('/proc/self/cgroup') ?? '') ?? '/';
  let tightest: number | undefined;
  const parts = own.split('/').filter(Boolean);
  for (let depth = parts.length; depth >= 0; depth--) {
    const dir = [root, ...parts.slice(0, depth)].join('/');
    const text = attempt(`${dir}/cpu.max`);
    const cpus = text === undefined ? undefined : parseCpuMax(text);
    if (cpus !== undefined && (tightest === undefined || cpus < tightest)) tightest = cpus;
  }
  if (tightest !== undefined) return tightest;
  for (const dir of [`${root}/cpu,cpuacct`, `${root}/cpu`]) {
    const quota = attempt(`${dir}/cpu.cfs_quota_us`);
    const period = attempt(`${dir}/cpu.cfs_period_us`);
    if (quota !== undefined && period !== undefined) {
      const cpus = parseCfsQuota(quota, period);
      if (cpus !== undefined) return cpus;
    }
  }
  return undefined;
}

/**
 * Whole CPUs this process can use: what the scheduler lets it run on (`availableParallelism`:
 * affinity, `--cpuset-cpus`), cut to a CPU quota rounded down (`--cpus`, which Node 24's
 * `availableParallelism` does not reflect), at least 1.
 */
export function usableCpus(parallelism: number, quota: number | undefined): number {
  const quotaCpus = quota === undefined ? Number.POSITIVE_INFINITY : Math.floor(quota);
  return Math.max(1, Math.min(Math.floor(parallelism), quotaCpus));
}

/**
 * Image jobs to run at once: the operator's override, else one per usable CPU up to
 * `limits.concurrency`, since two worst-case animated jobs sharing one core can reach the timeout.
 */
export function imageConcurrency(cpus: number, override?: number): number {
  if (override !== undefined) return override;
  return Math.max(1, Math.min(limits.concurrency, cpus));
}

export interface ImageWork {
  cpus: number;
  quota: number | undefined;
  jobs: number;
  threads: number;
}

/**
 * Sizes the image work to the machine, once at startup: the job queue's concurrency and libvips's
 * threads (lowered to the usable CPUs, never raised: musl builds of sharp start a thread per host
 * core, which a CPU quota then throttles, while glibc builds start at one).
 */
export function configureImageWork(
  options: {
    override?: number;
    parallelism?: number;
    quota?: number;
    read?: (path: string) => string;
  } = {},
): ImageWork {
  const quota =
    'quota' in options
      ? options.quota
      : cgroupCpuQuota(options.read ?? ((path) => readFileSync(path, 'utf8')));
  const cpus = usableCpus(options.parallelism ?? availableParallelism(), quota);
  const jobs = imageConcurrency(cpus, options.override);
  imageJobs.setConcurrency(jobs);
  if (sharp.concurrency() > cpus) sharp.concurrency(cpus);
  return { cpus, quota, jobs, threads: sharp.concurrency() };
}
