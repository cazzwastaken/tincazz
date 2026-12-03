export type ExemptAction = 'add' | 'remove';

export interface ExemptSelectId {
  action: ExemptAction;
  /** Who opened the select: only they may use it. */
  userId: string;
}

const pattern = /^hx:(add|remove):(\d{1,20})$/;

/** The ID of the channel select of `/settings halloffame exempt` and `unexempt`. */
export function encodeExemptSelectId(action: ExemptAction, userId: string): string {
  return `hx:${action}:${userId}`;
}

/** Decodes an exempt select ID; undefined for anything else. Never throws. */
export function decodeExemptSelectId(customId: string): ExemptSelectId | undefined {
  const match = pattern.exec(customId);
  return match ? { action: match[1] as ExemptAction, userId: match[2] as string } : undefined;
}
