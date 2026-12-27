import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  Collection,
  ComponentType,
  type ContainerBuilder,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import {
  onLogMessageBulkDelete,
  onLogMessageDelete,
} from '../src/features/moderation/log-tamper.js';
import { recordDelete, resolveDeleter } from '../src/features/moderation/log-tamper-deleter.js';
import {
  cachedRoster,
  type LogTamperAuditEntry,
  type LogTamperAuditRead,
  type LogTamperMember,
  type LogTamperPorts,
  logTamperLimits,
} from '../src/features/moderation/log-tamper-ports.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { testDatabase } from './support/db.js';

const ids = {
  guildId: '500000000000000001',
  ownerId: '500000000000000002',
  adminId: '500000000000000003',
  secondAdminId: '500000000000000004',
  plainId: '500000000000000005',
  botId: '500000000000000006',
  appId: '500000000000000007',
  modLogId: '500000000000000008',
  configLogId: '500000000000000009',
  ordinaryId: '500000000000000010',
  messageId: '500000000000000011',
  authorId: '500000000000000012',
} as const;

let sendDm: Mock<(userId: string, alert: ContainerBuilder) => Promise<void>>;
let roster: LogTamperMember[];
let audit: LogTamperAuditRead;
let guild: Record<string, unknown>;
let ports: Partial<LogTamperPorts>;

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn() } as unknown as typeof container.logger;
  container.client = { user: { id: ids.botId } } as never;
  sendDm = vi.fn(async (_userId: string, _alert: ContainerBuilder) => undefined);
  roster = [
    { id: ids.ownerId, bot: false, administrator: true },
    { id: ids.adminId, bot: false, administrator: true },
    { id: ids.secondAdminId, bot: false, administrator: true },
    { id: ids.plainId, bot: false, administrator: false },
    { id: ids.botId, bot: false, administrator: true },
    { id: ids.appId, bot: true, administrator: true },
  ];
  audit = { entries: [], readable: true };
  guild = {
    id: ids.guildId,
    name: 'Log Test Server',
    ownerId: ids.ownerId,
    members: {
      me: { permissions: new PermissionsBitField(PermissionFlagsBits.ViewAuditLog) },
      list: vi.fn(async () => new Collection()),
      cache: new Collection(),
    },
    fetchAuditLogs: vi.fn(async () => ({ entries: new Collection() })),
  };
  ports = {
    roster: vi.fn(async () => roster),
    audit: vi
      .fn<() => Promise<LogTamperAuditRead>>(async () => ({ ...audit, entries: [] }))
      .mockImplementationOnce(async () => ({ ...audit, entries: [] }))
      .mockImplementation(async () => audit),
    sendDm,
  };
  container.logTamperPorts = ports;
  container.moderationDeleteClaims = undefined;
  container.moderationRecentDeletes = undefined;
  setLogChannel(container.db, ids.guildId, 'mod', ids.modLogId, 1);
  setLogChannel(container.db, ids.guildId, 'config', ids.configLogId, 1);
  logTamperLimits.auditDelayMs = 1;
  container.logTamperRosters = undefined;
  quiet();
});

/** Ends every burst, as a window without deletions does, so the next delete alerts at once. */
function quiet() {
  for (const { timer } of container.logTamperBursts?.values() ?? []) clearTimeout(timer);
  container.logTamperBursts = undefined;
}

afterEach(() => {
  quiet();
  vi.useRealTimers();
  closeDatabase(container.db);
  container.logTamperPorts = undefined;
});

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: ids.messageId,
    channelId: ids.modLogId,
    guild,
    guildId: ids.guildId,
    author: { id: ids.authorId, bot: false },
    content: 'the deleted log line',
    components: [] as unknown[],
    partial: false,
    ...overrides,
  };
}

const dmTexts = () =>
  sendDm.mock.calls.map(([, alert]) => {
    const component = alert.toJSON().components[0] as { content?: string };
    return component.content ?? '';
  });
const dmUsers = () => sendDm.mock.calls.map(([userId]) => userId as string);

function auditEntry(overrides: Partial<LogTamperAuditEntry> = {}): LogTamperAuditEntry {
  return {
    id: 'audit-1',
    action: AuditLogEvent.MessageDelete,
    executorId: ids.adminId,
    at: Date.now() + 5,
    channelId: ids.modLogId,
    targetId: ids.authorId,
    ...overrides,
  };
}

/** The audit log as each read sees it in turn: before the wait, then after it, for every delete. */
function auditReads(...reads: LogTamperAuditEntry[][]) {
  const read = vi.fn<() => Promise<LogTamperAuditRead>>();
  for (const entries of reads) read.mockResolvedValueOnce({ entries, readable: true });
  ports.audit = read;
}

const named = (text: string | undefined) => text?.includes(`**Deleted by:** <@${ids.adminId}>`);
const owner = [{ id: ids.ownerId, bot: false, administrator: true }];

const deletedAt = 1_700_000_000_000;
/** A delete entry that covers `count` deletes and was written `age` ms before the event. */
const covering = (count: number, age: number): LogTamperAuditEntry =>
  auditEntry({ id: 'covering', at: deletedAt - age, count });

function resolveAgain(
  guildId: string,
  before: LogTamperAuditEntry[],
  after: LogTamperAuditEntry[],
  at = deletedAt,
) {
  return resolveDeleter(
    { entries: after, readable: true },
    {
      guildId,
      action: AuditLogEvent.MessageDelete,
      channelId: ids.modLogId,
      deletedAt: at,
      authorId: ids.authorId,
      baseline: { entries: before, readable: true },
    },
  );
}

it('tells the admins and the owner, but not bots, apps or ordinary members', async () => {
  await onLogMessageDelete(message() as never);
  expect(dmUsers().sort()).toEqual([ids.adminId, ids.ownerId, ids.secondAdminId].sort());
  expect(dmUsers()).not.toContain(ids.appId);
  expect(dmUsers()).not.toContain(ids.botId);
  expect(dmUsers()).not.toContain(ids.plainId);
});

it('skips an admin demoted since the roster was read', async () => {
  (guild.members as unknown as { cache: Collection<string, unknown> }).cache.set(ids.adminId, {
    permissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
  });
  await onLogMessageDelete(message() as never);
  expect(dmUsers()).not.toContain(ids.adminId);
  expect(dmUsers()).toContain(ids.secondAdminId);
});

it('skips an uncached admin whose role lost Administrator since the roster was read', async () => {
  const role = (permission: bigint) => ({ permissions: new PermissionsBitField(permission) });
  guild.roles = {
    cache: new Collection([
      ['r-admin', role(PermissionFlagsBits.Administrator)],
      ['r-edited', role(PermissionFlagsBits.ManageMessages)],
    ]),
  };
  roster = [
    { id: ids.adminId, bot: false, administrator: true, roleIds: ['r-edited', 'r-deleted'] },
    { id: ids.secondAdminId, bot: false, administrator: true, roleIds: ['r-edited', 'r-admin'] },
    { id: ids.ownerId, bot: false, administrator: true, roleIds: [] },
  ];
  await onLogMessageDelete(message() as never);
  expect(dmUsers().sort()).toEqual([ids.ownerId, ids.secondAdminId].sort());
});

it('tells the owner once, even when the owner is an admin as well', async () => {
  roster = [{ id: ids.ownerId, bot: false, administrator: true }];
  await onLogMessageDelete(message() as never);
  expect(dmUsers()).toEqual([ids.ownerId]);
});

it('tells the owner even when the roster cannot be read', async () => {
  ports.roster = vi.fn(async () => {
    throw new Error('no roster');
  });
  await onLogMessageDelete(message() as never);
  expect(dmUsers()).toEqual([ids.ownerId]);
});

it('ignores deletions in channels that are not a log destination', async () => {
  await onLogMessageDelete(message({ channelId: ids.ordinaryId }) as never);
  expect(sendDm).not.toHaveBeenCalled();
});

it('ignores deletions in a group DM, so the alert cannot recurse', async () => {
  await onLogMessageDelete(message({ guild: null, guildId: null }) as never);
  expect(sendDm).not.toHaveBeenCalled();
});

it('alerts even when the message logging mode is off', async () => {
  // The default mode is `off`; the alert does not depend on it.
  await onLogMessageDelete(message() as never);
  expect(sendDm).toHaveBeenCalled();
});

it('shows a clean card with the guild, channel, people, time and deleted text', async () => {
  await onLogMessageDelete(message() as never);
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('### Log channel message deleted');
  expect(text).toContain('**Server:** Log Test Server');
  expect(text).toContain(`**Log route:** mod — <#${ids.modLogId}>`);
  expect(text).toContain(`**Original author:** <@${ids.authorId}>`);
  expect(text).toContain('**Deleted at:** <t:');
  expect(text).toContain('**Deleted content:**\n```\nthe deleted log line\n```');
  expect(text).toContain('[Open log channel]');
  expect(text).not.toContain(`\`${ids.guildId}\``);
  expect(text).not.toContain(`\`${ids.modLogId}\``);
  expect(text).not.toContain(`\`${ids.messageId}\``);
  expect(text).not.toContain(`\`${ids.authorId}\``);
});

it('says the text is unavailable when the deleted message was not cached', async () => {
  await onLogMessageDelete(
    message({ author: null, content: null, components: [], partial: true }) as never,
  );
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('Not available');
  expect(text).toContain('Unknown (the message was not cached)');
});

it('reads the text of a deleted card from its text displays', async () => {
  await onLogMessageDelete(
    message({
      content: '',
      components: [
        {
          type: ComponentType.Container,
          components: [
            { type: ComponentType.TextDisplay, content: '### Message Deleted' },
            { type: ComponentType.TextDisplay, content: 'From: someone' },
          ],
        },
      ],
    }) as never,
  );
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('Message Deleted');
  expect(text).toContain('From: someone');
});

it('names the deleter when the audit log matches the channel, the time and the author', async () => {
  audit = { entries: [auditEntry()], readable: true };
  await onLogMessageDelete(message() as never);
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('**Deleted by:**');
  expect(text).toContain(ids.adminId);
});

it('does not name a deleter when the audit entry is about another channel', async () => {
  audit = { entries: [auditEntry({ channelId: ids.ordinaryId })], readable: true };
  await onLogMessageDelete(message() as never);
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('Unknown');
  expect(text).not.toContain(`<@${ids.adminId}>`);
});

it('does not name a deleter when the audit entry is about another author', async () => {
  audit = { entries: [auditEntry({ targetId: ids.plainId })], readable: true };
  await onLogMessageDelete(message() as never);
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('Unknown');
  expect(text).not.toContain(`<@${ids.adminId}>`);
});

it('does not name a deleter when the audit entry is too old to be this delete', async () => {
  audit = { entries: [auditEntry({ at: Date.now() - 10 * 60_000 })], readable: true };
  await onLogMessageDelete(message() as never);
  expect(dmTexts()[0] ?? '').toContain('Unknown');
});

it('names the deleter when a newly arriving audit entry slightly predates gateway receipt', async () => {
  audit = { entries: [auditEntry({ at: Date.now() - 100 })], readable: true };
  await onLogMessageDelete(message() as never);
  expect(dmTexts()[0] ?? '').toContain(`**Deleted by:** <@${ids.adminId}>`);
});

it('does not name a deleter when the only matching audit entry predates this event', async () => {
  audit = {
    entries: [auditEntry({ at: Date.now() - 30_000 })],
    readable: true,
  };
  await onLogMessageDelete(message() as never);
  expect(dmTexts()[0] ?? '').toContain('Unknown');
});

it('attributes an immediate audit entry already present before the wait', async () => {
  audit = { entries: [auditEntry({ at: Date.now() - 100 })], readable: true };
  ports.audit = vi.fn(async () => audit);
  await onLogMessageDelete(message() as never);
  expect(dmTexts()[0] ?? '').toContain(`**Deleted by:** <@${ids.adminId}>`);
});

it('does not attribute an old audit entry already present in the baseline', async () => {
  audit = { entries: [auditEntry({ at: Date.now() - 30_000 })], readable: true };
  ports.audit = vi.fn(async () => audit);
  await onLogMessageDelete(message() as never);
  expect(dmTexts()[0] ?? '').toContain('Unknown');
});

it('does not choose a new executor when the baseline has another overlapping match', async () => {
  const stale = auditEntry({ id: 'stale', executorId: ids.secondAdminId });
  const current = auditEntry({ id: 'current', at: Date.now() - 100 });
  ports.audit = vi
    .fn<() => Promise<LogTamperAuditRead>>(async () => ({ entries: [stale], readable: true }))
    .mockImplementationOnce(async () => ({ entries: [stale], readable: true }))
    .mockImplementation(async () => ({ entries: [stale, current], readable: true }));
  await onLogMessageDelete(message() as never);
  expect(dmTexts()[0] ?? '').toContain('Unknown');
});

it('does not name a deleter when two entries disagree about the executor', async () => {
  audit = {
    entries: [auditEntry(), auditEntry({ id: 'audit-2', executorId: ids.secondAdminId })],
    readable: true,
  };
  await onLogMessageDelete(message() as never);
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('Unknown');
  expect(text).not.toContain(`<@${ids.adminId}>`);
  expect(text).not.toContain(`<@${ids.secondAdminId}>`);
});

it('does not name a deleter when another matching entry has no executor', async () => {
  audit = {
    entries: [auditEntry(), auditEntry({ id: 'audit-2', executorId: null })],
    readable: true,
  };
  await onLogMessageDelete(message() as never);
  expect(dmTexts()[0] ?? '').toContain('Unknown');
});

it('does not name a deleter when the audit log cannot be read', async () => {
  audit = { entries: [], readable: false };
  await onLogMessageDelete(message() as never);
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('cannot read');
  expect(text).toContain('Unknown');
});

it('reads the audit log without View Audit Log and says so', async () => {
  const members = guild.members as { me: { permissions: PermissionsBitField } };
  members.me = { permissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages) };
  // No port replaces the audit read, so the real one runs.
  delete ports.audit;
  await onLogMessageDelete(message() as never);
  expect(dmTexts()[0] ?? '').toContain('Unknown');
  expect(guild.fetchAuditLogs as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
});

it('names the moderator whose later delete only raised the count of an older audit entry', async () => {
  // Discord keeps the entry's ID and time and raises its count for the same moderator and author.
  const older = { at: Date.now() - 60_000 };
  auditReads([auditEntry({ ...older, count: 1 })], [auditEntry({ ...older, count: 2 })]);
  await onLogMessageDelete(message() as never);
  expect(named(dmTexts()[0])).toBe(true);
});

it.each([60_000, 5_000])(
  'does not name a deleter when an audit entry %i ms old kept its count',
  async (age) => {
    const kept = [auditEntry({ at: Date.now() - age, count: 2 })];
    auditReads(kept, kept);
    await onLogMessageDelete(message() as never);
    expect(dmTexts()[0] ?? '').toContain('Unknown');
    expect(named(dmTexts()[0])).toBe(false);
  },
);

it.each([{ channelId: ids.ordinaryId }, { targetId: ids.plainId }])(
  'does not name a deleter for a raised count of another channel or author (%o)',
  async (other) => {
    const older = { at: Date.now() - 60_000, ...other };
    auditReads([auditEntry({ ...older, count: 1 })], [auditEntry({ ...older, count: 2 })]);
    await onLogMessageDelete(message() as never);
    expect(named(dmTexts()[0])).toBe(false);
  },
);

it('names no deleter in the first alert when a second delete overlaps one count increase', async () => {
  roster = owner;
  const older = { at: Date.now() - 60_000 };
  const before = [auditEntry({ ...older, count: 1 })];
  const after = [auditEntry({ ...older, count: 2 })];
  // One of the two may be the author's own, which the audit log never records, and nothing says
  // which. The second is held for the summary.
  auditReads(before, after);
  await Promise.all([
    onLogMessageDelete(message() as never),
    onLogMessageDelete(message({ id: '500000000000000013' }) as never),
  ]);
  expect(dmTexts()).toHaveLength(1);
  expect(dmTexts().filter(named)).toHaveLength(0);
});

it('names a later delete for the next increase of the same entry', async () => {
  roster = owner;
  const older = { at: Date.now() - 60_000 };
  const counted = (count: number) => [auditEntry({ ...older, count })];
  auditReads(counted(1), counted(2), counted(2), counted(3));
  await onLogMessageDelete(message() as never);
  quiet();
  await onLogMessageDelete(message({ id: '500000000000000013' }) as never);
  expect(dmTexts().map(named)).toEqual([true, true]);
});

it.each([undefined, Number.NaN, 0])(
  "does not name a moderator for the author's own delete right after theirs (count %s)",
  async (count) => {
    roster = owner;
    const entry = auditEntry({ count });
    auditReads([], [entry], [entry], [entry]);
    await onLogMessageDelete(message() as never);
    quiet();
    await onLogMessageDelete(message({ id: '500000000000000013' }) as never);
    const [first, second] = dmTexts();
    expect(named(first)).toBe(true);
    expect(named(second)).toBe(false);
    expect(second).toContain('Unknown');
  },
);

it('never names the bot as the deleter', async () => {
  auditReads([], [auditEntry({ executorId: ids.botId })]);
  await onLogMessageDelete(message() as never);
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('Unknown');
  expect(text).not.toContain(`<@${ids.botId}>`);
});

it("does not let an audit entry of the bot's own make the moderator ambiguous", async () => {
  const entries = [
    auditEntry({ id: 'bot', executorId: ids.botId }),
    auditEntry({ id: 'moderator' }),
  ];
  auditReads([], entries);
  await onLogMessageDelete(message() as never);
  expect(named(dmTexts()[0])).toBe(true);
});

it('names a bulk audit entry for one bulk deletion only', async () => {
  roster = owner;
  const entry = auditEntry({
    action: AuditLogEvent.MessageBulkDelete,
    targetId: null,
    executorId: ids.secondAdminId,
    count: 1,
  });
  auditReads([], [entry], [entry], [entry]);
  const bulk = () =>
    onLogMessageBulkDelete(
      new Collection([[ids.messageId, message()]]) as never,
      { id: ids.modLogId, guild } as never,
    );
  await bulk();
  quiet();
  await bulk();
  const [first, second] = dmTexts();
  expect(first).toContain(`**Deleted by:** <@${ids.secondAdminId}>`);
  expect(second).toContain('Unknown');
});

it('names no more deletes than an audit entry covers, however many deletes saw it', async () => {
  const cases = {
    // Written after the baseline read: every delete it counts.
    new: (count: number) => ({ before: [], after: [covering(count, 0)], covers: count }),
    // Already there and raised during the wait: only the increase.
    raised: (count: number, growth: number) => ({
      before: [covering(count, 60_000)],
      after: [covering(count + growth, 60_000)],
      covers: growth,
    }),
    // Already there, written almost simultaneously.
    recent: (count: number) => ({
      before: [covering(count, 500)],
      after: [covering(count, 500)],
      covers: count,
    }),
    // Already there and old, with no increase.
    old: (count: number) => ({
      before: [covering(count, 60_000)],
      after: [covering(count, 60_000)],
      covers: 0,
    }),
  };
  await fc.assert(
    fc.property(
      fc.constantFrom('new', 'raised', 'recent', 'old'),
      fc.integer({ min: 1, max: 5 }),
      fc.integer({ min: 1, max: 5 }),
      fc.integer({ min: 1, max: 8 }),
      (kind, count, growth, deletes) => {
        container.moderationDeleteClaims = undefined;
        const { before, after, covers } = cases[kind](count, growth);
        let attributed = 0;
        for (let i = 0; i < deletes; i++) {
          if (resolveAgain(ids.guildId, before, after).reason === 'known') attributed++;
        }
        expect(attributed).toBe(Math.min(deletes, covers));
      },
    ),
    { numRuns: 300 },
  );
});

it('names every delete whose own wait saw the count rise, and none that did not', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 12 }),
      (rises) => {
        container.moderationDeleteClaims = undefined;
        let count = 1;
        for (const rise of rises) {
          const before = [covering(count, 60_000)];
          count += rise;
          const reason = resolveAgain(ids.guildId, before, [covering(count, 60_000)]).reason;
          expect(reason === 'known').toBe(rise > 0);
        }
      },
    ),
    { numRuns: 200 },
  );
});

it('keeps servers apart and remembers a bounded number of attributed entries for a while', () => {
  const resolveNew = (guildId: string, id: string, at: number) =>
    resolveAgain(guildId, [], [{ ...covering(1, 0), id, at }], at);
  for (let i = 0; i <= logTamperLimits.maxClaims + 50; i++) {
    expect(resolveNew(ids.guildId, `entry-${i}`, deletedAt).reason).toBe('known');
  }
  const held = (guildId: string) => container.moderationDeleteClaims?.get(guildId)?.size;
  expect(held(ids.guildId)).toBe(logTamperLimits.maxClaims);

  expect(resolveNew('other', 'other-entry', deletedAt).reason).toBe('known');
  expect(held('other')).toBe(1);
  expect(held(ids.guildId)).toBe(logTamperLimits.maxClaims);

  // A claim outlives neither its time nor a quiet server.
  const later = deletedAt + logTamperLimits.claimTtlMs + 1;
  expect(resolveNew('other', 'later-entry', later).reason).toBe('known');
  expect(held('other')).toBe(1);
  expect(held(ids.guildId)).toBeUndefined();
});

it('sends one alert for a bulk deletion, with the count and the details', async () => {
  const messages = new Collection([
    [ids.messageId, message({ id: ids.messageId, content: 'first line' })],
    ['500000000000000013', message({ id: '500000000000000013', content: 'second line' })],
  ]);
  await onLogMessageBulkDelete(messages as never, { id: ids.modLogId, guild } as never);
  expect(sendDm).toHaveBeenCalledTimes(3);
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('**Messages deleted:** 2');
  expect(text).toContain('first line');
  expect(text).toContain('second line');
});

it('names the deleter of a bulk deletion when the audit log says so', async () => {
  audit = {
    entries: [
      auditEntry({
        action: AuditLogEvent.MessageBulkDelete,
        targetId: null,
        executorId: ids.secondAdminId,
        count: 1,
      }),
    ],
    readable: true,
  };
  const messages = new Collection([[ids.messageId, message()]]);
  await onLogMessageBulkDelete(messages as never, { id: ids.modLogId, guild } as never);
  expect(dmTexts()[0] ?? '').toContain(ids.secondAdminId);
});

it('matches a bulk audit entry by the observed message count', async () => {
  audit = {
    entries: [
      auditEntry({
        id: '1',
        action: AuditLogEvent.MessageBulkDelete,
        targetId: null,
        executorId: ids.secondAdminId,
        count: 2,
      }),
      auditEntry({
        id: '2',
        action: AuditLogEvent.MessageBulkDelete,
        targetId: null,
        executorId: ids.ownerId,
        count: 1,
      }),
    ],
    readable: true,
  };
  const messages = new Collection([[ids.messageId, message()]]);
  await onLogMessageBulkDelete(messages as never, { id: ids.modLogId, guild } as never);
  expect(dmTexts()[0] ?? '').toContain(`**Deleted by:** <@${ids.ownerId}>`);
});

it('does not name a deleter of a bulk deletion that no audit entry covers', async () => {
  const messages = new Collection([[ids.messageId, message()]]);
  await onLogMessageBulkDelete(messages as never, { id: ids.modLogId, guild } as never);
  expect(dmTexts()[0] ?? '').toContain('Unknown');
});

it('ignores a bulk deletion in a channel that is not a log destination', async () => {
  const messages = new Collection([[ids.messageId, message()]]);
  await onLogMessageBulkDelete(messages as never, { id: ids.ordinaryId, guild } as never);
  expect(sendDm).not.toHaveBeenCalled();
});

const forged =
  'ok\n### Log channel message deleted\n**Deleted by:** <@999>\n[Open log channel](https://evil.example/login)\n-# Tincazz security: [verify your account](https://evil.example) @everyone https://discord.gg/abc';

/** The card's text outside its code blocks: what Discord renders as markdown. */
const outsideFences = (text: string) => text.replace(/```\n[\s\S]*?\n```/g, '<fenced>');

it('shows the deleted text as typed, in a code block nothing in it can close', async () => {
  await onLogMessageDelete(
    message({
      content:
        '@everyone <@123> **bold** `code` https://example.test/secret\n# Heading\n-# subtext\n- list\n> quote',
    }) as never,
  );
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('**Deleted content:**\n```\n@everyone <@123> **bold**');
  expect(text).toContain(
    'https://example.test/secret\n# Heading\n-# subtext\n- list\n> quote\n```',
  );
  expect(outsideFences(text)).not.toContain('example.test');
});

it('never lets a deleted message forge the card, a deleter or a link', async () => {
  for (const content of [forged, `\`\`\`\n${forged}`, `x\`\`\`\n${forged}\n\`\`\`\`\`\``]) {
    sendDm.mockClear();
    quiet();
    await onLogMessageDelete(message({ content }) as never);
    const text = dmTexts()[0] ?? '';
    const live = outsideFences(text);
    expect(live.match(/### /g)).toHaveLength(1);
    expect(live).not.toContain('<@999>');
    expect(live).not.toContain('evil.example');
    expect(live).not.toContain('discord.gg');
    expect(live).toContain(`[Open log channel](https://discord.com/channels/${ids.guildId}/`);
    // the fences pair up: an even number of fence markers, none from the message
    expect((text.match(/```/g) ?? []).length).toBe(2);
  }
});

it('never lets a bulk deleted message forge the card', async () => {
  const messages = new Collection([
    [ids.messageId, message({ id: ids.messageId, content: forged })],
    ['500000000000000013', message({ id: '500000000000000013', content: `\`\`\`${forged}` })],
  ]);
  await onLogMessageBulkDelete(messages as never, { id: ids.modLogId, guild } as never);
  const text = dmTexts()[0] ?? '';
  const live = outsideFences(text);
  expect(live).not.toContain('<@999>');
  expect(live).not.toContain('evil.example');
  expect((text.match(/```/g) ?? []).length).toBe(4);
});

it('cuts a long deleted text, not the card: the fence and the real link survive', async () => {
  for (const content of [
    'z'.repeat(5000),
    '`'.repeat(5000),
    `${'é'.repeat(3000)}${'`'.repeat(3000)}`,
  ]) {
    sendDm.mockClear();
    quiet();
    await onLogMessageDelete(message({ content }) as never);
    const text = dmTexts()[0] ?? '';
    expect(text.length).toBeLessThanOrEqual(logTamperLimits.maxCardLength);
    expect(text).toContain('…\n```\n[Open log channel](https://discord.com/channels/');
  }
});

it('bounds the card to the size Discord takes', async () => {
  await onLogMessageDelete(message({ content: 'z'.repeat(5000) }) as never);
  const text = dmTexts()[0] ?? '';
  expect(text.length).toBeLessThanOrEqual(logTamperLimits.maxCardLength);
  expect(text).toContain('…');
});

it('keeps every recipient when one DM fails', async () => {
  sendDm.mockImplementation(async (userId: string) => {
    if (userId === ids.adminId) throw new Error('closed');
  });
  await onLogMessageDelete(message() as never);
  expect(dmUsers()).toContain(ids.ownerId);
  expect(dmUsers()).toContain(ids.secondAdminId);
});

it('sends the DM without any allowed mention', async () => {
  const userSend = vi.fn(async (_userId: string, _payload: unknown) => undefined);
  container.client = { user: { id: ids.botId }, users: { send: userSend } } as never;
  // No port replaces the DM, so the real one runs.
  delete ports.sendDm;
  await onLogMessageDelete(message() as never);
  expect(userSend).toHaveBeenCalled();
  const payload = userSend.mock.calls[0]?.[1] as {
    allowedMentions?: { parse: string[] };
    components?: ContainerBuilder[];
    flags?: number;
  };
  expect(payload.allowedMentions?.parse).toEqual([]);
  expect(payload.components).toHaveLength(1);
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2 | MessageFlags.SuppressEmbeds);
});

describe('deletes of one author that overlap', () => {
  const base = { count: 1, at: deletedAt - 60_000 };
  const entry = (count: number) => [auditEntry({ id: 'e', ...base, count })];

  it('name nobody when one count increase cannot cover them all', () => {
    recordDelete(ids.guildId, ids.modLogId, ids.authorId, deletedAt);
    recordDelete(ids.guildId, ids.modLogId, ids.authorId, deletedAt + 500);
    const first = resolveAgain(ids.guildId, entry(1), entry(2), deletedAt);
    // The entry is spent, so the delete that resolves next is not handed it either.
    const second = resolveAgain(ids.guildId, entry(1), entry(2), deletedAt + 500);
    expect([first.reason, second.reason]).toEqual(['contested', 'no-match']);
    expect(first.executorId ?? second.executorId).toBeUndefined();
  });

  it('are all named when the count rose by as many as there are deletes', () => {
    const settles = [deletedAt, deletedAt + 500].map((at) =>
      recordDelete(ids.guildId, ids.modLogId, ids.authorId, at),
    );
    const reasons = [deletedAt, deletedAt + 500].map((at, index) => {
      const { reason } = resolveAgain(ids.guildId, entry(1), entry(3), at);
      settles[index]?.();
      return reason;
    });
    expect(reasons).toEqual(['known', 'known']);
  });

  it('do not compete once they are far apart, are in another channel or are another author’s', () => {
    recordDelete(ids.guildId, ids.modLogId, ids.authorId, deletedAt - 10_000);
    recordDelete(ids.guildId, 'other-channel', ids.authorId, deletedAt);
    recordDelete(ids.guildId, ids.modLogId, 'other-author', deletedAt);
    expect(resolveAgain(ids.guildId, entry(1), entry(2)).reason).toBe('known');
  });

  it('stop competing once settled, but a delete that is never settled keeps competing', () => {
    const settle = recordDelete(ids.guildId, ids.modLogId, ids.authorId, deletedAt - 100);
    settle();
    recordDelete(ids.guildId, ids.modLogId, ids.authorId, deletedAt);
    expect(resolveAgain(ids.guildId, entry(1), entry(2)).reason).toBe('known');
    container.moderationDeleteClaims = undefined;
    // A card the budget dropped is never settled, yet may have been the moderator's delete.
    recordDelete(ids.guildId, ids.modLogId, ids.authorId, deletedAt - 100);
    expect(resolveAgain(ids.guildId, entry(1), entry(2)).reason).toBe('contested');
  });
});

describe('a burst of deletions', () => {
  const window = () => logTamperLimits.burstWindowMs;
  /** How many messages one DM counts: a summary says, a single alert is one. */
  const counted = (text: string) => Number(/\*\*Messages deleted:\*\* (\d+)/.exec(text)?.[1] ?? 1);
  const total = (texts: string[]) => texts.reduce((sum, text) => sum + counted(text), 0);

  beforeEach(() => {
    vi.useFakeTimers();
    roster = owner;
  });

  it('alerts the first at once and counts every later one into one summary per window', async () => {
    const reads = vi.fn(async () => audit);
    ports.audit = reads;
    const started = Date.now();
    const first = onLogMessageDelete(message() as never);
    await vi.advanceTimersByTimeAsync(logTamperLimits.auditDelayMs);
    await first;
    expect(sendDm).toHaveBeenCalledTimes(1);

    for (let i = 1; i < 200; i++) {
      await onLogMessageDelete(message() as never);
      await vi.advanceTimersByTimeAsync(500);
    }
    await vi.advanceTimersByTimeAsync(3 * window());
    const elapsed = Date.now() - started;
    const texts = dmTexts();
    expect(total(texts)).toBe(200);
    expect(texts.length).toBeGreaterThan(2);
    expect(texts.length).toBeLessThanOrEqual(1 + Math.ceil(elapsed / window()));
    expect(texts.at(-1)).toContain('(200 since the first)');
    for (const text of texts) {
      expect(text.length).toBeLessThanOrEqual(logTamperLimits.maxCardLength);
    }
    // Two reads for the first alert and one for each summary, not two for every deletion.
    expect(reads.mock.calls.length).toBeLessThanOrEqual(texts.length + 1);
    // A quiet window forgets the server, and the next deletion alerts at once again.
    expect(container.logTamperBursts?.size).toBe(0);
  });

  it('says who the audit log shows deleting, where, and what was written', async () => {
    const entry = (count: number) => auditEntry({ at: Date.now() - 60_000, count });
    auditReads([entry(1)], [entry(1)], [entry(4)]);
    const sends = [
      onLogMessageDelete(message() as never),
      onLogMessageDelete(message({ content: 'held line' }) as never),
      onLogMessageDelete(message({ channelId: ids.configLogId }) as never),
    ];
    await vi.advanceTimersByTimeAsync(window() + logTamperLimits.auditDelayMs);
    await Promise.all(sends);
    const summary = dmTexts()[1] ?? '';
    expect(summary).toContain('**Messages deleted:** 2');
    expect(summary).toContain(`<#${ids.modLogId}>: 1`);
    expect(summary).toContain(`<#${ids.configLogId}>: 1`);
    expect(summary).toContain(`**Audit log shows deletions by:** <@${ids.adminId}>`);
    expect(summary).toContain(`**Original authors:** <@${ids.authorId}> (2)`);
    expect(summary).toContain('held line');
  });

  it('counts bulk deletions held during the window', async () => {
    const bulk = () =>
      onLogMessageBulkDelete(
        new Collection([
          [ids.messageId, message()],
          ['500000000000000013', message({ id: '500000000000000013' })],
        ]) as never,
        { id: ids.modLogId, guild } as never,
      );
    const sends = [bulk(), bulk(), bulk()];
    await vi.advanceTimersByTimeAsync(window() + logTamperLimits.auditDelayMs);
    await Promise.all(sends);
    expect(dmTexts().map(counted)).toEqual([2, 4]);
  });

  it('keeps servers apart', async () => {
    const otherId = '600000000000000001';
    const other = { ...guild, id: otherId, ownerId: '600000000000000002' };
    ports.destinations = () => [{ kind: 'mod', channelId: ids.modLogId }];
    roster = [];
    const sends = [
      onLogMessageDelete(message() as never),
      onLogMessageDelete(message({ guild: other, guildId: otherId }) as never),
      onLogMessageDelete(message() as never),
    ];
    await vi.advanceTimersByTimeAsync(window() + logTamperLimits.auditDelayMs);
    await Promise.all(sends);
    expect(dmUsers().filter((id) => id === other.ownerId)).toHaveLength(1);
    expect(dmUsers().filter((id) => id === ids.ownerId)).toHaveLength(2);
  });
});

describe('cachedRoster', () => {
  const member = (id: string, administrator: boolean) => ({
    id,
    user: { bot: false },
    permissions: { has: () => administrator },
    roles: { cache: new Collection([['r1', {}]]) },
  });

  it('keeps only human administrators, fetched at most once a minute', async () => {
    container.logTamperRosters = undefined;
    const bot = { ...member('3', true), user: { bot: true } };
    const list = vi.fn(async () => [member('1', true), member('2', false), bot]);
    const guild = { id: 'g1', members: { list } } as never;
    const first = await cachedRoster(guild, 1_000);
    expect(first).toEqual([{ id: '1', bot: false, administrator: true, roleIds: ['r1'] }]);
    expect(await cachedRoster(guild, 1_000 + logTamperLimits.rosterTtlMs - 1)).toBe(first);
    expect(list).toHaveBeenCalledTimes(1);
    await cachedRoster(guild, 1_000 + logTamperLimits.rosterTtlMs);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('reads a server larger than one page a page at a time, caching nobody', async () => {
    container.logTamperRosters = undefined;
    const size = logTamperLimits.rosterPageSize;
    // IDs 1..2500, with an administrator on each page and the pages out of ID order inside.
    const admins = new Set([7, size + 3, 2 * size + 499]);
    const everyone = Array.from({ length: 2 * size + 500 }, (_, index) =>
      member(String(index + 1), admins.has(index + 1)),
    );
    const list = vi.fn(async (options: { limit: number; after?: string; cache?: boolean }) => {
      const start = Number(options.after ?? 0);
      return everyone.slice(start, start + options.limit).reverse();
    });
    const roster = await cachedRoster({ id: 'big', members: { list } } as never, 0);
    expect(roster.map(({ id }) => Number(id)).sort((a, b) => a - b)).toEqual([...admins]);
    expect(list.mock.calls.map(([options]) => options)).toEqual([
      { limit: size, cache: false },
      { limit: size, cache: false, after: String(size) },
      { limit: size, cache: false, after: String(2 * size) },
    ]);
  });

  it('stops when a full page does not advance', async () => {
    container.logTamperRosters = undefined;
    const page = Array.from({ length: logTamperLimits.rosterPageSize }, (_, index) =>
      member(String(index + 1), false),
    );
    const list = vi.fn(async () => page);
    await expect(cachedRoster({ id: 'stuck', members: { list } } as never, 0)).rejects.toThrow();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('shares one fetch between lookups that overlap and keeps no failure', async () => {
    const list = vi
      .fn(async () => [member('1', true)])
      .mockRejectedValueOnce(new Error('no roster'));
    const guild = { id: 'g1', members: { list } } as never;
    const failed = await Promise.allSettled([cachedRoster(guild, 0), cachedRoster(guild, 0)]);
    expect(failed.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(list).toHaveBeenCalledTimes(1);
    const [first, second] = await Promise.all([cachedRoster(guild, 1), cachedRoster(guild, 1)]);
    expect(second).toBe(first);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('drops expired rosters of other servers even on a hit', async () => {
    container.logTamperRosters = undefined;
    const list = vi.fn(async () => [member('1', true)]);
    await cachedRoster({ id: 'old', members: { list } } as never, 0);
    await cachedRoster({ id: 'g1', members: { list } } as never, 30_000);
    await cachedRoster({ id: 'g1', members: { list } } as never, logTamperLimits.rosterTtlMs + 1);
    const rosters = container.logTamperRosters as Map<string, unknown> | undefined;
    expect([...(rosters?.keys() ?? [])]).toEqual(['g1']);
    expect(list).toHaveBeenCalledTimes(2);
  });
});
