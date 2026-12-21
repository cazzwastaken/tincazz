import { MessageType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  type ChannelFacts,
  channelEligibility,
  eligibility,
  guardNote,
  guardNotes,
  type IneligibleReason,
  isAllowed,
} from '../src/features/halloffame/index.js';

const channel = (over: Partial<ChannelFacts> = {}): ChannelFacts => ({
  id: 'src',
  isThread: false,
  isPrivateThread: false,
  nsfw: false,
  audience: ['everyone'],
  everyoneId: 'everyone',
  overwrites: { denied: [], deniedRoles: [], allowedRoles: [], allowedMembers: [] },
  ...over,
});
const hall = channel({ id: 'hall' });
const human = { bot: false, webhook: false };
const settings = { channelId: 'hall' };

const check = (
  source: ChannelFacts,
  over: {
    allowed?: string[];
    honeypot?: string;
    hall?: ChannelFacts | undefined;
    author?: { bot: boolean; webhook: boolean };
    type?: number;
    settings?: { channelId: string | undefined };
  } = {},
) =>
  eligibility(
    over.settings ?? settings,
    over.allowed ?? ['src', 'p'],
    over.honeypot,
    source,
    'hall' in over ? over.hall : hall,
    over.author ?? human,
    over.type ?? MessageType.Default,
  );

describe('hall of fame eligibility', () => {
  it('accepts a plain message in a public channel', () => {
    expect(check(channel())).toEqual({ ok: true });
    expect(check(channel(), { type: MessageType.Reply })).toEqual({ ok: true });
  });

  it('refuses when no hall is set or its channel cannot be resolved', () => {
    expect(check(channel(), { settings: { channelId: undefined } })).toEqual({
      ok: false,
      reason: 'hall-disabled',
    });
    expect(check(channel(), { hall: undefined })).toEqual({
      ok: false,
      reason: 'hall-unavailable',
    });
  });

  it('refuses the hall channel, its threads and the honeypot', () => {
    expect(check(channel({ id: 'hall' }))).toEqual({ ok: false, reason: 'hall-channel' });
    expect(check(channel({ id: 't', parentId: 'hall', isThread: true }))).toEqual({
      ok: false,
      reason: 'hall-channel',
    });
    expect(check(channel({ id: 'pot' }), { honeypot: 'pot' })).toEqual({
      ok: false,
      reason: 'honeypot',
    });
    expect(
      check(channel({ id: 't', parentId: 'pot', isThread: true }), { honeypot: 'pot' }),
    ).toEqual({ ok: false, reason: 'honeypot' });
  });

  it('allows by the channel, its parent and its category', () => {
    expect(isAllowed(channel(), ['src'])).toBe(true);
    expect(isAllowed(channel({ id: 't', parentId: 'p', isThread: true }), ['p'])).toBe(true);
    expect(isAllowed(channel({ categoryId: 'cat' }), new Set(['cat']))).toBe(true);
    expect(isAllowed(channel({ categoryId: 'cat' }), ['other'])).toBe(false);
    // A thread of a channel in an allowed category.
    const thread = channel({ id: 't', parentId: 'p', categoryId: 'cat', isThread: true });
    expect(check(thread, { allowed: ['cat'] })).toEqual({ ok: true });
    expect(check(channel({ categoryId: 'cat' }), { allowed: ['cat'] })).toEqual({ ok: true });
  });

  it('refuses everything while no channel is allowed, and channels outside the list', () => {
    expect(check(channel(), { allowed: [] })).toEqual({
      ok: false,
      reason: 'no-allowed-channels',
    });
    expect(check(channel({ categoryId: 'cat' }), { allowed: ['other'] })).toEqual({
      ok: false,
      reason: 'not-allowed',
    });
    // A channel in an allowed category is not enough for a sibling outside it.
    expect(check(channel({ categoryId: 'cat2' }), { allowed: ['cat'] })).toEqual({
      ok: false,
      reason: 'not-allowed',
    });
    // Allowing a thread's parent's sibling does not cover the thread.
    expect(
      check(channel({ id: 't', parentId: 'q', isThread: true }), { allowed: ['src'] }),
    ).toEqual({ ok: false, reason: 'not-allowed' });
  });

  it('keeps refusing the hall and the honeypot even when they are in the allow list', () => {
    expect(check(channel({ id: 'hall' }), { allowed: ['hall'] })).toEqual({
      ok: false,
      reason: 'hall-channel',
    });
    expect(
      check(channel({ id: 'pot', categoryId: 'cat' }), { allowed: ['cat'], honeypot: 'pot' }),
    ).toEqual({ ok: false, reason: 'honeypot' });
    // The hall and the honeypot are reported as such before an empty list is.
    expect(check(channel({ id: 'hall' }), { allowed: [] })).toEqual({
      ok: false,
      reason: 'hall-channel',
    });
  });

  it('never inducts a private thread, even in a public parent', () => {
    expect(
      check(channel({ id: 't', parentId: 'p', isThread: true, isPrivateThread: true })),
    ).toEqual({ ok: false, reason: 'private-thread' });
  });

  it('never moves NSFW into a hall that is not NSFW', () => {
    expect(check(channel({ nsfw: true }))).toEqual({ ok: false, reason: 'nsfw-to-sfw' });
    expect(check(channel({ nsfw: true }), { hall: channel({ id: 'hall', nsfw: true }) })).toEqual({
      ok: true,
    });
    expect(check(channel({ nsfw: false }), { hall: channel({ id: 'hall', nsfw: true }) })).toEqual({
      ok: true,
    });
  });

  it('never leaks a private channel into a public hall', () => {
    const staff = channel({ audience: ['staff'] });
    expect(check(staff)).toEqual({ ok: false, reason: 'audience-mismatch' });
    const privateHall = channel({ id: 'hall', audience: ['staff'] });
    expect(check(staff, { hall: privateHall })).toEqual({ ok: true });
    // A public channel lists every role that inherits the view from @everyone, staff included.
    const open = channel({ audience: ['everyone', 'member', 'staff'] });
    expect(check(open, { hall: privateHall })).toEqual({ ok: true });
  });

  it('compares roles, so a staff channel never reaches a hall only members can see', () => {
    // @everyone is locked out everywhere: a staff channel and a members-only hall both look
    // "not public", but members can see the hall and cannot see the staff channel.
    const staff = channel({ audience: ['staff'] });
    const membersHall = channel({ id: 'hall', audience: ['member'] });
    expect(check(staff, { hall: membersHall })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
    expect(check(channel({ audience: ['member', 'staff'] }), { hall: membersHall })).toEqual({
      ok: true,
    });
    // Anyone who can see the hall must be able to see the source.
    const wide = channel({ id: 'hall', audience: ['member', 'staff', 'guest'] });
    expect(check(channel({ audience: ['member', 'staff'] }), { hall: wide })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
  });

  it('counts a member who can see the hall but not the source', () => {
    const hallForOne = channel({ id: 'hall', audience: ['staff', 'user:5'] });
    expect(check(channel({ audience: ['staff'] }), { hall: hallForOne })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
  });

  describe('a member the hall lets in by name', () => {
    const named = (over: Partial<ChannelFacts['overwrites'] & object> = {}) =>
      channel({
        id: 'hall',
        audience: ['everyone', 'user:5'],
        overwrites: {
          denied: [],
          deniedRoles: [],
          allowedRoles: [],
          allowedMembers: ['user:5'],
          ...over,
        },
      });

    it('is covered while everyone can see the source and it denies no role', () => {
      expect(check(channel(), { hall: named() })).toEqual({ ok: true });
    });

    it('is not covered when the source denies that member', () => {
      const source = channel({
        overwrites: { denied: ['user:5'], deniedRoles: [], allowedRoles: [] },
      });
      expect(check(source, { hall: named({ denied: ['user:5'] }) })).toEqual({
        ok: false,
        reason: 'audience-mismatch',
      });
    });

    it('is not covered when the source denies a role (the member may hold it)', () => {
      const source = channel({
        overwrites: { denied: ['restricted'], deniedRoles: ['restricted'], allowedRoles: [] },
      });
      const hall = named({ denied: ['restricted'], deniedRoles: ['restricted'] });
      expect(check(source, { hall })).toEqual({ ok: false, reason: 'audience-mismatch' });
    });

    it('is not covered when everyone cannot see the source', () => {
      const gated = channel({ audience: ['member'] });
      expect(check(gated, { hall: named() })).toEqual({ ok: false, reason: 'audience-mismatch' });
      const unknownEveryone = channel({ everyoneId: undefined });
      expect(check(unknownEveryone, { hall: named() })).toEqual({
        ok: false,
        reason: 'audience-mismatch',
      });
    });

    it('is not covered when the audience entry is not known to be a member', () => {
      const roleLike = named({ allowedMembers: [] });
      expect(check(channel(), { hall: roleLike })).toEqual({
        ok: false,
        reason: 'audience-mismatch',
      });
    });
  });

  it('needs the hall to repeat every View deny of the source', () => {
    const deny = (denied: string[], deniedRoles: string[] = [], allowedRoles: string[] = []) => ({
      overwrites: { denied, deniedRoles, allowedRoles },
    });
    const source = channel(deny(['restricted', 'user:5'], ['restricted']));
    expect(check(source)).toEqual({ ok: false, reason: 'audience-mismatch' });
    expect(check(source, { hall: channel({ id: 'hall', ...deny(['restricted']) }) })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
    expect(
      check(source, { hall: channel({ id: 'hall', ...deny(['user:5', 'restricted', 'extra']) }) }),
    ).toEqual({ ok: true });
  });

  it('does not let a role allow on the hall beat a role deny the source has', () => {
    const source = channel({
      overwrites: { denied: ['restricted'], deniedRoles: ['restricted'], allowedRoles: [] },
    });
    const hallWith = (allowedRoles: string[]) =>
      channel({
        id: 'hall',
        overwrites: { denied: ['restricted'], deniedRoles: ['restricted'], allowedRoles },
      });
    expect(check(source, { hall: hallWith(['staff']) })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
    const grantsStaff = channel({
      overwrites: {
        denied: ['restricted'],
        deniedRoles: ['restricted'],
        allowedRoles: ['staff'],
      },
    });
    expect(check(grantsStaff, { hall: hallWith(['staff']) })).toEqual({ ok: true });
    // Without a role deny on the source the allow is harmless.
    expect(check(channel(), { hall: hallWith(['staff']) })).toEqual({ ok: true });
  });

  it('fails closed when the overwrites are unknown', () => {
    expect(check(channel({ overwrites: undefined }))).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
    expect(check(channel(), { hall: channel({ id: 'hall', overwrites: undefined }) })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
  });

  it('fails closed when an audience is unknown', () => {
    const blind = { audience: undefined };
    expect(check(channel(blind))).toEqual({ ok: false, reason: 'audience-mismatch' });
    expect(check(channel(), { hall: channel({ id: 'hall', ...blind }) })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
    // Even two unknowns, and even a hall nobody can see.
    expect(check(channel(blind), { hall: channel({ id: 'hall', ...blind }) })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
    expect(check(channel(blind), { hall: channel({ id: 'hall', audience: [] }) })).toEqual({
      ok: false,
      reason: 'audience-mismatch',
    });
    expect(
      check(channel({ audience: [] }), { hall: channel({ id: 'hall', audience: [] }) }),
    ).toEqual({
      ok: true,
    });
  });

  it('refuses bots, webhooks and non message types', () => {
    expect(check(channel(), { author: { bot: true, webhook: false } })).toEqual({
      ok: false,
      reason: 'bot-author',
    });
    expect(check(channel(), { author: { bot: false, webhook: true } })).toEqual({
      ok: false,
      reason: 'webhook-author',
    });
    for (const type of [
      MessageType.UserJoin,
      MessageType.ChannelPinnedMessage,
      MessageType.ChatInputCommand,
      MessageType.ThreadStarterMessage,
    ]) {
      expect(check(channel(), { type })).toEqual({ ok: false, reason: 'message-type' });
    }
  });

  it('checks the cheap channel rules on their own', () => {
    expect(channelEligibility(settings, ['src'], undefined, channel())).toEqual({ ok: true });
    expect(channelEligibility({ channelId: undefined }, ['src'], undefined, channel())).toEqual({
      ok: false,
      reason: 'hall-disabled',
    });
    expect(channelEligibility(settings, [], undefined, channel())).toEqual({
      ok: false,
      reason: 'no-allowed-channels',
    });
  });

  it('leaves a source of unknown ancestry to the full check', () => {
    // Uncached: only the id is known, its category may well be allowed.
    const unknown = channel({ id: 'x', ancestryUnknown: true });
    expect(channelEligibility(settings, ['cat'], undefined, unknown)).toEqual({ ok: true });
    // An empty list needs no ancestry to refuse.
    expect(channelEligibility(settings, [], undefined, unknown)).toEqual({
      ok: false,
      reason: 'no-allowed-channels',
    });
    // The full facts, once fetched, decide.
    expect(check(channel({ id: 'x', categoryId: 'other' }), { allowed: ['cat'] })).toEqual({
      ok: false,
      reason: 'not-allowed',
    });
    expect(check(channel({ id: 'x', categoryId: 'cat' }), { allowed: ['cat'] })).toEqual({
      ok: true,
    });
  });

  it('explains every guard', () => {
    const reasons: IneligibleReason[] = [
      'hall-disabled',
      'hall-unavailable',
      'hall-channel',
      'honeypot',
      'no-allowed-channels',
      'not-allowed',
      'private-thread',
      'nsfw-to-sfw',
      'audience-mismatch',
      'bot-author',
      'webhook-author',
      'message-type',
    ];
    expect(guardNotes.map((n) => n.reason).sort()).toEqual([...reasons].sort());
    for (const reason of reasons) {
      expect(guardNote(reason).text.length).toBeGreaterThan(10);
    }
  });
});
