import { limits } from './config.js';
import { ImagingError, messages } from './errors.js';

interface Waiting {
  start: () => void;
}

/**
 * Runs image jobs with bounded concurrency, a bounded FIFO queue and one job per user.
 *
 * The timeout counts from when a task starts; the task gets its deadline (`performance.now()` ms),
 * so it can plan its work to finish before it. When it fires the signal is aborted and the caller
 * is rejected with `messages.timeout` at once, but a task that ignores the signal (a stuck sharp
 * call) keeps running. So the concurrency slot and the user's lock are both held until the task
 * actually settles: concurrency stays honest and a user cannot stack stuck jobs.
 */
export class ImageJobs {
  private concurrency: number;
  private readonly queueSize: number;
  private readonly timeoutMs: number;
  private running = 0;
  private settledJobs = 0;
  private refusedJobs = 0;
  private readonly waiting: Waiting[] = [];
  private readonly users = new Set<string>();

  constructor(options: { concurrency?: number; queueSize?: number; timeoutMs?: number } = {}) {
    this.concurrency = options.concurrency ?? limits.concurrency;
    this.queueSize = options.queueSize ?? limits.queueSize;
    this.timeoutMs = options.timeoutMs ?? limits.jobTimeoutMs;
  }

  /**
   * Changes how many jobs run at once (startup sizes it to the machine, `configureImageWork`).
   * Raising it starts waiting jobs at once; lowering it lets running jobs finish.
   */
  setConcurrency(concurrency: number): void {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError(`image job concurrency must be a whole number of 1 or more`);
    }
    this.concurrency = concurrency;
    this.startWaiting();
  }

  private startWaiting(): void {
    while (this.running < this.concurrency) {
      const next = this.waiting.shift();
      if (!next) return;
      next.start();
    }
  }

  get concurrent(): number {
    return this.concurrency;
  }

  get active(): number {
    return this.running;
  }

  get queued(): number {
    return this.waiting.length;
  }

  /** Jobs that ran and ended since startup, failed ones included. */
  get finished(): number {
    return this.settledJobs;
  }

  /** Jobs turned away since startup, for a busy user or a full queue. */
  get refused(): number {
    return this.refusedJobs;
  }

  private refuse(message: string): Promise<never> {
    this.refusedJobs++;
    return Promise.reject(new ImagingError(message));
  }

  run<T>(userId: string, task: (signal: AbortSignal, deadline: number) => Promise<T>): Promise<T> {
    if (this.users.has(userId)) return this.refuse(messages.busyUser);
    if (this.running >= this.concurrency && this.waiting.length >= this.queueSize) {
      return this.refuse(messages.busy);
    }
    this.users.add(userId);
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.running++;
        const controller = new AbortController();
        const deadline = performance.now() + this.timeoutMs;
        const timer = setTimeout(() => {
          controller.abort();
          reject(new ImagingError(messages.timeout));
        }, this.timeoutMs);
        let result: Promise<T>;
        try {
          result = task(controller.signal, deadline);
        } catch (error) {
          result = Promise.reject(error);
        }
        // Release before settling the caller, so a follow-up call from its continuation sees a
        // free slot and an unlocked user.
        const release = () => {
          clearTimeout(timer);
          this.users.delete(userId);
          this.running--;
          this.settledJobs++;
          this.startWaiting();
        };
        result.then(
          (value) => {
            release();
            resolve(value);
          },
          (error: unknown) => {
            release();
            reject(error);
          },
        );
      };
      if (this.running < this.concurrency) start();
      else this.waiting.push({ start });
    });
  }
}

export const imageJobs = new ImageJobs();
