import { type AuditLogChange, AuditLogEvent } from 'discord.js';
import { expect, it } from 'vitest';
import { auditLogNotice } from '../src/features/moderation/audit.js';

const botId = '90';
const createdTimestamp = Date.parse('2031-03-04T04:06:07.000Z');
const expired = '2031-03-04T03:06:07.000Z';
const until = '2031-03-04T05:06:07.000Z';
const later = '2031-03-04T06:06:07.000Z';

function entry(action: AuditLogEvent, changes: AuditLogChange[] = []) {
  return { action, changes, createdTimestamp, id: '10', executorId: '20', targetId: '30' };
}

it.each([
  [AuditLogEvent.MemberKick, 'Member kicked'],
  [AuditLogEvent.MemberBanAdd, 'Member banned'],
  [AuditLogEvent.MemberBanRemove, 'Member unbanned'],
] as const)('uses exact actor and target IDs for native action %d', (action, title) => {
  expect(auditLogNotice(entry(action), botId)).toEqual({
    type: 'moderation_notice',
    title,
    lines: [
      'Source: Discord audit log',
      'Actor ID: `20`',
      'Target user ID: `30`',
      'Audit entry ID: `10`',
    ],
  });
});

it('requires known, non-self audit attribution and a known target', () => {
  const kick = entry(AuditLogEvent.MemberKick);
  expect(auditLogNotice({ ...kick, executorId: botId }, botId)).toBeUndefined();
  expect(auditLogNotice({ ...kick, executorId: null }, botId)).toBeUndefined();
  expect(auditLogNotice({ ...kick, targetId: null }, botId)).toBeUndefined();
});

it('distinguishes native timeout updates and removals from unrelated member edits', () => {
  const update = (changes: AuditLogChange[]) =>
    auditLogNotice(entry(AuditLogEvent.MemberUpdate, changes), botId);
  const key = 'communication_disabled_until';
  const applied = update([{ key, new: until }]);
  expect(applied?.title).toBe('Member timed out');
  expect(applied?.lines).toContain(`Until: <t:${Math.floor(Date.parse(until) / 1000)}:f>`);
  expect(update([{ key, old: until, new: later }])?.title).toBe('Member timeout changed');
  expect(update([{ key, old: until }])?.title).toBe('Member timeout removed');
  expect(update([{ key, old: until, new: expired }])?.title).toBe('Member timeout removed');
  expect(update([{ key, old: expired, new: until }])?.title).toBe('Member timed out');
  expect(update([{ key, old: expired }])).toBeUndefined();
  expect(update([{ key, old: until, new: until }])).toBeUndefined();
  expect(update([{ key, old: until, new: 'invalid' }])).toBeUndefined();
  expect(update([{ key: 'nick', old: 'Alice', new: 'Bob' }])).toBeUndefined();
});

it('does not infer member actions from delete counts or unrelated audits', () => {
  expect(auditLogNotice(entry(AuditLogEvent.MessageDelete), botId)).toBeUndefined();
  expect(auditLogNotice(entry(AuditLogEvent.MessageBulkDelete), botId)).toBeUndefined();
  expect(
    auditLogNotice(entry(AuditLogEvent.AutoModerationUserCommunicationDisabled), botId),
  ).toBeUndefined();
});
