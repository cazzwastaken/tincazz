/** The part of a logger shutdown needs. */
export interface ShutdownLogger {
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface ShutdownOptions {
  logger: ShutdownLogger;
  /** Disconnects from Discord and closes the database. */
  stop(): Promise<void>;
  exit(code: number): void;
  /** Gives up and exits when `stop` has not finished by then. */
  timeoutMs: number;
}

/**
 * Builds the shutdown routine. Only the first call does anything, so a second signal or an error
 * during shutdown neither runs `stop` twice nor skips the exit. A stuck `stop` cannot hang the
 * process past `timeoutMs`.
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
      await options.stop();
    } catch (error) {
      options.logger.error('Shutdown failed', error);
    }
    clearTimeout(timer);
    options.exit(code);
  };
}
