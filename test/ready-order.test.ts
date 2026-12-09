import { container } from '@sapphire/framework';
import { beforeEach, expect, it, vi } from 'vitest';

const order: string[] = [];
const record =
  (name: string, result?: unknown) =>
  (..._args: unknown[]) => {
    order.push(name);
    return result;
  };

vi.mock('../src/features/moderation/recovery.js', () => ({
  recoverPendingCases: vi.fn(record('recoverPendingCases', [])),
  logRecoveredCases: vi.fn(record('logRecoveredCases', Promise.resolve())),
}));
vi.mock('../src/features/coinflip/index.js', () => ({
  restoreChallengeCards: record('restoreChallengeCards'),
}));
vi.mock('../src/features/gamba/index.js', () => ({
  loadGambaEmojis: record('loadGambaEmojis', Promise.resolve()),
}));
vi.mock('../src/features/backup/index.js', () => ({
  createDatabaseBackupJob: record('createDatabaseBackupJob'),
}));
vi.mock('../src/features/health/index.js', () => ({ startHeartbeat: record('startHeartbeat') }));
vi.mock('../src/features/giveaways/index.js', () => ({ startGiveaways: record('startGiveaways') }));
vi.mock('../src/features/gate/index.js', () => ({
  gatePanel: { ensureAll: record('gatePanel.ensureAll', Promise.resolve()) },
}));
vi.mock('../src/features/guilds/index.js', () => ({
  clearCachedMarks: record('clearCachedMarks'),
  createGuildCleanupJob: record('createGuildCleanupJob'),
}));
vi.mock('../src/features/halloffame/index.js', () => ({
  startHallOfFame: record('startHallOfFame'),
}));
vi.mock('../src/features/honeypot/index.js', () => ({
  ensureAllCards: record('ensureAllCards', Promise.resolve()),
}));
vi.mock('../src/features/members/job.js', () => ({
  createMemberReconcileJob: record('createMemberReconcileJob'),
}));
vi.mock('../src/features/presence/index.js', () => ({ startPresence: record('startPresence') }));
vi.mock('../src/features/roles/index.js', () => ({ alwaysRoleJob: {} }));
vi.mock('../src/features/scheduler/index.js', () => ({ startJobs: record('startJobs') }));
vi.mock('../src/features/settings/screening.js', () => ({ screeningJob: {} }));

beforeEach(() => {
  order.length = 0;
  container.db = {} as never;
  container.logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn() } as never;
});

it('recovers pending moderation cases before anything else runs at startup', async () => {
  const { ReadyListener } = await import('../src/listeners/ready.js');
  const listener = Object.create(ReadyListener.prototype) as InstanceType<typeof ReadyListener>;
  listener.run({
    user: { tag: 'bot#0' },
    guilds: { cache: new Map() },
    application: { emojis: { fetch: async () => new Map() } },
  } as never);
  expect(order[0]).toBe('recoverPendingCases');
  expect(order).toContain('logRecoveredCases');
  expect(order.indexOf('startJobs')).toBeGreaterThan(0);
});
