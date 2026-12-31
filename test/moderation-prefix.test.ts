import { container } from '@sapphire/framework';
import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { listCases } from '../src/features/moderation/cases.js';
import {
  parsePrefixChannel,
  parsePrefixMember,
  prefixUserId,
  tokenizePrefix,
} from '../src/features/moderation/prefix-args.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeUser } from './support/interaction.js';
import { makeModWorld, member, modIds } from './support/moderation.js';

const { guildId, actorId, targetId, botId } = modIds;
const absentId = '100000000000000006';

let client: ReturnType<typeof createClient>;
let world: ReturnType<typeof makeModWorld>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  world = makeModWorld();
});

afterEach(() => {
  closeDatabase(container.db);
});

/** A message stub for a prefix command, with the replies it collects. */
let nextMessage = 0;

function makeMessage(content: string, sender: string = actorId) {
  const replies: { content?: string; components?: unknown[] }[] = [];
  const dms: { content?: string; components?: unknown[]; flags?: MessageFlags }[] = [];
  const cachedMembers = (world.guild.members as { cache?: Map<string, unknown> }).cache;
  const message = {
    id: `m${++nextMessage}`,
    content,
    guild: world.guild,
    guildId,
    channelId: '3',
    channel: { id: '3', type: 0 },
    author: makeUser(sender),
    // As in discord.js: the cached member, null when there is none.
    member: (cachedMembers?.get(sender) ?? world.members.get(sender) ?? null) as unknown,
    client: { user: makeUser(botId, true) },
    reply: vi.fn(async (body: { content?: string; components?: unknown[] }) => {
      replies.push(body);
      return body;
    }),
  };
  const senderStub = {
    send: vi.fn(
      async (body: { content?: string; components?: unknown[]; flags?: MessageFlags }) => {
        dms.push(body);
        return body;
      },
    ),
  };
  Object.defineProperty(message, 'author', { value: { ...message.author, send: senderStub.send } });
  return { message, replies, dms, senderStub };
}

/** Runs a prefix command and returns what it answered. */
async function prefix(name: string, raw: string, sender: string = actorId, cached = true) {
  const { message, replies, dms, senderStub } = makeMessage(`?${name} ${raw}`.trim(), sender);
  if (!cached) message.member = null;
  const command = client.stores.get('commands').get(name);
  if (!command) throw new Error(`Sapphire did not load ?${name}`);
  const runnable = command as unknown as {
    messageRun: (m: never, a: never) => Promise<unknown>;
  };
  await runnable.messageRun(
    message as never,
    {
      commandContext: { commandPrefix: '?' },
    } as never,
  );
  return { replies, dms, text: cardText(replies[0]), senderStub };
}

describe('the prefix parser', () => {
  it('keeps a quoted reason together and splits the flags off', () => {
    expect(tokenizePrefix('"too many caps" please')).toEqual(['too many caps', 'please']);
    const parsed = parsePrefixMember('warn', '<@123> "too many caps" --notify');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.target).toBe('<@123>');
    expect(parsed.value.text).toBe('too many caps');
    expect(parsed.value.notify).toBe(true);
  });

  it('closes a smart-quoted reason on its closing quote and still reads the flags', () => {
    const ban = parsePrefixMember('ban', `${absentId} “raid” --duration 7d`);
    expect(ban.ok && ban.value).toMatchObject({ text: 'raid', duration: '7d' });
  });

  it('keeps the quotes and line breaks of a reason as the moderator wrote them', () => {
    const warn = parsePrefixMember(
      'warn',
      `${absentId} said "go away" in\n#general --no-notify later`,
    );
    expect(warn.ok && warn.value.text).toBe('said "go away" in\n#general later');
    expect(warn.ok && warn.value.notify).toBe(false);
  });

  it('refuses a delete-hours value that is not one of the choices', () => {
    expect(parsePrefixMember('ban', `${absentId} spam --delete-hours 12`).ok).toBe(false);
    const ok = parsePrefixMember('ban', `${absentId} spam --delete-hours 24`);
    expect(ok.ok && ok.value.deleteHours).toBe(24);
  });

  it('refuses a flag the command does not have instead of leaving it in the reason', () => {
    const refused = (parsed: { ok: boolean }) => expect(parsed.ok).toBe(false);
    refused(parsePrefixMember('ban', `${absentId} spam --durations 7d`));
    refused(parsePrefixMember('ban', `${absentId} spam --duration=7d`));
    refused(parsePrefixMember('ban', `${absentId} --duration=7d 1h raid`));
    refused(parsePrefixMember('ban', `${absentId} spam —duration=7d`));
    refused(parsePrefixMember('ban', `${absentId} spam --notify=false`));
    refused(parsePrefixMember('ban', `${absentId} spam --include-reason=false`));
    refused(parsePrefixMember('ban', `${absentId} spam --no-notify,`));
    refused(parsePrefixMember('kick', `${absentId} spam --duration 7d`));
    refused(parsePrefixMember('note', `${absentId} spam --no-notify`));
    refused(parsePrefixMember('case', '5 --active-warnings'));
    refused(parsePrefixChannel('slowmode', '10s --duration 5m'));
    refused(parsePrefixChannel('lock', 'raid --author 100000000000000006'));
    const parsed = parsePrefixMember('ban', `${absentId} spam --durations 7d`);
    expect(!parsed.ok && parsed.error).toContain('`--durations`');
  });

  it('reads a flag whose dashes a keyboard joined', () => {
    for (const dash of ['—', '–']) {
      const ban = parsePrefixMember('ban', `${absentId} spam ${dash}duration 7d`);
      expect(ban.ok && ban.value).toMatchObject({ text: 'spam', duration: '7d' });
      const warn = parsePrefixMember('warn', `${absentId} spam ${dash}no-notify`);
      expect(warn.ok && warn.value).toMatchObject({ text: 'spam', notify: false });
    }
    const prose = parsePrefixMember('warn', `${absentId} spam —again -- and - again`);
    expect(prose.ok && prose.value.text).toBe('spam —again -- and - again');
  });

  it('keeps quoted text that looks like a flag in the reason', () => {
    const one = parsePrefixMember('ban', `${absentId} "--durations"`);
    expect(one.ok && one.value.text).toBe('--durations');
    const many = parsePrefixMember('ban', `${absentId} typed "--duration 7d" and "--notify"`);
    expect(many.ok && many.value).toMatchObject({
      text: 'typed "--duration 7d" and "--notify"',
      duration: undefined,
      notify: undefined,
    });
  });

  it('reads the flags after a quote that never closes, which stays in the reason', () => {
    for (const reason of ['"spam', '“spam', '6" tall', 'a “b" c', 'said "hi" and "bye']) {
      const ban = parsePrefixMember('ban', `${absentId} ${reason} --duration 7d`);
      expect(ban.ok && ban.value, reason).toMatchObject({ text: reason, duration: '7d' });
    }
  });

  it('refuses a flag that may only look quoted because another quote never closes', () => {
    for (const reason of [
      '"spam --duration 7d "again" ok',
      'said "hi --duration 7d "bye" now',
      '“spam --duration 7d “again” ok',
      'spam "--duration 7d',
      'spam “—duration 7d',
      'spam ”--duration 7d',
      'spam ”—duration 7d',
      'spam "x --durations 7d" and "more',
    ]) {
      const ban = parsePrefixMember('ban', `${absentId} ${reason}`);
      expect(!ban.ok && ban.error, reason).toContain('never closed');
    }
  });

  it('reads --channel for the channel commands and refuses one that is not a mention', () => {
    const lock = parsePrefixChannel('lock', 'raid --channel <#100000000000000009>');
    expect(lock.ok && lock.value).toMatchObject({
      channelId: '100000000000000009',
      reason: 'raid',
    });
    const slow = parsePrefixChannel('slowmode', '10s --channel <#100000000000000009> busy');
    expect(slow.ok && slow.value).toMatchObject({
      channelId: '100000000000000009',
      reason: 'busy',
    });
    expect(parsePrefixChannel('lock', '--channel general').ok).toBe(false);
  });

  it('refuses a channel reason longer than the slash command allows', () => {
    expect(parsePrefixChannel('lock', 'x'.repeat(301)).ok).toBe(false);
    expect(parsePrefixChannel('lock', 'x '.repeat(100)).ok).toBe(true);
  });

  it('reads a mention and a plain ID as the same user', () => {
    expect(prefixUserId('<@123456789012345678>')).toBe('123456789012345678');
    expect(prefixUserId('123456789012345678')).toBe('123456789012345678');
    expect(prefixUserId('not a user')).toBeUndefined();
  });

  it('refuses a case number that is not one', () => {
    const parsed = parsePrefixMember('case', 'abc');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('number of the case');
  });

  it('reads a purge count and a slowmode duration', () => {
    const purge = parsePrefixChannel('purge', '50 some reason');
    expect(purge.ok).toBe(true);
    if (purge.ok) {
      expect(purge.value.count).toBe(50);
      expect(purge.value.reason).toBe('some reason');
    }
    const slowmode = parsePrefixChannel('slowmode', '10s');
    expect(slowmode.ok).toBe(true);
    if (slowmode.ok) expect(slowmode.value.duration).toBe('10s');
    const bad = parsePrefixChannel('purge', 'many');
    expect(bad.ok).toBe(false);
  });

  it('reads the message a purge stops at, then the channel, reason and author', () => {
    const id = '100000000000000005';
    const purge = parsePrefixChannel(
      'purge',
      `until ${id} <#100000000000000009> raid spam --author <@100000000000000006>`,
    );
    expect(purge.ok && purge.value).toMatchObject({
      count: undefined,
      until: id,
      channelId: '100000000000000009',
      reason: 'raid spam',
      authorId: '100000000000000006',
    });
    expect(parsePrefixChannel('purge', 'until').ok).toBe(false);
  });

  it('refuses a purge count with a message to stop at, but not a reason starting with until', () => {
    const id = '100000000000000005';
    expect(parsePrefixChannel('purge', `100 until ${id}`).ok).toBe(false);
    expect(parsePrefixChannel('purge', `100 <#100000000000000009> Until ${id}`).ok).toBe(false);
    const reason = parsePrefixChannel('purge', '5 until further notice');
    expect(reason.ok && reason.value).toMatchObject({ count: 5, reason: 'until further notice' });
  });
});

/** A text channel the world can check permissions on, for the channel commands. */
function withChannel() {
  const channel = {
    id: '3',
    guildId,
    type: 0,
    name: 'general',
    rateLimitPerUser: 0,
    permissionsFor: () => ({ has: () => true }),
    setRateLimitPerUser: vi.fn(async (seconds: number) => {
      channel.rateLimitPerUser = seconds;
    }),
  };
  Object.assign(world.guild, {
    available: true,
    channels: {
      cache: new Map([[channel.id, channel]]),
      fetch: vi.fn(async (id: string) => (id === channel.id ? channel : null)),
    },
    members: {
      ...world.guild.members,
      cache: new Map([[actorId, { ...world.actor, isCommunicationDisabled: () => false }]]),
      me: { ...world.bot, isCommunicationDisabled: () => false },
      fetchMe: vi.fn(async () => ({ ...world.bot, isCommunicationDisabled: () => false })),
    },
  });
  return channel;
}

/** The channel lookups of the server `withChannel` set up. */
const channelFetch = () =>
  (world.guild as unknown as { channels: { fetch: ReturnType<typeof vi.fn> } }).channels.fetch;

describe('the prefix moderation commands', () => {
  it('warns a member and records the case', async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    const { text } = await prefix('warn', `<@${targetId}> Spam`);
    expect(text).toContain(`Warned <@${targetId}>`);
    expect(listCases(container.db, guildId, targetId)).toMatchObject([{ action: 'warn' }]);
    // The warning goes to the member as a DM, and the channel only shows the outcome.
    expect(cardText(world.target.send.mock.calls[0]?.[0])).toContain('staff warning');
    expect(text).not.toContain('Spam');
  });

  it('refuses a moderator without the permission and says why', async () => {
    world.actor.permissions = new PermissionsBitField(0n);
    const { text } = await prefix('kick', `<@${targetId}>`);
    expect(text).toContain('You need');
    expect(listCases(container.db, guildId, targetId)).toEqual([]);
  });

  it('does not let a moderator act on the server owner', async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.KickMembers);
    const { text } = await prefix('kick', `<@${modIds.ownerId}>`);
    expect(text).toContain("can't target");
    expect(world.members.get(modIds.ownerId)?.kick).not.toHaveBeenCalled();
  });

  it('shows the usage when the arguments do not make sense', async () => {
    const { text } = await prefix('warn', '');
    expect(text).toContain('Usage: `?warn');
    const slowmode = await prefix('slowmode', '');
    expect(slowmode.text).toContain('Usage: `?slowmode');
  });

  it("sends a case to the moderator's DMs and keeps the channel free of it", async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    await prefix('note', `<@${targetId}> a private note`);
    const { text, dms } = await prefix('case', '1');
    expect(cardText(dms[0])).toContain('a private note');
    expect(text).not.toContain('a private note');
    expect(text).toContain('DMs');
    expect(dms[0]?.flags).toBe(MessageFlags.IsComponentsV2);
  });

  it("sends a history to the moderator's DMs", async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    await prefix('note', `<@${targetId}> another private note`);
    const { text, dms } = await prefix('history', `<@${targetId}>`);
    expect(cardText(dms[0])).toContain('Moderation history');
    expect(text).not.toContain('another private note');
  });

  it('answers in the channel when the moderator cannot be reached', async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    await prefix('note', `<@${targetId}> a private note`);
    const { message, replies } = makeMessage('?case 1');
    const sender = { send: vi.fn(async () => Promise.reject(new Error('no DMs'))) };
    Object.defineProperty(message, 'author', { value: { ...message.author, send: sender.send } });
    const command = client.stores.get('commands').get('case');
    const runnable = command as unknown as {
      messageRun: (m: never, a: never) => Promise<unknown>;
    };
    await runnable.messageRun(
      message as never,
      { commandContext: { commandPrefix: '?' } } as never,
    );
    expect(cardText(replies[0])).toContain('could not DM');
    expect(cardText(replies[0])).not.toContain('a private note');
  });

  it('warns someone who left, by their user ID', async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    world.members.delete(absentId);
    const { text, dms } = await prefix('warn', `${absentId} Spam`);
    expect(text).toContain(`Warned <@${absentId}>`);
    expect(dms).toEqual([]);
  });

  it('rejects a user ID that is not one', async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    const { text } = await prefix('warn', 'not-an-id');
    expect(text).toContain('mention');
    expect(listCases(container.db, guildId, absentId)).toEqual([]);
  });

  it('keeps a timed ban, a timeout and their durations', async () => {
    world.actor.permissions = new PermissionsBitField(
      PermissionFlagsBits.BanMembers | PermissionFlagsBits.ModerateMembers,
    );
    world.bot.permissions = new PermissionsBitField(
      PermissionFlagsBits.BanMembers | PermissionFlagsBits.ModerateMembers,
    );
    const timeout = await prefix('timeout', `<@${targetId}> 30m being rude`);
    expect(timeout.text).toContain('Timed out');
    const ban = await prefix('ban', `<@${targetId}> --duration 1d`);
    expect(ban.text).toContain('Banned');
    const cases = listCases(container.db, guildId, targetId);
    expect(cases.map((entry) => entry.action)).toEqual(['ban', 'timeout']);
    expect(cases[0]?.expiresAt).toBeGreaterThan(Date.now());
  });

  it('refuses a duration that is out of bounds', async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ModerateMembers);
    const { text } = await prefix('timeout', `<@${targetId}> 29d`);
    expect(text).toContain('28 days');
    expect(listCases(container.db, guildId, targetId)).toEqual([]);
  });
});

describe('a prefix command from someone without permission', () => {
  const nobody = '100000000000000007';

  it.each([
    ['ban', `${absentId} x`],
    ['unban', `${absentId} x`],
    ['kick', `<@${targetId}> x`],
    ['timeout', `<@${targetId}> 30m`],
    ['untimeout', `<@${targetId}>`],
    ['warn', `${absentId} x`],
    ['note', `${absentId} x`],
    ['revoke-warning', '1'],
    ['edit-case', '1 x'],
    ['history', absentId],
    ['case', '1'],
  ])('refuses ?%s without asking Discord anything', async (name, raw) => {
    world.members.set(nobody, member(nobody, 1));
    const { text, dms } = await prefix(name, raw, nobody);
    expect(text).toContain('You need');
    expect(dms).toEqual([]);
    expect(world.fetch).not.toHaveBeenCalled();
    expect(world.guild.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['purge', '5'],
    ['slowmode', '10s'],
    ['lock', 'raid'],
    ['unlock', ''],
    // Not a channel here: finding that out would take a request.
    ['lock', '<#100000000000000009> raid'],
  ])('refuses ?%s %s without asking Discord anything', async (name, raw) => {
    const channel = withChannel();
    channel.permissionsFor = () => ({ has: () => false });
    const { text } = await prefix(name, raw);
    expect(text).toContain('You need View Channel');
    expect(channelFetch()).not.toHaveBeenCalled();
    expect(world.fetch).not.toHaveBeenCalled();
    expect(world.guild.fetch).not.toHaveBeenCalled();
  });

  it('checks an uncached sender with Discord before looking up the target', async () => {
    world.members.set(nobody, member(nobody, 1));
    const refused = await prefix('ban', `${absentId} x`, nobody, false);
    expect(refused.text).toContain('You need **Ban Members**');
    expect(world.fetch).toHaveBeenCalledExactlyOnceWith({ user: nobody, force: true });
    expect(world.banById).not.toHaveBeenCalled();
    // Staff are not refused for being uncached.
    const allowed = await prefix('warn', `<@${targetId}> Spam`, actorId, false);
    expect(allowed.text).toContain('Warned');
  });

  it('still refuses staff whose cached permissions are out of date', async () => {
    const { message, replies } = makeMessage(`?kick <@${targetId}>`);
    world.members.set(actorId, member(actorId, 8));
    const command = client.stores.get('commands').get('kick') as unknown as {
      messageRun: (m: never, a: never) => Promise<unknown>;
    };
    await command.messageRun(message as never, { commandContext: { commandPrefix: '?' } } as never);
    expect(cardText(replies[0])).toContain('You need **Kick Members**');
    expect(world.target.kick).not.toHaveBeenCalled();
  });
});

describe('the prefix channel commands', () => {
  it('sets a slowmode and records the case', async () => {
    withChannel();
    const { text } = await prefix('slowmode', '10s');
    expect(text).toContain('slowmode');
    expect(listCases(container.db, guildId, '3')).toMatchObject([{ action: 'slowmode' }]);
  });

  it('refuses a named channel it cannot find instead of using the current one', async () => {
    const channel = withChannel();
    const { text } = await prefix('lock', '<#100000000000000009> raid');
    expect(text).toContain('can’t find that channel');
    expect(listCases(container.db, guildId, channel.id)).toEqual([]);
  });

  it('runs ?purge until, refusing a message of another channel', async () => {
    const channel = withChannel();
    const id = '100000000000000005';
    const fetch = vi.fn(async () => ({ id }));
    Object.assign(channel, { messages: { fetch } });
    const asked = await prefix('purge', `until ${id} raid`);
    expect(JSON.stringify(asked)).toContain(`newer than https://discord.com/channels/`);
    expect(fetch).toHaveBeenCalledExactlyOnceWith({ message: id, cache: false });
    const refused = await prefix('purge', `until 100000000000000009-${id}`);
    expect(refused.text).toContain('is in <#100000000000000009>');
  });

  it('refuses a purge without a count', async () => {
    const { text } = await prefix('purge', '');
    expect(text).toContain('Usage: `?purge');
  });
});
