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
import { afterEach, beforeEach, expect, it, type Mock, vi } from 'vitest';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import {
  type LogTamperAuditEntry,
  type LogTamperAuditRead,
  type LogTamperMember,
  type LogTamperPorts,
  logTamperLimits,
  onLogMessageBulkDelete,
  onLogMessageDelete,
} from '../src/features/moderation/log-tamper.js';
import { setLogChannel } from '../src/features/settings/store.js';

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
  container.db = openDatabase(':memory:');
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
      fetch: vi.fn(async () => new Collection()),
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
  setLogChannel(container.db, ids.guildId, 'mod', ids.modLogId, 1);
  setLogChannel(container.db, ids.guildId, 'config', ids.configLogId, 1);
  logTamperLimits.auditDelayMs = 1;
});

afterEach(() => {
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

it('tells the admins and the owner, but not bots, apps or ordinary members', async () => {
  await onLogMessageDelete(message() as never);
  expect(dmUsers().sort()).toEqual([ids.adminId, ids.ownerId, ids.secondAdminId].sort());
  expect(dmUsers()).not.toContain(ids.appId);
  expect(dmUsers()).not.toContain(ids.botId);
  expect(dmUsers()).not.toContain(ids.plainId);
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
  expect(text).toContain('**Deleted content:**\nthe deleted log line');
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

it('shows the deleted message with its original formatting and mentions', async () => {
  await onLogMessageDelete(
    message({
      content:
        '@everyone <@123> **bold** `code` https://example.test/secret\n# Heading\n-# subtext\n- list\n> quote',
    }) as never,
  );
  const text = dmTexts()[0] ?? '';
  expect(text).toContain('@everyone <@123> **bold** `code`');
  expect(text).toContain('https://example.test/secret');
  expect(text).toContain('# Heading');
  expect(text).toContain('-# subtext');
  expect(text).toContain('- list');
  expect(text).toContain('> quote');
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
