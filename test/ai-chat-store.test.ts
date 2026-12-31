import * as fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import {
  addAiChatChannel,
  aiChat,
  aiChatAllowed,
  aiChatBypassRole,
  aiChatChannelContext,
  aiChatChannels,
  aiChatEnabled,
  aiChatPrompt,
  aiChatServerInfo,
  aiChatTakesMention,
  cleanServerPrompt,
  clearAiChatBypassRoleIf,
  memberHasRole,
  removeAiChatChannel,
  removeAiChatChannelEverywhere,
  setAiChatBypassRole,
  setAiChatChannelContext,
  setAiChatEnabled,
  setAiChatPrompt,
  setAiChatServerInfo,
} from '../src/features/ai-chat/index.js';
import { testDatabase } from './support/db.js';

let db: Db;
beforeEach(() => {
  db = testDatabase();
});

describe('ai chat settings store', () => {
  it('is off by default and reports the previous state when toggled', () => {
    expect(aiChatEnabled(db, 'g')).toBe(false);
    expect(setAiChatEnabled(db, 'g', true, 1)).toBe(false);
    expect(setAiChatEnabled(db, 'g', true, 2)).toBe(true);
    expect(aiChatEnabled(db, 'g')).toBe(true);
    expect(aiChatEnabled(db, 'other')).toBe(false);
  });

  it('answers nowhere while off, even in a listed channel', () => {
    addAiChatChannel(db, 'g', 'c1', 1);
    expect(aiChatAllowed(db, 'g', 'c1')).toBe(false);
  });

  it('answers everywhere while on with no channels listed', () => {
    setAiChatEnabled(db, 'g', true, 1);
    expect(aiChatAllowed(db, 'g', 'anything')).toBe(true);
  });

  it('limits to listed channels, counting a thread as its parent', () => {
    setAiChatEnabled(db, 'g', true, 1);
    addAiChatChannel(db, 'g', 'c1', 1);
    const thread = (parentId: string) => ({ isThread: () => true, parentId });
    expect(aiChatAllowed(db, 'g', 'c1')).toBe(true);
    expect(aiChatAllowed(db, 'g', 'c2')).toBe(false);
    expect(aiChatAllowed(db, 'g', 't1', thread('c1'))).toBe(true);
    expect(aiChatAllowed(db, 'g', 't2', thread('c2'))).toBe(false);
  });

  it('stores one bypass role per server, reporting the previous one', () => {
    expect(aiChatBypassRole(db, 'g')).toBeUndefined();
    expect(setAiChatBypassRole(db, 'g', 'r1', 1)).toBeUndefined();
    expect(setAiChatBypassRole(db, 'g', 'r2', 2)).toBe('r1');
    expect(aiChatBypassRole(db, 'g')).toBe('r2');
    expect(aiChatBypassRole(db, 'h')).toBeUndefined();
    expect(clearAiChatBypassRoleIf(db, 'g', 'r1', 3)).toBe(false);
    expect(clearAiChatBypassRoleIf(db, 'g', 'r2', 3)).toBe(true);
    expect(aiChatBypassRole(db, 'g')).toBeUndefined();
    setAiChatBypassRole(db, 'g', 'r1', 4);
    expect(setAiChatBypassRole(db, 'g', undefined, 5)).toBe('r1');
    expect(aiChatBypassRole(db, 'g')).toBeUndefined();
  });

  it('answers a member with the bypass role in every channel, and only while on', () => {
    const cached = (...ids: string[]) => ({ roles: { cache: new Set(ids) } });
    const raw = (...ids: string[]) => ({ roles: ids });
    const thread = { isThread: () => true, parentId: 'c2' };
    setAiChatEnabled(db, 'g', true, 1);
    addAiChatChannel(db, 'g', 'c1', 1);
    // No bypass role set: the role does nothing.
    expect(aiChatAllowed(db, 'g', 'c2', null, cached('r1'))).toBe(false);
    setAiChatBypassRole(db, 'g', 'r1', 1);
    for (const member of [cached('r1'), raw('r0', 'r1')]) {
      expect(aiChatAllowed(db, 'g', 'c2', null, member)).toBe(true);
      expect(aiChatAllowed(db, 'g', 't1', thread, member)).toBe(true);
    }
    for (const member of [cached('r2'), raw('r2'), null, undefined, {}, { roles: {} }]) {
      expect(aiChatAllowed(db, 'g', 'c2', null, member)).toBe(false);
      // Everyone is still answered in a listed channel.
      expect(aiChatAllowed(db, 'g', 'c1', null, member)).toBe(true);
    }
    // It never turns AI chat on.
    setAiChatEnabled(db, 'g', false, 2);
    expect(aiChatAllowed(db, 'g', 'c2', null, cached('r1'))).toBe(false);
  });

  it('reads roles from a cached member or a raw interaction member, never guessing', () => {
    expect(memberHasRole({ roles: { cache: new Map([['r', {}]]) } }, 'r')).toBe(true);
    expect(memberHasRole({ roles: ['a', 'r'] }, 'r')).toBe(true);
    expect(memberHasRole({ roles: ['a'] }, 'r')).toBe(false);
    expect(memberHasRole({ roles: { cache: {} } }, 'r')).toBe(false);
    expect(memberHasRole({ roles: 'r' }, 'r')).toBe(false);
    expect(memberHasRole(null, 'r')).toBe(false);
  });

  it('agrees with the help command on who AI chat takes "@bot help me ..." from', () => {
    const runtime = {};
    const at = (channelId: string, roles: string[]) => ({
      guildId: 'g',
      channelId,
      channel: { isThread: () => false },
      member: { roles: { cache: new Set(roles) } },
    });
    setAiChatEnabled(db, 'g', true, 1);
    addAiChatChannel(db, 'g', 'c1', 1);
    setAiChatBypassRole(db, 'g', 'r1', 1);
    expect(aiChatTakesMention(runtime, db as never, at('c2', ['r1']))).toBe(true);
    expect(aiChatTakesMention(runtime, db as never, at('c2', []))).toBe(false);
    expect(aiChatTakesMention(undefined, db as never, at('c2', ['r1']))).toBe(false);
  });

  it('keeps servers apart and caps the list', () => {
    for (let i = 0; i < aiChat.maxChannels; i++) addAiChatChannel(db, 'g', `c${i}`, i);
    expect(addAiChatChannel(db, 'g', 'extra', 99)).toBe('full');
    expect(addAiChatChannel(db, 'g', 'c0', 99)).toBe('exists');
    expect(addAiChatChannel(db, 'h', 'c0', 99)).toBe('added');
    expect(aiChatChannels(db, 'h')).toEqual(['c0']);
  });

  it('removes a channel, and a deleted channel everywhere', () => {
    addAiChatChannel(db, 'g', 'c1', 1);
    addAiChatChannel(db, 'h', 'c1', 1);
    addAiChatChannel(db, 'h', 'c2', 1);
    expect(removeAiChatChannel(db, 'g', 'c1')).toBe(true);
    expect(removeAiChatChannel(db, 'g', 'c1')).toBe(false);
    expect(removeAiChatChannelEverywhere(db, 'c1')).toEqual(['h']);
    expect(aiChatChannels(db, 'h')).toEqual(['c2']);
  });
});

describe('server instructions', () => {
  it('are unset by default, saved, replaced and cleared with an empty text', () => {
    expect(aiChatPrompt(db, 'g')).toBeUndefined();
    expect(setAiChatPrompt(db, 'g', ' You are Kit. ', 1)).toBeUndefined();
    expect(aiChatPrompt(db, 'g')).toBe('You are Kit.');
    expect(setAiChatPrompt(db, 'g', 'Be brief.', 2)).toBe('You are Kit.');
    expect(aiChatPrompt(db, 'other')).toBeUndefined();
    expect(setAiChatPrompt(db, 'g', '  \n ', 3)).toBe('Be brief.');
    expect(aiChatPrompt(db, 'g')).toBeUndefined();
  });

  it('do not change whether AI chat is on', () => {
    setAiChatEnabled(db, 'g', true, 1);
    setAiChatPrompt(db, 'g', 'hi', 2);
    expect(aiChatEnabled(db, 'g')).toBe(true);
    setAiChatPrompt(db, 'new', 'hi', 2);
    expect(aiChatEnabled(db, 'new')).toBe(false);
  });

  it('are cleaned: line endings, control characters and the length limit', () => {
    expect(cleanServerPrompt('a\r\nb\u0000c\u0007\td')).toBe('a\nbc\td');
    expect(Array.from(cleanServerPrompt('😀'.repeat(5000))).length).toBe(aiChat.maxPromptChars);
  });

  it('are always clean, short, trimmed and stable under cleaning again (property)', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 5000 }), (raw) => {
        const out = cleanServerPrompt(raw);
        expect(Array.from(out).length).toBeLessThanOrEqual(aiChat.maxPromptChars);
        expect(out).toBe(out.trim());
        // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what is checked
        expect(out).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\r]/);
        expect(cleanServerPrompt(out)).toBe(out);
      }),
    );
  });

  it('are removed with the rest of a departed server', async () => {
    setAiChatPrompt(db, 'g', 'hi', 1);
    const { purgeGuild } = await import('../src/features/guilds/index.js');
    purgeGuild(db, 'g');
    expect(aiChatPrompt(db, 'g')).toBeUndefined();
  });
});

describe('server lookups setting', () => {
  it('is off by default, per server, and reports the previous state', () => {
    expect(aiChatServerInfo(db, 'g')).toBe(false);
    expect(setAiChatServerInfo(db, 'g', true, 1)).toBe(false);
    expect(setAiChatServerInfo(db, 'g', true, 2)).toBe(true);
    expect(aiChatServerInfo(db, 'g')).toBe(true);
    expect(aiChatServerInfo(db, 'other')).toBe(false);
    expect(setAiChatServerInfo(db, 'g', false, 3)).toBe(true);
    expect(aiChatServerInfo(db, 'g')).toBe(false);
  });

  it('is independent of the channel context switch', () => {
    setAiChatServerInfo(db, 'g', true, 1);
    expect(aiChatChannelContext(db, 'g')).toBe(false);
    setAiChatChannelContext(db, 'g', true, 2);
    setAiChatChannelContext(db, 'g', false, 3);
    expect(aiChatServerInfo(db, 'g')).toBe(true);
  });
});

describe('channel context setting', () => {
  it('is off by default and reports the previous state', () => {
    expect(aiChatChannelContext(db, 'g')).toBe(false);
    expect(setAiChatChannelContext(db, 'g', true, 1)).toBe(false);
    expect(setAiChatChannelContext(db, 'g', true, 2)).toBe(true);
    expect(aiChatChannelContext(db, 'g')).toBe(true);
    expect(aiChatChannelContext(db, 'other')).toBe(false);
  });

  it('is independent of the on switch and the instructions', () => {
    setAiChatChannelContext(db, 'g', true, 1);
    setAiChatEnabled(db, 'g', true, 2);
    setAiChatPrompt(db, 'g', 'hi', 3);
    setAiChatEnabled(db, 'g', false, 4);
    expect(aiChatChannelContext(db, 'g')).toBe(true);
    expect(aiChatPrompt(db, 'g')).toBe('hi');
  });
});
