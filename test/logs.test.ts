import { container } from '@sapphire/framework';
import { ButtonStyle, ComponentType, MessageFlags } from 'discord.js';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import {
  type ConfigEvent,
  configLogCard,
  type EconomyEvent,
  economyLogCard,
  logConfig,
  logEconomy,
  logMod,
  type ModEvent,
  modLogCard,
} from '../src/features/logs/index.js';
import type { ModerationCase } from '../src/features/moderation/cases.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';

// Sapphire keeps global state; share one client across the tests in this file.
let client: ReturnType<typeof createClient>;
let send: ReturnType<typeof vi.fn>;
let warn: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  send = vi.fn(async () => ({}));
  warn = vi.fn();
  container.logger = { warn } as unknown as typeof container.logger;
  client.channels.cache.set('50', { id: '50', isSendable: () => true, send } as never);
});

const json = (card: unknown) => JSON.stringify(card);

function caseEntry(overrides: Partial<ModerationCase> = {}): ModerationCase {
  return {
    guildId: '2',
    id: 1,
    action: 'ban',
    status: 'applied',
    targetId: '1',
    actorId: '9',
    interactionId: 'i',
    reason: 'No reason provided.',
    createdAt: 1000,
    expiresAt: null,
    relatedCaseId: null,
    importChannelId: null,
    ...overrides,
  };
}

const modText = (event: ModEvent) => json(modLogCard(event, 1000));

it('renders economy, configuration and moderation log details', () => {
  const economy: [EconomyEvent, string[]][] = [
    [
      {
        type: 'admin_adjust',
        actorId: '9',
        userId: '1',
        action: 'give',
        amount: 500,
        reason: 'r',
        balance: 700,
      },
      ['<@1>', '500'],
    ],
    [
      { type: 'jackpot', userId: '1', bet: 10, payout: 1234, potWon: 1000, roleAssigned: true },
      ['<@1>', '1,234'],
    ],
    [{ type: 'member_departed', userId: '1', balance: 300, purgeAt: 5000 }, ['<@1>', '300']],
    [{ type: 'member_restored', userId: '1', balance: 300 }, ['<@1>', '300']],
    [
      { type: 'reconcile_summary', departed: 1, restored: 2, purged: ['3'], coinsRemoved: 999 },
      ['<@3>', '999'],
    ],
  ];
  for (const [event, needles] of economy) {
    const out = json(economyLogCard(event, 1000));
    for (const needle of needles) expect(out, event.type).toContain(needle);
    expect(out).toContain('<t:1:f>');
  }

  const config: [ConfigEvent, string[]][] = [
    [{ type: 'autorole_added', actorId: '9', roleId: '77', target: 'member' }, ['<@9>', '<@&77>']],
    [{ type: 'autorole_removed', actorId: '9', roleId: '77', target: 'bot' }, ['<@&77>']],
    [
      {
        type: 'log_channel_set',
        actorId: '9',
        kind: 'mod',
        fromChannelId: '40',
        toChannelId: '50',
      },
      ['<#40>', '<#50>'],
    ],
    [{ type: 'log_channel_cleared', actorId: '9', kind: 'mod', fromChannelId: '40' }, ['<#40>']],
    [
      { type: 'setting_auto_cleared', setting: 'autorole', id: '77', detail: 'role deleted' },
      ['role deleted'],
    ],
    [
      { type: 'honeypot_set', actorId: '9', fromChannelId: '69', toChannelId: '70' },
      ['<@9> set the honeypot to <#70>', 'Previously <#69>'],
    ],
    [
      { type: 'honeypot_cleared', actorId: '9', fromChannelId: '70' },
      ['<@9> cleared the honeypot (was <#70>)'],
    ],
    [
      {
        type: 'honeypot_renamed',
        actorId: '9',
        channelId: '70',
        from: 'old-name',
        to: 'quiet-zone',
      },
      ['<@9> renamed the honeypot <#70> to **#quiet-zone**', 'Previously **#old-name**'],
    ],
    [
      {
        type: 'honeypot_renamed',
        actorId: '9',
        channelId: '70',
        from: '____a____',
        to: 'b__c__',
      },
      // every `_` escaped (`escapeMarkdown` alone left one of a run of four); JSON doubles a backslash
      [
        'to **#b\\\\_\\\\_c\\\\_\\\\_**',
        'Previously **#\\\\_\\\\_\\\\_\\\\_a\\\\_\\\\_\\\\_\\\\_**',
      ],
    ],
    [
      { type: 'honeypot_rotation_set', actorId: '9', from: 'off', to: 'daily' },
      ["<@9> set the honeypot's name rotation to **daily**", 'Previously **off**'],
    ],
    [
      { type: 'honeypot_rotation_blocked', channelId: '70', reason: 'Discord refused the rename.' },
      ['<#70>', 'Discord refused the rename.', '`/settings honeypot rotate every:off`'],
    ],
    [
      {
        type: 'setting_auto_cleared',
        setting: 'honeypot',
        id: '70',
        detail: 'honeypot channel was deleted',
      },
      ['Honeypot channel <#70> was removed', 'honeypot channel was deleted'],
    ],
    [
      {
        type: 'hall_set',
        actorId: '9',
        fromChannelId: '69',
        toChannelId: '70',
        threshold: 7,
      },
      ['<@9> set the Hall of Fame to <#70> (7 people)', 'Previously <#69>'],
    ],
    [
      { type: 'hall_set', actorId: '9', toChannelId: '70', threshold: 5 },
      ['<@9> set the Hall of Fame to <#70> (5 people)'],
    ],
    [
      { type: 'hall_cleared', actorId: '9', fromChannelId: '70' },
      ['<@9> cleared the Hall of Fame (was <#70>)', 'Existing posts stay'],
    ],
    [
      { type: 'hall_threshold', actorId: '9', from: 5, to: 8 },
      ['<@9> changed the threshold from 5 to 8 people'],
    ],
    [
      { type: 'hall_allowed_added', actorId: '9', channelId: '71' },
      [
        'Hall of Fame allowed channel added',
        '<@9> allowed the Hall of Fame to post messages from <#71>',
      ],
    ],
    [
      { type: 'hall_allowed_removed', actorId: '9', channelId: '71' },
      [
        'Hall of Fame allowed channel removed',
        '<@9> stopped the Hall of Fame posting messages from <#71>',
      ],
    ],
    [
      { type: 'hall_no_allowed_channels', guildId: '2', hallChannelId: '70' },
      [
        'Hall of Fame has no allowed channels',
        'nothing can be posted to <#70> because no channel is allowed',
        '`/settings halloffame allow`',
      ],
    ],
    [
      {
        type: 'setting_auto_cleared',
        setting: 'hall_of_fame',
        id: '70',
        detail: 'hall channel was deleted',
      },
      ['Hall of Fame channel <#70> was removed', 'hall channel was deleted'],
    ],
    [
      {
        type: 'setting_auto_cleared',
        setting: 'hall_allowed',
        id: '71',
        detail: 'allowed channel was deleted',
      },
      ['Hall of Fame allowed channel <#71> was removed'],
    ],
    [
      {
        type: 'setting_auto_cleared',
        setting: 'join_gate',
        id: '72',
        detail: 'role was deleted',
      },
      ["The join gate's Verify panel was removed", 'role was deleted'],
    ],
    [
      {
        type: 'gate_set',
        actorId: '9',
        channelId: '70',
        roleId: '10',
        previous: { channelId: '71', roleId: '11' },
      },
      ['Join gate set', '<@9>', 'the panel in <#70> gives <@&10>', 'Previously <#71> with <@&11>'],
    ],
    [
      {
        type: 'gate_age',
        actorId: '9',
        from: { minAgeDays: 0, ageAction: 'kick' },
        to: { minAgeDays: 3, ageAction: 'block' },
      },
      ['Join gate age check', "accounts younger than 3 days can't verify yet", 'Previously: off'],
    ],
    [
      { type: 'gate_cleared', actorId: '9', channelId: '70', roleId: '10', minAgeDays: 2 },
      ['Join gate cleared', 'panel in <#70> giving <@&10>', 'The age check is off too'],
    ],
    [
      { type: 'prefix_set', actorId: '9', prefix: '!', defaultPrefix: '?' },
      ['Command prefix set', '<@9>', 'to `!`', 'Previously `?` (the default)'],
    ],
    [
      { type: 'prefix_set', actorId: '9', prefix: 't!', previous: '!', defaultPrefix: '?' },
      ['Command prefix set', 'to `t!`', 'Previously `!`'],
    ],
    [
      { type: 'prefix_cleared', actorId: '9', previous: 't!', defaultPrefix: '?' },
      ['Command prefix reset', '<@9>', 'the default `?` (was `t!`)'],
    ],
    [
      { type: 'appeals_set', actorId: '9', channelId: '70', previousChannelId: '69' },
      ['Appeals on', '<@9>', 'appeals in <#70>', 'Previously <#69>'],
    ],
    [
      { type: 'appeals_cleared', actorId: '9', channelId: '70', open: 2 },
      ['Appeals off', '<@9>', 'was <#70>', '2 open appeals'],
    ],
    [
      { type: 'appeals_set', actorId: '9', channelId: '70', pingRoleId: '80' },
      ['Appeals on', 'New appeals ping <@&80>'],
    ],
    [
      { type: 'appeals_blocked', problem: 'Everyone can read <#70>.' },
      ["Ban appeals can't get through", 'Everyone can read <#70>.'],
    ],
    [
      {
        type: 'setting_auto_cleared',
        setting: 'appeals_ping_role',
        id: '80',
        detail: 'role was deleted (new ban appeals ping nobody)',
      },
      ['Appeals ping role <@&80>', 'new ban appeals ping nobody'],
    ],
    [
      {
        type: 'setting_auto_cleared',
        setting: 'appeals',
        id: '70',
        detail: 'The appeals channel was deleted.',
      },
      ['Appeals channel <#70> was removed', 'appeals channel was deleted'],
    ],
    [
      { type: 'ai_chat_prompt_changed', actorId: '1', length: 321 },
      ['<@1>', 'AI chat instructions changed', '321 characters'],
    ],
    [
      { type: 'ai_chat_prompt_changed', actorId: '1', length: 0 },
      ['<@1>', 'AI chat instructions cleared'],
    ],
    [
      { type: 'ai_chat_context_toggled', actorId: '1', enabled: true },
      ['<@1>', 'channel context turned on'],
    ],
    [
      { type: 'ai_chat_context_toggled', actorId: '1', enabled: false },
      ['<@1>', 'channel context turned off'],
    ],
    [
      { type: 'ai_chat_server_info_toggled', actorId: '1', enabled: true },
      ['<@1>', 'server lookups turned on'],
    ],
    [
      { type: 'ai_chat_server_info_toggled', actorId: '1', enabled: false },
      ['<@1>', 'server lookups turned off'],
    ],
    [
      { type: 'autorole_failed', userId: '1', failures: [{ roleId: '77', reason: 'hierarchy' }] },
      ['<@1>', '<@&77>', 'hierarchy'],
    ],
  ];
  for (const [event, needles] of config) {
    const out = json(configLogCard(event, 1000));
    for (const needle of needles) expect(out, event.type).toContain(needle);
  }

  const mod: [ModEvent, string[]][] = [
    [
      { type: 'case', entry: caseEntry({ id: 5, action: 'timeout', reason: 'spam' }) },
      ['Case #5 · Timeout', '<@1> · `1`', '<@9> · `9`', '**Reason:** spam'],
    ],
    [
      {
        type: 'case',
        entry: caseEntry({ id: 6, action: 'unban', reason: 'Appeal of case #2 accepted.' }),
        detail: { kind: 'appeal', banCaseId: 2 },
      },
      ['Case #6 · Unban', '**Appeal:** accepted their appeal of ban case #2'],
    ],
    [
      {
        type: 'appeal_decided',
        decision: 'denied',
        userId: '1',
        actorId: '9',
        banCaseId: 2,
        notified: false,
      },
      ['Appeal denied', 'denied the appeal of', 'ban case #2', "couldn't DM the user"],
    ],
    [
      {
        type: 'appeal_decided',
        decision: 'denied',
        userId: '1',
        actorId: '9',
        banCaseId: 2,
        notified: true,
        reason: 'Still spamming',
      },
      ['Appeal denied', '**Reason:** Still spamming'],
    ],
    [
      {
        type: 'appeal_decided',
        decision: 'accepted',
        userId: '1',
        actorId: '9',
        banCaseId: 2,
        notified: true,
      },
      ['Appeal accepted', 'already lifted', 'told by DM'],
    ],
    [
      {
        type: 'honeypot_kick',
        userId: '1',
        channelId: '70',
        createdAt: 1_000_000,
        joinedAt: 2_000_000,
        dmSent: false,
        unbanFailed: true,
      },
      [
        '<@1> was kicked for triggering the honeypot in <#70>',
        'User ID: 1 · Created: <t:1000:R> · Joined: <t:2000:R>',
        'DM not delivered',
        '⚠️ still banned, unban failed',
      ],
    ],
    [
      {
        type: 'honeypot_failed',
        userId: '1',
        channelId: '70',
        reason: 'their highest role is at or above mine',
        messageDeleted: true,
      },
      ['<@1>', '<#70>', 'their highest role is at or above mine', 'Their message was deleted'],
    ],
  ];
  for (const [event, needles] of mod) {
    const out = json(modLogCard(event, 1000));
    for (const needle of needles) expect(out, event.type).toContain(needle);
  }

  const purged = Array.from({ length: 25 }, (_, i) => String(i + 100));
  const big = json(
    economyLogCard(
      { type: 'reconcile_summary', departed: 0, restored: 0, purged, coinsRemoved: 5 },
      1000,
    ),
  );
  expect(big).toContain('25');
  expect(big).not.toContain('<@');
});

const event: EconomyEvent = { type: 'member_restored', userId: '1', balance: 3 };
const notice: ModEvent = {
  type: 'message_deleted',
  guildId: '2',
  channelId: '7',
  messageId: '8',
  authorId: '1',
};
const change: ConfigEvent = {
  type: 'log_channel_cleared',
  actorId: '9',
  kind: 'mod',
  fromChannelId: '4',
};

it('posts economy events to the economy channel', async () => {
  setLogChannel(container.db, '2', 'economy', '50', 1);
  await logEconomy('2', event);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toMatchObject({ flags: MessageFlags.IsComponentsV2 });
});

it('routes config and moderation events to their own destinations', async () => {
  const modSend = vi.fn(async () => ({}));
  client.channels.cache.set('51', { id: '51', isSendable: () => true, send: modSend } as never);
  setLogChannel(container.db, '2', 'config', '50', 1);
  setLogChannel(container.db, '2', 'mod', '51', 1);

  await logConfig('2', change);
  await logMod('2', notice);
  expect(send).toHaveBeenCalledTimes(1);
  expect(json(send.mock.calls[0])).toContain('cleared the mod log');
  expect(modSend).toHaveBeenCalledTimes(1);
  expect(json(modSend.mock.calls[0])).toContain('Message Deleted');
});

it('does not fall back to either other route when a route is unset', async () => {
  setLogChannel(container.db, '2', 'economy', '50', 1);
  setLogChannel(container.db, '2', 'config', '50', 1);
  await logMod('2', notice);
  setLogChannel(container.db, '2', 'mod', '50', 2);
  setLogChannel(container.db, '2', 'config', null, 2);
  await logConfig('2', change);
  setLogChannel(container.db, '2', 'config', '50', 3);
  setLogChannel(container.db, '2', 'economy', null, 3);
  await logEconomy('2', event);
  expect(send).not.toHaveBeenCalled();
});

it('does not expose the moderation card or request body when a send fails', async () => {
  setLogChannel(container.db, '2', 'mod', '50', 1);
  const secret = 'private deleted text';
  send.mockRejectedValueOnce(
    Object.assign(new Error(`refused ${secret}`), { requestBody: { json: secret } }),
  );
  await logMod('2', { ...notice, text: secret });
  expect(json(send.mock.calls)).toContain(secret);
  expect(warn).toHaveBeenCalledExactlyOnceWith('Could not send to log channel 50');
});

it('keeps a lengthy moderation card and its timestamp within the message limit', () => {
  const card = modLogCard({ ...notice, text: '🎭'.repeat(2100) }, 1000).toJSON();
  const text = card.components
    .map((component) => ('content' in component ? component.content : ''))
    .join('');
  expect(text.length).toBeLessThanOrEqual(4000);
  expect(text).toContain('🎭');
  expect(text).toContain('🎭…');
  expect(text).toMatch(/-# <t:1:f>$/u);
});

it('does nothing when no channel is set', async () => {
  await logEconomy('2', event);
  expect(send).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

it('warns when the channel is gone or sending throws', async () => {
  setLogChannel(container.db, '2', 'economy', '404', 1);
  vi.spyOn(client.channels, 'fetch').mockRejectedValueOnce(new Error('unknown'));
  await expect(logEconomy('2', event)).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);

  setLogChannel(container.db, '2', 'economy', '50', 2);
  send.mockRejectedValueOnce(new Error('missing access'));
  await expect(logEconomy('2', event)).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(2);
});

it('never lets user text ping', async () => {
  setLogChannel(container.db, '2', 'economy', '50', 1);
  await logEconomy('2', {
    type: 'admin_adjust',
    actorId: '9',
    userId: '1',
    action: 'take',
    amount: 5,
    reason: '@everyone <@3>',
    balance: 0,
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    allowedMentions: { parse: [], repliedUser: false },
  });
});

it('keeps a clean honeypot kick card short', () => {
  const out = json(
    modLogCard(
      {
        type: 'honeypot_kick',
        userId: '1',
        channelId: '70',
        createdAt: 1_000_000,
        dmSent: true,
        unbanFailed: false,
      },
      1000,
    ),
  );
  for (const absent of ['Joined', 'DM not delivered', 'still banned', 'app']) {
    expect(out).not.toContain(absent);
  }
});

it('names the app a honeypot kick was posted through', () => {
  const card = (appMessageDeleted: boolean) =>
    json(
      modLogCard(
        {
          type: 'honeypot_kick',
          userId: '1',
          channelId: '70',
          createdAt: 1_000_000,
          dmSent: true,
          unbanFailed: false,
          viaApp: { appId: '8', appMessageDeleted },
        },
        1000,
      ),
    );
  expect(card(true)).toContain('Posted through the app <@8>');
  expect(card(true)).not.toContain('could not be deleted');
  expect(card(false)).toContain('Posted through the app <@8>: its message could not be deleted');
});

it('says when a honeypot message could not be deleted', () => {
  const out = json(
    modLogCard(
      {
        type: 'honeypot_failed',
        userId: '1',
        channelId: '70',
        reason: 'missing permissions',
        messageDeleted: false,
      },
      1000,
    ),
  );
  expect(out).toContain('Their message could not be deleted');
});

it('titles a case card with its number and action, and colours it by severity', () => {
  const ban = modLogCard({ type: 'case', entry: caseEntry({ id: 12 }) }, 1000).toJSON();
  expect(json(ban)).toContain('Case #12 · Ban');
  expect(ban.accent_color).toBe(0xe74c3c);
  const unban = modLogCard({ type: 'case', entry: caseEntry({ action: 'unban' }) }, 1000).toJSON();
  expect(unban.accent_color).toBe(0x2ecc71);
  const note = modLogCard({ type: 'case', entry: caseEntry({ action: 'note' }) }, 1000).toJSON();
  expect(note.accent_color).toBe(0x5865f2);
});

it('shows a sanitised reason on a case card but never a note', () => {
  const reason = '<@&1> **bold** [link](https://example.com) @everyone';
  const out = modText({ type: 'case', entry: caseEntry({ reason }) });
  expect(out).toContain('**Reason:**');
  // Escaped (`\<` is `\\<` in the card's JSON), so it shows as text, never as a mention.
  expect(out).toContain('\\\\<@&1>');
  expect(out).not.toMatch(/[^\\]<@&1>/);
  // The masked link is escaped, so it shows as text instead of a link.
  expect(out).toContain('\\\\[link](');
  expect(out).not.toContain('**bold**');
  const secret = 'private staff note';
  const note = modText({
    type: 'case',
    entry: caseEntry({ id: 4, action: 'note', reason: secret }),
  });
  expect(note).not.toContain(secret);
  expect(note).toContain('/case id:4');
  // The placeholder for a missing reason is left out.
  expect(modText({ type: 'case', entry: caseEntry() })).not.toContain('Reason');
});

it('names channels, extra facts and outcomes on a case card', () => {
  const lock = (bypassRoles: number, bypassMembers: number) =>
    modText({
      type: 'case',
      entry: caseEntry({ action: 'lock', targetId: '70' }),
      detail: { kind: 'lock', bypassRoles, bypassMembers, inCategory: false },
    });
  expect(lock(0, 0)).toContain('**Channel:** <#70>');
  expect(lock(0, 0)).not.toContain('Can still post');
  expect(lock(1, 0)).toContain(
    '**Can still post:** 1 role, allowed by this channel’s own permissions',
  );
  expect(lock(2, 1)).toContain('2 roles and 1 member, allowed by this channel’s own permissions');
  expect(lock(0, 3)).toContain('3 members, allowed by this channel’s own permissions');
  expect(
    modText({
      type: 'case',
      entry: caseEntry({ action: 'purge', targetId: '70' }),
      detail: { kind: 'purge', checked: 4, counted: 'deleted', count: 1, authorId: '3' },
    }),
  ).toMatch(/Checked:\*\* 4 messages.*Deleted:\*\* 1 message.*<@3> · `3`/);
  expect(
    modText({
      type: 'case',
      entry: caseEntry({ action: 'slowmode', targetId: '70' }),
      detail: { kind: 'slowmode', seconds: 300 },
    }),
  ).toContain('5 minutes');
  expect(modText({ type: 'case', entry: caseEntry(), automatic: true })).toContain(
    '**Moderator:** automatic',
  );
  expect(
    modText({ type: 'case', entry: caseEntry(), outcome: { kind: 'unsaved', status: 'failed' } }),
  ).toContain('Discord refused it');
  expect(modText({ type: 'case', entry: caseEntry(), outcome: { kind: 'restarted' } })).toContain(
    'restart or a failed save',
  );
});

it('renders descriptive message cards with durable IDs and working controls', () => {
  const edit = modLogCard(
    {
      type: 'message_edited',
      guildId: '2',
      channelId: '70',
      messageId: '80',
      authorId: '6',
      before: '`old`',
      after: '`new`',
    },
    1000,
  ).toJSON();
  expect(edit.accent_color).toBe(0x5865f2);
  const text = edit.components
    .filter((component) => component.type === ComponentType.TextDisplay)
    .map((component) => component.content)
    .join('\n');
  expect(text).toContain('### Message Edited');
  expect(text).toContain('**From:** <@6>    **In:** <#70>');
  expect(text).toContain('**Before**\n`old`\n\n**After**\n`new`');
  expect(text).toContain('Author: `6` | Message ID: `80`');
  expect(edit.components.some((component) => component.type === ComponentType.Separator)).toBe(
    true,
  );
  const editRow = edit.components.find((component) => component.type === ComponentType.ActionRow);
  expect(editRow?.components).toMatchObject([
    { label: 'Get User ID', custom_id: 'ml:user:6', style: ButtonStyle.Secondary },
    {
      label: 'Jump to Message',
      style: ButtonStyle.Link,
      url: 'https://discord.com/channels/2/70/80',
    },
  ]);

  const deleted = modLogCard(
    {
      type: 'message_deleted',
      guildId: '2',
      channelId: '70',
      messageId: '81',
      authorId: '6',
      text: '`gone`',
    },
    1000,
  ).toJSON();
  expect(deleted.accent_color).toBe(0xe74c3c);
  const deleteRow = deleted.components.find(
    (component) => component.type === ComponentType.ActionRow,
  );
  expect(deleteRow?.components[1]).toMatchObject({
    label: 'Jump to Context',
    url: 'https://discord.com/channels/2/70/81',
  });
});

it('renders audit, AutoMod and message cards with mentions, IDs and a jump link', () => {
  const audit = modText({
    type: 'audit_action',
    action: 'timeout',
    actorId: '5',
    targetId: '6',
    auditId: '77',
    until: 2_000_000,
  });
  expect(audit).toContain('Member timed out');
  expect(audit).toContain('<@6> · `6`');
  expect(audit).toContain('<@5> · `5`');
  expect(audit).toContain('<t:2000:f>');
  const automod = modText({
    type: 'automod',
    ruleId: '44',
    ruleName: 'No **links**',
    userId: '6',
    channelId: '70',
    actions: [{ kind: 'block-message' }, { kind: 'alert' }, { kind: 'timeout', seconds: 60 }],
  });
  expect(automod).toContain('AutoMod · No \\\\*\\\\*links');
  expect(automod).toContain('Blocked the message, sent an alert and timed them out for 1 minute.');
  expect(
    modText({
      type: 'automod',
      ruleId: '44',
      userId: '6',
      channelId: '70',
      actions: [{ kind: 'alert' }],
    }),
  ).toContain('Rule `44`');
  const edit = modText({
    type: 'message_edited',
    guildId: '2',
    channelId: '70',
    messageId: '80',
    authorId: '6',
    before: '`a`',
    after: '`b`',
  });
  expect(edit).toContain('https://discord.com/channels/2/70/80');
  expect(
    modText({ type: 'message_deleted', guildId: '2', channelId: '70', messageId: '80' }),
  ).toContain('unknown (not cached)');
});

it('shows how a timed ban changed, and what staff do when an automatic unban fails', () => {
  const ban = (detail: Extract<ModEvent, { type: 'case' }>['detail']) =>
    modText({ type: 'case', entry: caseEntry({ expiresAt: 5_000_000 }), detail });
  expect(ban({ kind: 'ban-expiry', change: 'set' })).toContain(
    'the ban was permanent and now ends',
  );
  expect(ban({ kind: 'ban-expiry', change: 'replaced', from: 4_000_000 })).toContain(
    'the ban was to end <t:4000:f>',
  );
  expect(ban({ kind: 'ban-expiry', change: 'removed', from: 4_000_000 })).toContain(
    'no longer ends <t:4000:f>; it is permanent',
  );
  expect(ban({ kind: 'ban-expiry', change: 'set' })).toContain('**Until:** <t:5000:f>');

  const unban = caseEntry({ action: 'unban', targetId: '77', relatedCaseId: 3 });
  const automatic = (outcome: Extract<ModEvent, { type: 'case' }>['outcome']) =>
    modText({ type: 'case', entry: unban, automatic: true, outcome });
  const denied = automatic({ kind: 'refused', why: 'denied' });
  expect(denied).toContain('**Moderator:** automatic');
  expect(denied).toContain("won't be retried");
  expect(denied).toContain('/unban user-id:77');
  expect(automatic({ kind: 'refused', why: 'not-banned' })).toContain('nothing to lift');
  const unsure = automatic({ kind: 'unconfirmed' });
  expect(unsure).toContain("Check the server's ban list");
  expect(unsure).toContain('/unban user-id:77');
  // A staff action's unconfirmed card keeps its own advice.
  expect(modText({ type: 'case', entry: unban, outcome: { kind: 'unconfirmed' } })).not.toContain(
    'automatic unban',
  );
  const kept = modText({ type: 'temp_ban_kept', userId: '77', caseId: 3, why: 'replaced' });
  expect(kept).toContain('Timed ban not lifted');
  expect(kept).toContain('/unban user-id:77');
  const unsureBan = modText({
    type: 'temp_ban_kept',
    userId: '77',
    caseId: 3,
    why: 'unverifiable',
  });
  expect(unsureBan).toContain("can't tell it from a newer ban");
  expect(unsureBan).toContain('**View Audit Log**');
  expect(unsureBan).toContain('/unban user-id:77');
  const burst = modText({
    type: 'gate_kicks',
    kicked: 25,
    userIds: ['1', '2'],
    failed: 1,
    notKicked: 2,
    minAgeDays: 7,
  });
  expect(burst).toContain('Join gate burst');
  expect(burst).toContain('**Moderator:** automatic');
  expect(burst).toContain('25 accounts: <@1> <@2> and 23 more');
  expect(burst).toContain('**Failed or unconfirmed:** 1 kick');
  expect(burst).toContain('**Not kicked:** 2 accounts');
  const gateCase = modText({
    type: 'case',
    entry: caseEntry({ action: 'kick', targetId: '77' }),
    automatic: true,
    detail: { kind: 'join-gate', minAgeDays: 7, accountCreatedAt: 1_800_000_000_000 },
    outcome: { kind: 'refused', why: 'denied' },
  });
  expect(gateCase).toContain('**Join gate:** the account was created <t:1800000000:f>');
  expect(gateCase).toContain('automatic kick');
  expect(gateCase).not.toContain('unban');
  const blocked = modText({ type: 'temp_ban_blocked', waiting: 2, retryAt: 1_800_003_600_000 });
  expect(blocked).toContain("Timed bans can't be lifted");
  expect(blocked).toContain('**Moderator:** automatic');
  expect(blocked).toContain('**Ban Members**');
  expect(blocked).toContain('2 timed bans');
  expect(blocked).toContain('<t:1800003600:f>');
  expect(blocked).toContain('/unban');
});

it('says when someone lifted their own quarantine', () => {
  const card = (actorId: string) =>
    json(
      modLogCard(
        {
          type: 'antinuke_restored',
          actorId,
          userId: '1',
          inServer: true,
          added: [],
          held: [],
          skipped: [],
        },
        1000,
      ),
    );
  expect(card('1')).toContain('lifted their own quarantine');
  expect(card('2')).toContain('<@2> lifted the quarantine of <@1>');
});
