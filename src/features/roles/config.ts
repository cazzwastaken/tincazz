export const alwaysRoles = {
  max: 10,
  restoreLimit: 5,
  restoreWindowMs: 600_000,
  // Under the hourly tick, so a tick that comes slightly early still runs the job.
  jobEveryMs: 3_300_000,
} as const;

export const roleTargets = ['humans', 'bots', 'both'] as const;
export type RoleTarget = (typeof roleTargets)[number];
