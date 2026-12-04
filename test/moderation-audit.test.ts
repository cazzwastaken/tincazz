import { type AuditLogChange, AuditLogEvent } from 'discord.js';
import { expect, it } from 'vitest';
import { auditLogEvent } from '../src/features/moderation/audit.js';

const botId = '90';
const createdTimestamp = Date.parse('2031-03-04T04:06:07.000Z');
const expired = '2031-03-04T03:06:07.000Z';
const until = '2031-03-04T05:06:07.000Z';
const later = '2031-03-04T06:06:07.000Z';

function entry(action: AuditLogEvent, changes: AuditLogChange[] = []) {
  return { action, changes, createdTimestamp, id: '10', executorId: '20', targetId: '30' };
}

it.each([
  [AuditLogEvent.MemberKick, 'kick'],
  [AuditLogEvent.MemberBanAdd, 'ban'],
  [AuditLogEvent.MemberBanRemove, 'unban'],
] as const)('uses exact actor and target IDs for native action %d', (action, name) => {
  expect(auditLogEvent(entry(action), botId)).toEqual({
    type: 'audit_action',
    action: name,
    actorId: '20',
    targetId: '30',
    auditId: '10',
  });
});

it('requires known, non-self audit attribution and a known target', () => {
  const kick = entry(AuditLogEvent.MemberKick);
  expect(auditLogEvent({ ...kick, executorId: botId }, botId)).toBeUndefined();
  expect(auditLogEvent({ ...kick, executorId: null }, botId)).toBeUndefined();
  expect(auditLogEvent({ ...kick, targetId: null }, botId)).toBeUndefined();
});

it('distinguishes native timeout updates and removals from unrelated member edits', () => {
  const update = (changes: AuditLogChange[]) =>
    auditLogEvent(entry(AuditLogEvent.MemberUpdate, changes), botId);
  const key = 'communication_disabled_until';
  const applied = update([{ key, new: until }]);
  expect(applied?.action).toBe('timeout');
  expect(applied?.until).toBe(Date.parse(until));
  expect(update([{ key, old: until, new: later }])?.action).toBe('timeout-changed');
  expect(update([{ key, old: until }])?.action).toBe('untimeout');
  expect(update([{ key, old: until, new: expired }])?.action).toBe('untimeout');
  expect(update([{ key, old: expired, new: until }])?.action).toBe('timeout');
  expect(update([{ key, old: expired }])).toBeUndefined();
  expect(update([{ key, old: until, new: until }])).toBeUndefined();
  expect(update([{ key, old: until, new: 'invalid' }])).toBeUndefined();
  expect(update([{ key: 'nick', old: 'Alice', new: 'Bob' }])).toBeUndefined();
});

it('does not infer member actions from delete counts or unrelated audits', () => {
  expect(auditLogEvent(entry(AuditLogEvent.MessageDelete), botId)).toBeUndefined();
  expect(auditLogEvent(entry(AuditLogEvent.MessageBulkDelete), botId)).toBeUndefined();
  expect(
    auditLogEvent(entry(AuditLogEvent.AutoModerationUserCommunicationDisabled), botId),
  ).toBeUndefined();
});
