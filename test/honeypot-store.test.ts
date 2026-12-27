import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import {
  claimHoneypotRename,
  clearHoneypot,
  clearHoneypotChannelEverywhere,
  honeypot,
  honeypotGuilds,
  honeypotNaming,
  honeypotRotatingGuilds,
  incrementKicks,
  isHoneypotChannel,
  releaseHoneypotRename,
  setHoneypot,
  setHoneypotMessage,
  setHoneypotRotation,
  setHoneypotRotationBlocked,
} from '../src/features/honeypot/store.js';
import { logChannelId, setLogChannel } from '../src/features/settings/store.js';
import { testDatabase } from './support/db.js';

describe('honeypot store', () => {
  let db: Db;

  beforeEach(() => {
    db = testDatabase();
  });

  it('reads an unset guild as no channel and zero kicks', () => {
    expect(honeypot(db, '1')).toEqual({ channelId: undefined, messageId: undefined, kicks: 0 });
  });

  it('sets a honeypot and returns the previous state', () => {
    expect(setHoneypot(db, '1', '70', 'm1', 1)).toEqual({
      channelId: undefined,
      messageId: undefined,
      kicks: 0,
    });
    expect(honeypot(db, '1')).toEqual({ channelId: '70', messageId: 'm1', kicks: 0 });
  });

  it('keeps kicks when the honeypot moves', () => {
    setHoneypot(db, '1', '70', 'm1', 1);
    incrementKicks(db, '1', 2);
    incrementKicks(db, '1', 2);
    expect(setHoneypot(db, '1', '71', 'm2', 3)).toEqual({
      channelId: '70',
      messageId: 'm1',
      kicks: 2,
      lastCaughtAt: 2,
    });
    expect(honeypot(db, '1').kicks).toBe(2);
  });

  it('keeps kicks when cleared', () => {
    setHoneypot(db, '1', '70', 'm1', 1);
    incrementKicks(db, '1', 2);
    incrementKicks(db, '1', 2);
    expect(clearHoneypot(db, '1', 3)).toEqual({
      channelId: '70',
      messageId: 'm1',
      kicks: 2,
      lastCaughtAt: 2,
    });
    expect(honeypot(db, '1')).toEqual({
      channelId: undefined,
      messageId: undefined,
      kicks: 2,
      lastCaughtAt: 2,
    });
  });

  it('increments atomically and returns the new total', () => {
    expect(incrementKicks(db, '1', 1)).toBe(1);
    expect(incrementKicks(db, '1', 2)).toBe(2);
    expect(incrementKicks(db, '2', 3)).toBe(1);
  });

  it('stamps the last catch with each kick and keeps it across moves and clears', () => {
    expect(honeypot(db, '1').lastCaughtAt).toBeUndefined();
    setHoneypot(db, '1', '70', 'm1', 1);
    incrementKicks(db, '1', 50);
    incrementKicks(db, '1', 80);
    expect(honeypot(db, '1').lastCaughtAt).toBe(80);
    setHoneypot(db, '1', '71', 'm2', 90);
    clearHoneypot(db, '1', 100);
    expect(honeypot(db, '1')).toMatchObject({ kicks: 2, lastCaughtAt: 80 });
  });

  it('stores a re-posted card only while the channel still matches', () => {
    setHoneypot(db, '1', '70', 'm1', 1);
    expect(setHoneypotMessage(db, '1', '70', 'm9', 2)).toBe(true);
    expect(setHoneypotMessage(db, '1', '71', 'm10', 3)).toBe(false);
    expect(honeypot(db, '1').messageId).toBe('m9');
  });

  it('clears a deleted channel everywhere and keeps kicks', () => {
    setHoneypot(db, '1', '70', 'm1', 1);
    setHoneypot(db, '2', '70', 'm2', 1);
    setHoneypot(db, '3', '71', 'm3', 1);
    incrementKicks(db, '1', 2);
    expect(clearHoneypotChannelEverywhere(db, '70', 5).sort()).toEqual(['1', '2']);
    expect(honeypot(db, '1')).toEqual({
      channelId: undefined,
      messageId: undefined,
      kicks: 1,
      lastCaughtAt: 2,
    });
    expect(honeypot(db, '2').channelId).toBeUndefined();
    expect(honeypot(db, '3')).toEqual({ channelId: '71', messageId: 'm3', kicks: 0 });
  });

  it('knows the honeypot channel and lists guilds with one', () => {
    setHoneypot(db, '1', '70', 'm1', 1);
    setHoneypot(db, '2', '71', 'm2', 1);
    incrementKicks(db, '3', 1);
    expect(isHoneypotChannel(db, '1', '70')).toBe(true);
    expect(isHoneypotChannel(db, '1', '71')).toBe(false);
    expect(isHoneypotChannel(db, '9', '70')).toBe(false);
    expect(honeypotGuilds(db).sort((a, b) => a.guildId.localeCompare(b.guildId))).toEqual([
      { guildId: '1', channelId: '70' },
      { guildId: '2', channelId: '71' },
    ]);
  });

  it('leaves log channels alone and log changes leave kicks alone', () => {
    setLogChannel(db, '1', 'mod', '50', 1);
    setHoneypot(db, '1', '70', 'm1', 2);
    incrementKicks(db, '1', 3);
    setLogChannel(db, '1', 'mod', '51', 4);
    expect(logChannelId(db, '1', 'mod')).toBe('51');
    expect(honeypot(db, '1')).toEqual({
      channelId: '70',
      messageId: 'm1',
      kicks: 1,
      lastCaughtAt: 3,
    });
  });

  it('reads an unset guild as a kept name, never renamed and not blocked', () => {
    expect(honeypotNaming(db, '1')).toEqual({
      rotation: 'off',
      renamedAt: undefined,
      blocked: false,
    });
  });

  it('sets the rotation, returns the previous one and re-arms the alert', () => {
    expect(setHoneypotRotation(db, '1', 'daily', 1)).toBe('off');
    expect(setHoneypotRotationBlocked(db, '1', true, 2)).toBe(true);
    expect(setHoneypotRotationBlocked(db, '1', true, 3)).toBe(false);
    expect(setHoneypotRotation(db, '1', 'weekly', 4)).toBe('daily');
    expect(honeypotNaming(db, '1')).toMatchObject({ rotation: 'weekly', blocked: false });
    expect(setHoneypotRotationBlocked(db, '1', true, 5)).toBe(true);
    expect(setHoneypotRotationBlocked(db, '1', false, 6)).toBe(true);
  });

  it('claims a rename at most once per cooldown and gives back a refused one', () => {
    setHoneypot(db, '1', '70', 'm1', 1);
    expect(claimHoneypotRename(db, '1', 1_000, 600)).toEqual({
      claimed: true,
      previous: undefined,
    });
    expect(claimHoneypotRename(db, '1', 1_599, 600)).toEqual({ claimed: false, renamedAt: 1_000 });
    expect(claimHoneypotRename(db, '1', 1_600, 600)).toEqual({ claimed: true, previous: 1_000 });
    // A release only undoes its own claim.
    releaseHoneypotRename(db, '1', 1_000, undefined);
    expect(honeypotNaming(db, '1').renamedAt).toBe(1_600);
    releaseHoneypotRename(db, '1', 1_600, 1_000);
    expect(honeypotNaming(db, '1').renamedAt).toBe(1_000);
    // A rename time in the future (a clock that went back) never blocks.
    expect(claimHoneypotRename(db, '1', 900, 600).claimed).toBe(true);
  });

  it('turns rotation off when the honeypot moves, is cleared or its channel is deleted', () => {
    setHoneypot(db, '1', '70', 'm1', 1);
    setHoneypotRotation(db, '1', 'daily', 1);
    setHoneypotRotationBlocked(db, '1', true, 1);
    // The same channel again (a re-post) keeps it.
    setHoneypot(db, '1', '70', 'm2', 2);
    expect(honeypotNaming(db, '1')).toMatchObject({ rotation: 'daily', blocked: true });
    setHoneypot(db, '1', '71', 'm3', 3);
    expect(honeypotNaming(db, '1')).toMatchObject({ rotation: 'off', blocked: false });
    setHoneypotRotation(db, '1', 'weekly', 4);
    clearHoneypot(db, '1', 5);
    expect(honeypotNaming(db, '1').rotation).toBe('off');
    setHoneypot(db, '1', '72', 'm4', 6);
    setHoneypotRotation(db, '1', 'weekly', 7);
    clearHoneypotChannelEverywhere(db, '72', 8);
    expect(honeypotNaming(db, '1').rotation).toBe('off');
  });

  it('lists only rotating guilds that still have a honeypot', () => {
    setHoneypot(db, '1', '70', 'm1', 1);
    setHoneypot(db, '2', '71', 'm2', 1);
    setHoneypot(db, '3', '72', 'm3', 1);
    setHoneypotRotation(db, '1', 'daily', 1);
    setHoneypotRotation(db, '3', 'weekly', 1);
    clearHoneypot(db, '3', 2);
    claimHoneypotRename(db, '1', 5, 0);
    expect(honeypotRotatingGuilds(db)).toEqual([
      { guildId: '1', channelId: '70', rotation: 'daily', renamedAt: 5 },
    ]);
  });
});
