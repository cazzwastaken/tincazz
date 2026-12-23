import { Listener } from '@sapphire/framework';

// What a shutdown waits for and stops. One bot per process, so module state.
const running = new Set<Promise<unknown>>();
const stoppers: (() => void)[] = [];
let stopping = false;

/** Makes a shutdown wait for `work` before the database closes. Returns `work`. */
export function track<T>(work: Promise<T>): Promise<T> {
  running.add(work);
  const done = () => void running.delete(work);
  work.then(done, done);
  return work;
}

/** Resolves once no tracked work is left, work started while waiting included. */
async function idle(): Promise<void> {
  while (running.size > 0) await Promise.allSettled(running);
}

/**
 * Tracks every listener run of pieces constructed from now on, so call it before `client.login`.
 * Sapphire runs commands (slash, context menu and prefix) and component and modal handlers inside
 * its own listeners, and has no finish event for handlers, so this is the one place that sees them
 * all. `_run` is private to Sapphire: `test/shutdown.test.ts` fails if an upgrade renames it.
 * Returns a function that undoes it.
 */
export function trackListeners(): () => void {
  const prototype = Listener.prototype as unknown as {
    _run(...args: unknown[]): Promise<void>;
  };
  const original = prototype._run;
  prototype._run = function (this: unknown, ...args: unknown[]) {
    return track(original.apply(this, args));
  };
  return () => {
    prototype._run = original;
  };
}

/**
 * Registers the stop function of a timer, which a shutdown calls before it waits; once one has
 * begun it is called at once (`clientReady` can still fire after the gateway closed).
 */
export function stopOnShutdown(stop: () => void): void {
  if (stopping) stop();
  else stoppers.push(stop);
}

/** Stops every registered timer, so no new job starts. */
export function stopTimers(): void {
  stopping = true;
  for (const stop of stoppers.splice(0)) stop();
}

/** The part of a logger shutdown needs. */
export interface ShutdownLogger {
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface ShutdownOptions {
  logger: ShutdownLogger;
  /** Stops taking new work: closes the gateway and stops the timers. */
  stopIntake(): Promise<void>;
  /** Destroys the client and closes the database. */
  close(): Promise<void>;
  exit(code: number): void;
  /** How long to wait for work in flight before closing anyway. Below `timeoutMs`. */
  drainMs: number;
  /** Gives up and exits when the whole shutdown has not finished by then. */
  timeoutMs: number;
}

/** Stops the intake and waits for the tracked work, for at most `drainMs`. */
async function drain({ logger, stopIntake, drainMs }: ShutdownOptions): Promise<void> {
  const quiet = stopIntake()
    .catch((error) => logger.error('Shutdown failed', error))
    .then(idle)
    .then(() => true);
  let timer: NodeJS.Timeout | undefined;
  // Not unref'd: with the gateway closed, this keeps the process alive until the database closes.
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, drainMs, false);
  });
  if (!(await Promise.race([quiet, late]))) {
    logger.info(`Still busy after ${drainMs} ms, cutting the rest off`);
  }
  clearTimeout(timer);
}

/**
 * Builds the shutdown routine. Only the first call does anything, so a second signal or an error
 * during shutdown neither runs it twice nor skips the exit. An uncaught exception closes at once,
 * without waiting for work: the process state is unknown. A stuck stop cannot hang the process
 * past `timeoutMs`.
 */
export function createShutdown(
  options: ShutdownOptions,
): (reason: string, code: number) => Promise<void> {
  let started = false;
  return async (reason, code) => {
    if (started) return;
    started = true;
    options.logger.info(`Shutting down (${reason})`);
    const timer = setTimeout(() => {
      options.logger.error(`Shutdown did not finish in ${options.timeoutMs} ms, exiting anyway`);
      options.exit(code === 0 ? 1 : code);
    }, options.timeoutMs);
    timer.unref();
    try {
      if (reason !== 'uncaughtException') await drain(options);
      await options.close();
    } catch (error) {
      options.logger.error('Shutdown failed', error);
    }
    clearTimeout(timer);
    options.exit(code);
  };
}
