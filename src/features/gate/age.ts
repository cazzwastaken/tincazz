import { dayMs } from './config.js';

/** When an account created at `createdAt` is old enough for a minimum age of `days`. */
export const oldEnoughAt = (createdAt: number, days: number) => createdAt + days * dayMs;

/** Whether an account is younger than the gate's minimum age (never with the age check off). */
export function isTooYoung(createdAt: number, days: number, now: number): boolean {
  return days > 0 && now < oldEnoughAt(createdAt, days);
}
