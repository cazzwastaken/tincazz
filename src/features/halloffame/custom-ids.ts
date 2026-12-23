export type AllowAction = 'add' | 'remove';

export interface AllowSelectId {
  action: AllowAction;
  /** Who opened the select: only they may use it. */
  userId: string;
}

const pattern = /^ha:(add|remove):(\d{1,20})$/;

/** The ID of the channel select of `/settings halloffame allow` and `disallow`. */
export function encodeAllowSelectId(action: AllowAction, userId: string): string {
  return `ha:${action}:${userId}`;
}

/** Decodes an allow select ID; undefined for anything else. Never throws. */
export function decodeAllowSelectId(customId: string): AllowSelectId | undefined {
  const match = pattern.exec(customId);
  return match ? { action: match[1] as AllowAction, userId: match[2] as string } : undefined;
}
