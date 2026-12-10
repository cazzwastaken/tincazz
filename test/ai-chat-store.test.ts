import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import {
  addAiChatChannel,
  aiChat,
  aiChatAllowed,
  aiChatChannels,
  aiChatEnabled,
  removeAiChatChannel,
  removeAiChatChannelEverywhere,
  setAiChatEnabled,
} from '../src/features/ai-chat/index.js';

let db: ReturnType<typeof openDatabase>;
beforeEach(() => {
  db = openDatabase(':memory:');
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
