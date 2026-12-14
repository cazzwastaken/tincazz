import { container } from '@sapphire/framework';
import { honeypotConfig } from './config.js';

export interface DmWindow {
  max: number;
  windowMs: number;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** When each recent honeypot DM was sent, across every server. Lost on restart. */
    honeypotDmTimes?: number[];
  }
}

// Held on the container so every loaded copy of this module (pieces included) shares one state.
const times = (): number[] => {
  container.honeypotDmTimes ??= [];
  return container.honeypotDmTimes;
};

/**
 * Takes one DM from the bot-wide budget, or refuses when any window is full. A raid of hijacked
 * accounts would otherwise make the bot open dozens of DMs a minute, which Discord may treat as
 * spam from the bot itself.
 */
export function takeDm(
  now: number,
  windows: readonly DmWindow[] = honeypotConfig.dmBudget,
): boolean {
  const sent = times();
  const longest = Math.max(0, ...windows.map((w) => w.windowMs));
  while (sent.length > 0 && (sent[0] as number) <= now - longest) sent.shift();
  for (const { max, windowMs } of windows) {
    if (sent.filter((at) => at > now - windowMs).length >= max) return false;
  }
  sent.push(now);
  return true;
}

export function resetDmBudget(): void {
  times().length = 0;
}
