import { container } from '@sapphire/framework';
import {
  AuditLogEvent,
  AutoModerationActionType,
  ChannelFlags,
  ChannelFlagsBitField,
  ChannelType,
  type Client,
  type ClientUser,
  Collection,
  GatewayDispatchEvents,
  type Guild,
  type GuildBasedChannel,
  MessageType,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  Routes,
} from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { guildSettings } from '../src/db/schema.js';
import {
  autoModLimits,
  onModAuditEntry,
  onModAutoModExecution,
} from '../src/features/moderation/audit.js';
import { deletedExcerpt } from '../src/features/moderation/message-diff.js';
import { rememberMessageSnapshot } from '../src/features/moderation/message-snapshots.js';
import {
  messageDeleteLogLimits,
  onModMessageBulkDelete,
  onModMessageDelete,
  onModMessageUpdate,
} from '../src/features/moderation/messages.js';
import {
  isOwnBanPurge,
  markOwnBanPurge,
  markOwnDelete,
} from '../src/features/moderation/own-deletes.js';
import { moderationRequest } from '../src/features/moderation/rest.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { ModMessageSnapshotsListener } from '../src/listeners/mod-message-snapshots.js';
import { testDatabase } from './support/db.js';
import { deferred } from './support/deferred.js';
import { testEnv } from './support/env.js';
import {
  botId,
  guildId,
  type OverwriteSpec,
  realChannel,
  realGuild,
} from './support/hall-permissions.js';

const sourceId = '20';
const modId = '21';
const authorId = '30';
const history = PermissionFlagsBits.ReadMessageHistory;
const send = vi.fn(async (_payload: unknown) => ({}));
const fetchDeletedText = vi.fn();
let client: Client;
let channel: (id: string, options?: ChannelOptions) => GuildBasedChannel;
let guild: Guild;

interface ChannelOptions {
  type?: ChannelType;
  parentId?: string;
  nsfw?: boolean;
  flags?: ChannelFlags;
  history?: boolean;
  overwrites?: OverwriteSpec[];
}

beforeEach(() => {
  client = createClient(testEnv);
  client.user = { id: botId } as ClientUser;
  container.db = testDatabase();
  container.moderationLogBudgets = undefined;
  container.moderationAutoModTimeouts = undefined;
  container.moderationAutoModTriggers = undefined;
  container.moderationAutoModRuleNames = undefined;
  container.moderationLogQueues = undefined;
  container.moderationOwnDeletes = undefined;
  container.moderationDeleteClaims = undefined;
  container.moderationRecentDeletes = undefined;
  container.moderationMessageSnapshots = undefined;
  container.moderationAttachmentCache = undefined;
  autoModLimits.collectMs = 5;
  messageDeleteLogLimits.auditDelayMs = 1;
  send.mockClear();
  fetchDeletedText.mockClear();
  const fixture = realGuild({ [guildId]: { view: true }, '35': { view: true } });
  guild = Object.assign(fixture.guild, {
    available: true,
    channels: { cache: new Collection<string, GuildBasedChannel>() },
  }) as unknown as Guild;
  Object.assign(guild.members.me ?? {}, { permissions: new PermissionsBitField([]) });
  client.guilds.cache.set(guildId, guild);
  channel = (id, options = {}) => {
    const { overwrites = [], history: allowHistory = true } = options;
    const permissions: OverwriteSpec[] = allowHistory
      ? [{ id: guildId, type: OverwriteType.Role, allow: history }, ...overwrites]
      : overwrites;
    const stub = Object.assign(realChannel(fixture, id, permissions, options), {
      type: options.type ?? ChannelType.GuildText,
      flags: new ChannelFlagsBitField(options.flags ?? 0),
      isSendable: () => true,
      send,
    }) as unknown as GuildBasedChannel;
    client.channels.cache.set(id, stub);
    guild.channels.cache.set(id, stub);
    return stub;
  };
  channel(sourceId);
  channel(modId);
  setLogChannel(container.db, guildId, 'mod', modId, 1);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  closeDatabase(container.db);
  await client.destroy();
});

function mode(value: 'metadata' | 'content') {
  container.db
    .update(guildSettings)
    .set({ messageLogsMode: value })
    .where(eq(guildSettings.guildId, guildId))
    .run();
}

function message(overrides: Record<string, unknown> = {}) {
  return {
    author: { id: authorId, bot: false, system: false },
    channelId: sourceId,
    content: 'cached message text',
    fetch: fetchDeletedText,
    guild,
    guildId,
    id: '40',
    partial: false,
    system: false,
    type: MessageType.Default,
    webhookId: null,
    ...overrides,
  };
}

function uncached(overrides: Record<string, unknown> = {}) {
  return message({
    author: null,
    content: null,
    partial: true,
    system: null,
    type: null,
    ...overrides,
  });
}

const deleted = (snapshot = message()) => onModMessageDelete(snapshot as never);

function auditDeleter(executorId: string) {
  Object.assign(guild.members, {
    me: { permissions: new PermissionsBitField(PermissionFlagsBits.ViewAuditLog) },
  });
  const entry = {
    id: 'audit-delete',
    action: AuditLogEvent.MessageDelete,
    createdTimestamp: Date.now(),
    executorId,
    targetId: authorId,
    extra: { channel: { id: sourceId } },
  };
  const fetchAuditLogs = vi
    .fn()
    .mockResolvedValueOnce({ entries: new Collection() })
    .mockResolvedValueOnce({ entries: new Collection([['audit-delete', entry]]) });
  Object.assign(guild, { fetchAuditLogs });
  return fetchAuditLogs;
}

/** A Discord audit entry, as discord.js hands it over. */
interface DeleteEntry {
  id: string;
  action: AuditLogEvent;
  createdTimestamp: number;
  executorId: string;
  targetId: string;
  extra: { channel: { id: string }; count: number };
}

/** One moderator's deletes of the author's messages in the source channel. */
function deleteEntry({
  count = 1,
  ...rest
}: {
  count?: number;
  createdTimestamp?: number;
  executorId?: string;
} = {}): DeleteEntry {
  return {
    id: 'audit-delete',
    action: AuditLogEvent.MessageDelete,
    createdTimestamp: Date.now(),
    executorId: '31',
    targetId: authorId,
    extra: { channel: { id: sourceId }, count },
    ...rest,
  };
}

/** The audit log as each read sees it in turn: before the wait, then after it, for every delete. */
function auditReads(...reads: DeleteEntry[][]) {
  Object.assign(guild.members, {
    me: { permissions: new PermissionsBitField(PermissionFlagsBits.ViewAuditLog) },
  });
  const fetchAuditLogs = vi.fn();
  for (const entries of reads) {
    fetchAuditLogs.mockResolvedValueOnce({
      entries: new Collection(entries.map((entry) => [entry.id, entry] as const)),
    });
  }
  Object.assign(guild, { fetchAuditLogs });
  return fetchAuditLogs;
}

const cards = () => send.mock.calls.map(([payload]) => JSON.stringify(payload));

const edited = (before: Record<string, unknown>, after: Record<string, unknown>) =>
  onModMessageUpdate(before as never, after as never);
const card = () => JSON.stringify(send.mock.lastCall?.[0]);
const upload = () =>
  (
    send.mock.lastCall?.[0] as
      | {
          files?: { name: string; attachment: Buffer }[];
        }
      | undefined
  )?.files;

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const picture = {
  id: '50',
  name: 'SPOILER_picture.png',
  size: png.length,
  url: 'https://cdn.discordapp.com/attachments/20/50/SPOILER_picture.png',
  proxyUrl: 'https://media.discordapp.net/attachments/20/50/SPOILER_picture.png',
};

function seePicture(channelId = sourceId) {
  ModMessageSnapshotsListener.prototype.run({
    t: GatewayDispatchEvents.MessageCreate,
    d: {
      id: '40',
      guild_id: guildId,
      channel_id: channelId,
      author: { id: authorId },
      content: '',
      type: MessageType.Default,
      attachments: [{ ...picture, filename: picture.name, proxy_url: picture.proxyUrl }],
    },
  } as never);
}

it('defaults to off and metadata does not reveal text or guess the deleter', async () => {
  await deleted();
  expect(send).not.toHaveBeenCalled();

  mode('metadata');
  await deleted();
  expect(card()).toContain('Message Deleted');
  expect(card()).toContain('**From:** <@30>');
  expect(card()).toContain('**In:** <#20>');
  expect(card()).toContain('Message ID: `40`');
  expect(card()).toContain('Author: `30`');
  expect(card()).not.toMatch(/cached message text|Text:|Deleted by/);
});

it('names both the author and a third-party deleter from the audit log', async () => {
  mode('metadata');
  const fetchAuditLogs = auditDeleter('31');
  await deleted();
  expect(card()).toContain('**From:** <@30>');
  expect(card()).toContain('**Deleted by:** <@31>');
  expect(card()).toContain('Author: `30`');
  expect(card()).toContain('Deleter: `31`');
  expect(fetchAuditLogs).toHaveBeenCalledTimes(2);
});

it('does not add a deleter when the author deleted their own message', async () => {
  mode('metadata');
  auditDeleter(authorId);
  await deleted();
  expect(card()).toContain('**From:** <@30>');
  expect(card()).not.toContain('Deleted by');
});

it('names the moderator whose later delete only raised the count of an older audit entry', async () => {
  mode('metadata');
  // Discord keeps the entry's ID and time and raises its count for the same moderator and author.
  const older = { createdTimestamp: Date.now() - 60_000 };
  auditReads([deleteEntry({ ...older, count: 1 })], [deleteEntry({ ...older, count: 2 })]);
  await deleted();
  expect(card()).toContain('**Deleted by:** <@31>');
  expect(card()).toContain('Deleter: `31`');
});

it('does not name a moderator when an older audit entry kept its count', async () => {
  mode('metadata');
  const kept = [deleteEntry({ createdTimestamp: Date.now() - 60_000, count: 2 })];
  auditReads(kept, kept);
  await deleted();
  expect(card()).toContain('**From:** <@30>');
  expect(card()).not.toContain('Deleted by');
});

it('names neither of two overlapping deletes when one count increase cannot cover both', async () => {
  mode('metadata');
  const older = { createdTimestamp: Date.now() - 60_000 };
  const before = [deleteEntry({ ...older, count: 1 })];
  const after = [deleteEntry({ ...older, count: 2 })];
  // Both deletes read the log before the increase and after it.
  auditReads(before, before, after, after);
  await Promise.all([deleted(message({ id: '40' })), deleted(message({ id: '41' }))]);
  expect(cards()).toHaveLength(2);
  // One may be the author's own delete, which the audit log never records.
  expect(cards().filter((text) => text.includes('Deleted by'))).toHaveLength(0);
});

it("does not name a moderator for the author's own delete right after theirs", async () => {
  mode('metadata');
  const entry = deleteEntry();
  auditReads([], [entry], [entry], [entry]);
  await deleted(message({ id: '40' }));
  await deleted(message({ id: '41' }));
  const [first, second] = cards();
  expect(first).toContain('**Deleted by:** <@31>');
  expect(second).toContain('**From:** <@30>');
  expect(second).not.toContain('Deleted by');
});

it('never names the bot as the deleter', async () => {
  mode('metadata');
  auditReads([], [deleteEntry({ executorId: botId })]);
  await deleted();
  expect(card()).toContain('**From:** <@30>');
  expect(card()).not.toContain('Deleted by');
});

it('keeps metadata mode quiet about edits and deletes it cannot attribute', async () => {
  mode('metadata');
  await deleted(uncached());
  await edited(message({ content: 'before' }), message({ content: 'after' }));
  expect(send).not.toHaveBeenCalled();
});

it('does not fetch uncached deletes or infer edits from partial snapshots', async () => {
  mode('content');
  // With neither an author nor text, a delete card would only carry IDs: it is skipped.
  await deleted(uncached());
  await edited(uncached(), message({ content: 'new text' }));
  expect(send).not.toHaveBeenCalled();
  expect(fetchDeletedText).not.toHaveBeenCalled();
  // A known author still gets a card, even for a message without text (an attachment).
  await deleted(message({ content: '' }));
  expect(send).toHaveBeenCalledOnce();
  expect(card()).toContain('**From:** <@30>');
  expect(card()).not.toContain('cached message text');
});

it('uses a recent raw-event snapshot when Discord sends an uncached delete', async () => {
  mode('content');
  rememberMessageSnapshot({
    id: '40',
    guild_id: guildId,
    channel_id: sourceId,
    author: { id: authorId },
    content: 'text retained before deletion',
  });
  await deleted(uncached());
  expect(send).toHaveBeenCalledOnce();
  expect(card()).toContain('text retained before deletion');
  expect(card()).not.toContain('`text retained before deletion`');
  expect(card()).toContain('**From:** <@30>');
  expect(fetchDeletedText).not.toHaveBeenCalled();
});

it('does not turn a retained bot card into an ordinary user-message deletion log', async () => {
  mode('content');
  rememberMessageSnapshot({
    id: '40',
    guild_id: guildId,
    channel_id: sourceId,
    author: { id: '99', bot: true },
    content: 'bot card text',
  });
  await deleted(uncached());
  expect(send).not.toHaveBeenCalled();
});

it('does not turn a retained system message into an ordinary deletion log', async () => {
  mode('content');
  rememberMessageSnapshot({
    id: '40',
    guild_id: guildId,
    channel_id: sourceId,
    author: { id: authorId },
    content: 'system text',
    type: MessageType.ChannelPinnedMessage,
  });
  await deleted(uncached());
  expect(send).not.toHaveBeenCalled();
});

it('logs only real text changes, with bounded inert snippets in content mode', async () => {
  mode('content');
  const before = message({
    content: `old text @everyone <@123> \`**spoof**\` https://example.test/private\n${'z'.repeat(900)}`,
  });
  await edited(before, { ...before, embeds: ['new embed'] });
  expect(send).not.toHaveBeenCalled();

  await edited(before, message({ content: '' }));
  expect(card()).toContain('Message Edited');
  expect(card()).toContain('**Before**\\n~~old~~ ~~text~~');
  expect(card()).toContain('…');
  expect(card()).toContain('**After**\\n(no text)');
  expect(card()).toContain('https://discord.com/channels/10/20/40');
  expect(card()).toContain('https://example.test/private');
  expect(card()).not.toMatch(/<@123|@everyone|z{240}/);
  expect(upload()?.[0]?.attachment.toString()).toContain(before.content);
});

it('highlights changed words inline in edit cards', async () => {
  mode('content');
  await edited(message({ content: 'tet' }), message({ content: 'test' }));
  expect(card()).toContain('**Before**\\n~~tet~~');
  expect(card()).toContain('**After**\\n__test__');
});

it('logs stored delete snippets as plain content only when content mode is enabled', async () => {
  mode('content');
  await deleted();
  expect(card()).toContain('cached message text');
  expect(card()).not.toContain('`cached message text`');
});

it('shows deleted text as literal text: no headings, lists, subtext or masked links', () => {
  expect(deletedExcerpt('# Free Nitro')).toBe('\\# Free Nitro');
  expect(deletedExcerpt('- one')).toBe('\\- one');
  expect(deletedExcerpt('1. one')).toBe('1\\. one');
  expect(deletedExcerpt('-# small')).toBe('\\-# small');
  expect(deletedExcerpt('[Appeal form](https://evil.example)')).toBe(
    '\\[Appeal form](https://evil.example)',
  );
});

it('reuploads a spoiler image from the raw snapshot even after the original disappears', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(png))
    .mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetch);
  mode('content');
  seePicture();
  await deleted(uncached());

  expect(fetch).toHaveBeenCalledOnce();
  expect(card()).toContain('attachment://SPOILER_50-picture.png');
  expect(card()).toContain('"spoiler":true');
  expect(card()).toContain('"description":"Spoiler image from the logged message"');
  expect(upload()).toEqual([
    expect.objectContaining({ name: 'SPOILER_50-picture.png', attachment: png }),
  ]);
});

it('does not fetch or copy media in metadata mode or for an unreadable source', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  mode('metadata');
  seePicture();
  await deleted(uncached());
  expect(upload()).toBeUndefined();
  expect(card()).not.toContain(picture.name);

  mode('content');
  channel('22', { history: false });
  seePicture('22');
  await deleted(uncached({ channelId: '22' }));
  expect(send).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it('uses the Discord proxy when the original URL is gone and includes the original link as text', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(png));
  vi.stubGlobal('fetch', fetch);
  mode('content');
  await deleted(
    message({
      content: 'https://example.test/photo?p=1&v=2',
      attachments: new Collection([[picture.id, picture]]),
    }),
  );

  expect(fetch.mock.calls.map(([url]) => url)).toEqual([picture.url, picture.proxyUrl]);
  expect(card()).toContain('https://example.test/photo?p=1&v=2');
  expect(card()).not.toContain('`https://example.test/photo?p=1&v=2`');
  expect(upload()?.[0]?.attachment).toEqual(png);
});

it('still logs the message and names the unavailable file without Attach Files', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  mode('content');
  const mod = guild.channels.cache.get(modId);
  expect(mod).toBeDefined();
  if (!mod) return;
  vi.spyOn(mod, 'permissionsFor').mockReturnValue(new PermissionsBitField(0n).freeze());
  await deleted(message({ attachments: new Collection([[picture.id, picture]]) }));

  expect(card()).toContain('cached message text');
  expect(card()).toContain('Attachments unavailable');
  expect(upload()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it('drops file evidence if the source becomes unreadable during a download', async () => {
  const download = deferred<Response>();
  const fetch = vi.fn(() => download.promise);
  vi.stubGlobal('fetch', fetch);
  mode('content');
  const pending = deleted(message({ attachments: new Collection([[picture.id, picture]]) }));
  expect(fetch).toHaveBeenCalledOnce();
  channel(sourceId, { history: false });
  download.resolve(new Response(png));

  await pending;
  expect(send).not.toHaveBeenCalled();
});

it('logs an attachment-only edit and names a removed file when Discord no longer serves it', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 404 })),
  );
  mode('content');
  await edited(
    message({
      content: '',
      attachments: new Collection([[picture.id, picture]]),
    }),
    message({ content: '' }),
  );
  expect(card()).toContain('Message Edited');
  expect(card()).toContain('Removed files');
  expect(card()).toContain('Attachments unavailable');
  expect(upload()).toBeUndefined();
});

it('adds a transcript and available files to the bulk delete summary in content mode', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(png)),
  );
  mode('content');
  const content = 'photo https://example.test/photo';
  await onModMessageBulkDelete(
    new Collection([
      ['40', message({ content, attachments: new Collection([[picture.id, picture]]) })],
      ['41', uncached({ id: '41' })],
    ]) as never,
    guild.channels.cache.get(sourceId) as never,
  );
  expect(card()).toContain('**Messages:** 2');
  expect(upload()?.[0]?.attachment.toString()).toContain(content);
  expect(upload()?.[1]?.attachment).toEqual(png);
});

it('skips log channels and their threads and known non-user messages', async () => {
  mode('content');
  const config = channel('22');
  const economy = channel('23');
  const thread = channel('24', { type: ChannelType.PublicThread, parentId: config.id });
  setLogChannel(container.db, guildId, 'config', config.id, 1);
  setLogChannel(container.db, guildId, 'economy', economy.id, 1);
  for (const channelId of [modId, config.id, economy.id, thread.id]) {
    await deleted(uncached({ channelId }));
  }
  await deleted(message({ author: { id: '31', bot: true } }));
  await deleted(message({ author: { id: botId, bot: false } }));
  await deleted(message({ webhookId: '31' }));
  await deleted(message({ system: true, type: MessageType.ChannelPinnedMessage }));
  await edited(message({ content: 'previous', webhookId: '31' }), message({ webhookId: '31' }));
  expect(send).not.toHaveBeenCalled();
});

it('does not copy even IDs from unsupported, missing, or restricted source audiences', async () => {
  mode('metadata');
  channel('22', { history: false });
  channel('23', { overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }] });
  channel('24', {
    overwrites: [
      { id: authorId, type: OverwriteType.Member, deny: PermissionFlagsBits.ViewChannel },
    ],
  });
  channel('25', { type: ChannelType.PrivateThread, parentId: sourceId });
  channel('26', { type: ChannelType.GuildVoice });
  channel('27', { type: ChannelType.GuildStageVoice });
  channel('28', { type: ChannelType.GuildForum });
  channel('29', { type: ChannelType.PublicThread, parentId: '28' });
  for (const channelId of ['22', '23', '24', '25', '26', '27', '28', '29', 'missing']) {
    await deleted(message({ channelId }));
  }
  expect(send).not.toHaveBeenCalled();
  guild.channels.cache.delete(modId);
  await deleted();
  expect(send).not.toHaveBeenCalled();
});

it('rejects an obfuscated mod log rather than treating placeholder overwrites as private', async () => {
  mode('content');
  channel(sourceId, { overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }] });
  channel(modId, {
    flags: ChannelFlags.ChannelObfuscated,
    overwrites: [{ id: guildId, type: OverwriteType.Role, deny: PermissionFlagsBits.ViewChannel }],
  });
  await deleted();
  expect(send).not.toHaveBeenCalled();
});

it.each(['audience changed', 'route moved', 'logging narrowed'] as const)(
  'does not dispatch a private excerpt after it queues and %s',
  async (change) => {
    mode('content');
    const firstDispatched = deferred();
    const release = deferred<Response>();
    const transport = vi.fn(async () => Response.json({ id: 'posted' }));
    transport.mockImplementationOnce(() => {
      firstDispatched.resolve();
      return release.promise;
    });
    const rest = new REST({ makeRequest: moderationRequest(transport) }).setToken('test');
    const route = Routes.channelMessages(modId);
    const earlier = rest.post(route, { body: { content: 'another request' } });
    await firstDispatched.promise;
    send.mockImplementationOnce(
      (payload) => rest.post(route, { body: payload }) as Promise<object>,
    );
    const queued = deleted();
    expect(send).toHaveBeenCalledOnce();

    if (change === 'route moved') {
      setLogChannel(container.db, guildId, 'mod', channel('22').id, 2);
    } else if (change === 'logging narrowed') {
      mode('metadata');
    } else {
      channel(sourceId, { overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }] });
    }
    release.resolve(Response.json({ id: 'earlier' }));
    await Promise.all([earlier, queued]);
    expect(transport).toHaveBeenCalledOnce();
  },
);

it('rechecks permissions before discord.js retries a transient log failure', async () => {
  mode('content');
  const transport = vi.fn(async () => Response.json({ id: 'posted' }));
  transport.mockImplementationOnce(async () => {
    channel(sourceId, { overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }] });
    return new Response(null, { status: 502 });
  });
  const rest = new REST({ makeRequest: moderationRequest(transport) }).setToken('test');
  send.mockImplementationOnce(
    (payload) => rest.post(Routes.channelMessages(modId), { body: payload }) as Promise<object>,
  );
  await deleted();
  expect(transport).toHaveBeenCalledOnce();
});

it('uses the source’s current permissions rather than the cached message’s earlier audience', async () => {
  mode('metadata');
  const snapshot = message();
  await deleted(snapshot);
  expect(send).toHaveBeenCalledTimes(1);

  // Deliberate: a category's own overwrites don't decide who reads the channel, so they are not
  // checked; the source's current overwrites are.
  channel('22', {
    type: ChannelType.GuildCategory,
    overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }],
  });
  channel(sourceId, { parentId: '22' });
  await deleted(snapshot);
  expect(send).toHaveBeenCalledTimes(2);

  channel(sourceId, {
    parentId: '22',
    overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }],
  });
  await deleted(snapshot);
  expect(send).toHaveBeenCalledTimes(2);
  // The same deny on the log channel's View Channel makes it safe again.
  channel(modId, {
    overwrites: [{ id: '35', type: OverwriteType.Role, deny: PermissionFlagsBits.ViewChannel }],
  });
  await deleted(snapshot);
  expect(send).toHaveBeenCalledTimes(3);
});

it('checks the text parent’s NSFW setting and suppresses spoiler and obfuscated sources', async () => {
  mode('content');
  channel(sourceId, { nsfw: true });
  const thread = channel('22', { type: ChannelType.PublicThread, parentId: sourceId });
  await deleted(message({ channelId: thread.id }));
  expect(send).not.toHaveBeenCalled();

  channel(modId, { nsfw: true });
  await deleted(message({ channelId: thread.id }));
  expect(send).toHaveBeenCalledTimes(1);

  channel(sourceId, { flags: ChannelFlags.IsSpoilerChannel });
  await deleted(message({ channelId: thread.id }));
  await deleted();
  channel(sourceId, { flags: ChannelFlags.ChannelObfuscated });
  await deleted();
  expect(send).toHaveBeenCalledTimes(1);
});

it('summarizes a bulk delete once, without texts or invented attribution', async () => {
  mode('content');
  const messages = new Collection([
    ['40', message()],
    ['41', uncached({ id: '41' })],
    ['42', message({ id: '42', author: { id: botId, bot: true } })],
  ]);
  await onModMessageBulkDelete(messages as never, guild.channels.cache.get(sourceId) as never);
  expect(send).toHaveBeenCalledTimes(1);
  expect(card()).toContain('Messages bulk deleted');
  expect(card()).toContain('**Messages:** 2');
  expect(card()).not.toMatch(/cached message text|<@|Deleted by/);
});

it("does not report or quote the bot's own deletions", async () => {
  mode('content');
  markOwnDelete(sourceId, '40');
  await deleted();
  expect(send).not.toHaveBeenCalled();
  await deleted(message({ id: '41' }));
  expect(send).toHaveBeenCalledTimes(1);
});

it("does not count the bot's own deletions in a bulk delete, cached or not", async () => {
  mode('content');
  markOwnDelete(sourceId, '40');
  markOwnDelete(sourceId, '41');
  const channel = guild.channels.cache.get(sourceId) as never;
  await onModMessageBulkDelete(
    new Collection([
      ['40', message()],
      ['41', uncached({ id: '41' })],
    ]) as never,
    channel,
  );
  expect(send).not.toHaveBeenCalled();
  await onModMessageBulkDelete(
    new Collection([
      ['40', message()],
      ['43', message({ id: '43' })],
    ]) as never,
    channel,
  );
  expect(card()).toContain('**Messages:** 1');
});

it('caps a burst of external audit entries', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_200_000);
  const entry = { action: AuditLogEvent.MemberBanAdd, executorId: '55', createdTimestamp: 1000 };
  for (let i = 0; i < 40; i++) {
    await onModAuditEntry(
      { ...entry, id: String(i), targetId: authorId, changes: [] } as never,
      guild,
    );
  }
  expect(send).toHaveBeenCalledTimes(30);
});

it('drops a noisy burst without queuing old events into the next window', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_200_000);
  mode('metadata');
  for (let i = 0; i < 12; i++) await deleted(message({ id: String(40 + i) }));
  expect(send).toHaveBeenCalledTimes(10);

  vi.setSystemTime(1_230_000);
  await deleted(message({ id: '90' }));
  expect(send).toHaveBeenCalledTimes(11);
  expect(card()).toContain('Message ID: `90`');
});

it('shares only native AutoMod metadata from a known public source, even if message logs are off', async () => {
  const restricted = channel('22', { history: false });
  const execution = {
    action: {
      type: AutoModerationActionType.BlockMessage,
      metadata: { customMessage: 'rule text' },
    },
    guild,
    ruleId: '44',
    userId: authorId,
    content: 'original message text',
    matchedKeyword: 'private keyword',
    matchedContent: 'private match',
  };
  await onModAutoModExecution({ ...execution, channelId: restricted.id } as never);
  await onModAutoModExecution({ ...execution, channelId: null } as never);
  expect(send).not.toHaveBeenCalled();

  await onModAutoModExecution({ ...execution, channelId: sourceId } as never);
  expect(card()).toContain('AutoMod · a rule');
  expect(card()).toContain('Rule `44`');
  expect(card()).toContain('**Member:** <@30> · `30`');
  expect(card()).toContain('Blocked the message.');
  expect(card()).not.toMatch(/rule text|original message text|private keyword|private match/);
});

it('drops a queued AutoMod card if the current log route can no longer read its source', async () => {
  channel(sourceId, { overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }] });
  channel(modId, {
    overwrites: [{ id: '35', type: OverwriteType.Role, deny: PermissionFlagsBits.ViewChannel }],
  });
  const broad = channel('22');
  const execution = {
    action: { type: AutoModerationActionType.BlockMessage, metadata: {} },
    guild,
    ruleId: '44',
    userId: authorId,
    channelId: sourceId,
  };
  await onModAutoModExecution(execution as never);
  expect(send).toHaveBeenCalledOnce();
  const queued = onModAutoModExecution(execution as never);
  setLogChannel(container.db, guildId, 'mod', broad.id, 2);
  await queued;
  expect(send).toHaveBeenCalledOnce();
});

it('keeps two same-rule AutoMod blocks distinct when Discord omits both message IDs', async () => {
  const execution = {
    action: { type: AutoModerationActionType.BlockMessage, metadata: {} },
    guild,
    ruleId: '44',
    userId: authorId,
    channelId: sourceId,
  };
  await Promise.all([
    onModAutoModExecution(execution as never),
    onModAutoModExecution(execution as never),
  ]);
  expect(send).toHaveBeenCalledTimes(2);
  for (const [payload] of send.mock.calls) {
    expect(JSON.stringify(payload)).toContain('Blocked the message.');
  }
});

it('keeps AutoMod matches separate by source and by message when Discord supplies an ID', async () => {
  const second = channel('22');
  const trigger = (channelId: string, messageId?: string) =>
    onModAutoModExecution({
      action: { type: AutoModerationActionType.BlockMessage, metadata: {} },
      guild,
      ruleId: '44',
      userId: authorId,
      channelId,
      messageId,
    } as never);
  await Promise.all([
    trigger(sourceId),
    trigger(second.id),
    trigger(sourceId, '101'),
    trigger(sourceId, '102'),
  ]);
  expect(
    send.mock.calls.map(([payload]) => JSON.stringify(payload).includes(`<#${second.id}>`)),
  ).toEqual([false, true, false, false]);
});

it('routes the external staff actor from Discord without leaking the audit reason or duplicating its own action', async () => {
  const entry = {
    action: AuditLogEvent.MemberKick,
    id: '42',
    targetId: authorId,
    createdTimestamp: 1000,
    reason: 'private reason',
    changes: [],
  };
  await onModAuditEntry({ ...entry, executorId: botId } as never, guild);
  expect(send).not.toHaveBeenCalled();
  await onModAuditEntry({ ...entry, executorId: '55' } as never, guild);
  expect(card()).toContain("From Discord's audit log");
  expect(card()).toContain('**Moderator:** <@55> · `55`');
  expect(card()).not.toContain('private reason');
});

it('does not report or count the messages a ban by the bot deletes', async () => {
  mode('content');
  const purged = '31';
  markOwnBanPurge(guildId, purged);
  const author = { id: purged, bot: false, system: false };
  await deleted(message({ author }));
  expect(send).not.toHaveBeenCalled();
  await onModMessageBulkDelete(
    new Collection([
      ['40', message({ author })],
      ['41', message({ id: '41', author })],
    ]) as never,
    guild.channels.cache.get(sourceId) as never,
  );
  expect(send).not.toHaveBeenCalled();
  await onModMessageBulkDelete(
    new Collection([
      ['40', message({ author })],
      ['41', message({ id: '41' })],
    ]) as never,
    guild.channels.cache.get(sourceId) as never,
  );
  expect(card()).toContain('**Messages:** 1');
  await deleted(message({ id: '42' }));
  expect(card()).toContain('Message ID: `42`');
});

it('forgets a ban purge marker after a while and keeps servers apart', () => {
  markOwnBanPurge(guildId, '31', 1_000);
  expect(isOwnBanPurge(guildId, '31', 1_001)).toBe(true);
  expect(isOwnBanPurge('other', '31', 1_001)).toBe(false);
  expect(isOwnBanPurge(guildId, '31', 1_000 + 10 * 60_000)).toBe(false);
});

it('does not repeat an AutoMod timeout as an audit log timeout card', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_200_000);
  const timeout = (userId: string, channelId: string) =>
    onModAutoModExecution({
      action: { type: AutoModerationActionType.Timeout, metadata: { durationSeconds: 60 } },
      guild,
      ruleId: '44',
      userId,
      channelId,
    } as never);
  const audit = (targetId: string) =>
    onModAuditEntry(
      {
        action: AuditLogEvent.MemberUpdate,
        id: `audit-${targetId}`,
        executorId: '77',
        targetId,
        createdTimestamp: 1_200_000,
        changes: [
          {
            key: 'communication_disabled_until',
            old: undefined,
            new: new Date(1_260_000).toISOString(),
          },
        ],
      } as never,
      guild,
    );
  await timeout(authorId, sourceId);
  expect(send).toHaveBeenCalledTimes(1);
  await audit(authorId);
  expect(send).toHaveBeenCalledTimes(1);
  await audit('31');
  expect(send).toHaveBeenCalledTimes(2);

  // When the AutoMod card was not posted, the audit card is the only trace, so it stays.
  const restricted = channel('22', { history: false });
  await timeout('32', restricted.id);
  await audit('32');
  expect(send).toHaveBeenCalledTimes(3);
  expect(card()).toContain('Member timed out');

  // The marker is short-lived.
  vi.setSystemTime(1_300_000);
  await audit(authorId);
  expect(send).toHaveBeenCalledTimes(4);
});

it('keeps the audit timeout card when a moderator, not AutoMod, set it', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_200_000);
  await onModAutoModExecution({
    action: { type: AutoModerationActionType.Timeout, metadata: { durationSeconds: 60 } },
    guild,
    ruleId: '44',
    userId: authorId,
    channelId: sourceId,
  } as never);
  expect(send).toHaveBeenCalledTimes(1);
  const audit = (until: number, executor?: { id: string; bot: boolean; system: boolean }) =>
    onModAuditEntry(
      {
        action: AuditLogEvent.MemberUpdate,
        id: `audit-${until}`,
        executorId: executor?.id ?? '77',
        executor: executor ?? null,
        targetId: authorId,
        createdTimestamp: 1_200_000,
        changes: [{ key: 'communication_disabled_until', new: new Date(until).toISOString() }],
      } as never,
      guild,
    );
  // A known human moderator inside the window, even with the same length.
  await audit(1_260_000, { id: '55', bot: false, system: false });
  expect(send).toHaveBeenCalledTimes(2);
  // A different length is a different timeout.
  await audit(1_200_000 + 3_600_000);
  expect(send).toHaveBeenCalledTimes(3);
  // AutoMod acting for the member (the member as executor) or a bot or system user is skipped.
  await audit(1_260_000, { id: authorId, bot: false, system: false });
  await audit(1_261_000, { id: '78', bot: false, system: true });
  await audit(1_259_000);
  expect(send).toHaveBeenCalledTimes(3);
});

it('posts a card for each of 8 simultaneous AutoMod triggers, however slow Discord is', async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetchRule = vi.fn(async () => {
    await gate;
    return { name: 'No invites' };
  });
  Object.assign(guild, { autoModerationRules: { fetch: fetchRule } });
  send.mockImplementation(async () => {
    await gate;
    return {};
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const triggers = Array.from({ length: 8 }, (_, i) =>
      onModAutoModExecution({
        action: { type: AutoModerationActionType.BlockMessage, metadata: {} },
        guild,
        ruleId: '44',
        userId: String(60 + i),
        channelId: sourceId,
      } as never),
    );
    // Long past the collect window, with the rule fetch and the sends still waiting.
    await vi.advanceTimersByTimeAsync(autoModLimits.collectMs * 10);
    expect(send).not.toHaveBeenCalled();
    release();
    expect(await Promise.all(triggers)).toEqual(Array(8).fill(true));
    expect(send).toHaveBeenCalledTimes(8);
    expect(fetchRule).toHaveBeenCalledOnce();
  } finally {
    send.mockImplementation(async () => ({}));
  }
});

it('posts AutoMod cards in trigger order, timed at the first trigger, however names resolve', async () => {
  let release = () => {};
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetchRule = vi.fn(async ({ autoModerationRule }: { autoModerationRule: string }) => {
    if (autoModerationRule === '44') await slow;
    return { name: autoModerationRule === '44' ? 'No invites' : 'No slurs' };
  });
  Object.assign(guild, { autoModerationRules: { fetch: fetchRule } });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const first = 1_800_000_000_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(first);
  const trigger = (ruleId: string) =>
    onModAutoModExecution({
      action: { type: AutoModerationActionType.BlockMessage, metadata: {} },
      guild,
      ruleId,
      userId: authorId,
      channelId: sourceId,
    } as never);
  const a = trigger('44');
  clock.mockReturnValue(first + 120_000);
  const b = trigger('45');
  // The second rule's name is known first; its card still waits its turn.
  await vi.advanceTimersByTimeAsync(autoModLimits.collectMs * 6);
  expect(send).not.toHaveBeenCalled();
  release();
  await Promise.all([a, b]);
  const cards = send.mock.calls.map(([payload]) => JSON.stringify(payload));
  expect(cards).toHaveLength(2);
  expect(cards[0]).toContain('AutoMod · No invites');
  expect(cards[0]).toContain(`<t:${first / 1000}:f>`);
  expect(cards[1]).toContain('AutoMod · No slurs');
  expect(cards[1]).toContain(`<t:${(first + 120_000) / 1000}:f>`);
  clock.mockRestore();
});

it('keeps posting AutoMod cards after one fails to send', async () => {
  send.mockRejectedValueOnce(new Error('Missing Access'));
  const trigger = (userId: string) =>
    onModAutoModExecution({
      action: { type: AutoModerationActionType.BlockMessage, metadata: {} },
      guild,
      ruleId: '44',
      userId,
      channelId: sourceId,
    } as never);
  await Promise.all([trigger('61'), trigger('62')]);
  expect(send).toHaveBeenCalledTimes(2);
});

it.each(['delivered', 'source restricted', 'send failed', 'dispatch denied'] as const)(
  'deduplicates an audit timeout arriving during AutoMod collection only if the card is delivered (%s)',
  async (outcome) => {
    const transport = vi.fn(async () => Response.json({ id: 'unexpected' }));
    autoModLimits.collectMs = 40;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(1_800_000_000_000);
    const now = Date.now();
    const execution = {
      guild,
      ruleId: '44',
      autoModerationRule: { name: 'Private rule name' },
      userId: authorId,
      channelId: sourceId,
      matchedContent: 'private message text',
    };
    const trigger = onModAutoModExecution({
      ...execution,
      action: { type: AutoModerationActionType.BlockMessage, metadata: {} },
    } as never);
    await onModAutoModExecution({
      ...execution,
      action: { type: AutoModerationActionType.Timeout, metadata: { durationSeconds: 60 } },
    } as never);
    const audit = onModAuditEntry(
      {
        action: AuditLogEvent.MemberUpdate,
        id: 'audit-during',
        executorId: authorId,
        targetId: authorId,
        createdTimestamp: now,
        changes: [
          { key: 'communication_disabled_until', new: new Date(now + 60_000).toISOString() },
        ],
      } as never,
      guild,
    );

    if (outcome === 'source restricted') {
      channel(sourceId, { overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }] });
    } else if (outcome === 'send failed') {
      send.mockRejectedValueOnce(new Error('Missing Access'));
    } else if (outcome === 'dispatch denied') {
      const rest = new REST({ makeRequest: moderationRequest(transport) }).setToken('test');
      send.mockImplementationOnce((payload) => {
        channel(sourceId, { overwrites: [{ id: '35', type: OverwriteType.Role, deny: history }] });
        return rest.post(Routes.channelMessages(modId), { body: payload }) as Promise<object>;
      });
    }
    await vi.advanceTimersByTimeAsync(autoModLimits.collectMs - 1);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([trigger, audit]);
    expect(send).toHaveBeenCalledTimes(
      outcome === 'send failed' || outcome === 'dispatch denied' ? 2 : 1,
    );
    expect(transport).not.toHaveBeenCalled();
    if (outcome === 'delivered') {
      expect(card()).toContain('AutoMod · Private rule name');
    } else {
      expect(card()).toContain('Member timed out');
      expect(card()).toContain("From Discord's audit log");
      expect(card()).not.toMatch(/AutoMod|Private rule name|private message text|<#20>|Rule `44`/);
    }
  },
);

it('posts one card for every action of one AutoMod trigger, with the rule name', async () => {
  const fetchRule = vi.fn(async () => ({ name: 'No invites' }));
  Object.assign(guild, { autoModerationRules: { fetch: fetchRule } });
  const execution = (type: AutoModerationActionType, metadata = {}) =>
    onModAutoModExecution({
      action: { type, metadata },
      guild,
      ruleId: '44',
      userId: authorId,
      channelId: sourceId,
    } as never);
  await Promise.all([
    execution(AutoModerationActionType.BlockMessage),
    execution(AutoModerationActionType.SendAlertMessage),
    execution(AutoModerationActionType.Timeout, { durationSeconds: 300 }),
  ]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(card()).toContain('AutoMod · No invites');
  expect(card()).toContain('Blocked the message, sent an alert and timed them out for 5 minutes.');
  expect(card()).not.toContain('Rule `44`');
  // The name is fetched once and reused.
  await execution(AutoModerationActionType.BlockMessage);
  expect(send).toHaveBeenCalledTimes(2);
  expect(fetchRule).toHaveBeenCalledTimes(1);
});
