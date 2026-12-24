export const alwaysRoles = {
  max: 10,
  restoreLimit: 5,
  restoreWindowMs: 600_000,
  jobEveryMs: 3_600_000,
  /** Members per page of the hourly job's member list (Discord's maximum). */
  jobPageSize: 1000,
} as const;

export const roleTargets = ['humans', 'bots', 'both'] as const;
export type RoleTarget = (typeof roleTargets)[number];
