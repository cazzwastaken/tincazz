import { container } from '@sapphire/framework';
import {
  ChannelType,
  EmbedType,
  MessageFlags,
  MessageType,
  PermissionFlagsBits as P,
  PermissionsBitField,
  Routes,
} from 'discord.js';
import fc from 'fast-check';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase, type Db, openDatabase } from '../src/db/index.js';
import { appealableCase, appealReplies, setAppealsChannel } from '../src/features/appeals/index.js';
import { noCase } from '../src/features/moderation/case-views.js';
import {
  caseByInteraction,
  countActiveWarnings,
  getCase,
  reserveCase,
  revokeWarning,
} from '../src/features/moderation/cases.js';
import { decodeHistoryId } from '../src/features/moderation/custom-ids.js';
import { type DynoMessage, parseDynoMessage } from '../src/features/moderation/dyno-parser.js';
import { historyButton, historyMenu } from '../src/features/moderation/member-command.js';
import { getTempBan } from '../src/features/moderation/temp-bans.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';

const guildId = '100000000000000001';
const channelId = '100000000000000002';
const actorId = '100000000000000003';
const targetId = '100000000000000004';
const dynoId = '161660517914509312';
const historyRead = P.ViewChannel | P.ReadMessageHistory;
const timestamp = '2018-05-23T18:34:00.000Z';
const reason = 'Private <@1234> [masked](https://example.com/) **bold**';
const messageId = (n: number) => String(200_000_000_000_000_000n + BigInt(n));

function legacy(kind = 'Ban', n = 1, raw = reason, at = timestamp): DynoMessage {
  return {
    id: messageId(n),
    channel_id: channelId,
    author: {
      id: dynoId,
      bot: true,
      username: 'Dyno',
      avatar: null,
      discriminator: '3861',
      global_name: null,
    },
    type: MessageType.Default,
    content: '',
    attachments: [],
    embeds: [
      {
        type: EmbedType.Rich,
        author: { name: `Case ${n} | ${kind} | member#1234` },
        footer: { text: `ID: ${targetId}` },
        timestamp: at,
        fields: [
          { name: 'User', value: `<@!${targetId}>`, inline: true },
          { name: 'Moderator', value: `<@${actorId}>`, inline: true },
          ...(kind === 'Ban' ? [{ name: 'Length', value: '60 minutes', inline: true }] : []),
          { name: 'Reason', value: raw, inline: true },
        ],
      },
    ],
  };
}

const parse = (message: DynoMessage) => parseDynoMessage(message, guildId, channelId);

function world(messages: DynoMessage[] = []) {
  const actor = {
    id: actorId,
    permissions: new PermissionsBitField(P.ManageGuild | P.ManageMessages),
  };
  const bot = { id: 'bot' };
  const perms = { actor: historyRead, bot: historyRead };
  const channel = {
    id: channelId,
    type: ChannelType.GuildText,
    guildId,
    permissionsFor: (member: object) =>
      new PermissionsBitField(member === actor ? perms.actor : perms.bot),
  };
  let exists = true;
  const get = vi.fn(async (_route: string, _options: { query: URLSearchParams }) => messages);
  const guild = {
    id: guildId,
    ownerId: 'owner',
    fetch: vi.fn(async () => undefined),
    members: { fetch: vi.fn(async () => actor), fetchMe: vi.fn(async () => bot) },
    channels: {
      fetch: vi.fn(async (id?: string) =>
        id ? (exists ? channel : null) : new Map(exists ? [[channelId, channel]] : []),
      ),
    },
    client: { rest: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } },
  };
  return {
    actor,
    guild,
    get,
    perms,
    deleteChannel: () => {
      exists = false;
    },
  };
}

let client: ReturnType<typeof createClient>;
let db: Db;
beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});
beforeEach(() => {
  db = openDatabase(':memory:');
  container.db = db;
});
afterEach(() => closeDatabase(db));

interface HistoryReply {
  content: string;
  components?: unknown[];
}

async function slash(
  guild: ReturnType<typeof world>['guild'],
  commandName: 'settings' | 'mod',
  subcommand: string,
  options: Record<string, unknown>,
) {
  const interaction = makeChatInput(client, {
    commandName,
    subcommand,
    subcommandGroup: commandName === 'settings' ? 'import' : undefined,
    options,
    guild,
    guildId,
    userId: actorId,
  });
  const command = client.stores.get('commands').get(commandName);
  if (!command?.chatInputRun) throw new Error(`Missing ${commandName} command`);
  await command.chatInputRun(interaction as never, {} as never);
  expect(interaction.deferReply).toHaveBeenCalledExactlyOnceWith({ flags: MessageFlags.Ephemeral });
  expect(interaction.reply).not.toHaveBeenCalled();
  return interaction.editReply.mock.lastCall?.[0] as HistoryReply;
}

const run = (w: ReturnType<typeof world>, options: Record<string, unknown> = {}) =>
  slash(w.guild, 'settings', 'dyno', { channel: { id: channelId }, ...options });
const saved = (n: number) => caseByInteraction(db, guildId, `import:dyno:${messageId(n)}`);

function native(action: 'warn' | 'ban', id: string, createdAt = Date.parse(timestamp)) {
  return reserveCase(db, {
    guildId,
    actorId,
    targetId,
    interactionId: id,
    action,
    reason: `Native ${id}`,
    createdAt,
    status: 'applied',
  }).entry;
}

async function turnHistoryPage(
  w: ReturnType<typeof world>,
  view: HistoryReply,
  label: 'Older' | 'Newer',
): Promise<HistoryReply> {
  const buttons = JSON.parse(JSON.stringify(view.components))[0].components;
  const button = buttons.find((entry: { label: string }) => entry.label === label);
  const cursor = decodeHistoryId(button.custom_id);
  if (!cursor || button.disabled) throw new Error(`No active ${label} button`);
  const editReply = vi.fn();
  await historyButton(
    { guild: w.guild, user: makeUser(actorId), deferUpdate: vi.fn(), editReply } as never,
    db,
    cursor,
  );
  return editReply.mock.lastCall?.[0] as HistoryReply;
}

const spoof = (message: DynoMessage): DynoMessage[] => [
  { ...message, author: { ...message.author, id: actorId } },
  { ...message, author: { ...message.author, bot: false } },
  { ...message, webhook_id: dynoId },
  { ...message, flags: MessageFlags.IsCrosspost },
  { ...message, flags: MessageFlags.Crossposted },
  { ...message, channel_id: actorId },
  { ...message, guild_id: actorId },
];

describe('historical Dyno template', () => {
  it('uses the footer for the legacy username form and never for a conflicting mention', () => {
    const message = legacy('Unban');
    const embed = message.embeds[0];
    if (!embed?.fields?.[0]) throw new Error('Missing fixture User field');
    embed.fields[0].value = 'member#1234';
    expect(parse(message)).toMatchObject({
      kind: 'case',
      entry: { action: 'unban', targetId, actorId },
    });
    embed.fields[0].value = `<@${actorId}>`;
    expect(parse(message)).toEqual({ kind: 'unknown' });
    embed.fields[0].value = `<@${targetId}>`;
    embed.fields.push({ name: 'Reason', value: 'another reason' });
    expect(parse(message)).toEqual({ kind: 'unknown' });
  });

  it('never accepts forged provenance or guesses action names, even for plausible reasons', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 80 }), (raw) => {
        const message = legacy('Kick', 1, raw);
        for (const forged of spoof(message)) expect(parse(forged)).toEqual({ kind: 'unrelated' });
        for (const kind of ['kick', 'Kick Member', 'Temp Ban', 'toString', '__proto__']) {
          expect(parse(legacy(kind, 1, raw))).toEqual({ kind: 'unknown' });
        }
      }),
    );
  });

  it('bounds free text by code points and drops invisible control characters', () => {
    fc.assert(
      fc.property(fc.integer({ min: 490, max: 530 }), (n) => {
        const parsed = parse(legacy('Warn', 1, `\u202e${'😎'.repeat(n)}\u0000`));
        expect(parsed).toMatchObject({
          kind: 'case',
          entry: { reason: '😎'.repeat(Math.min(n, 500)) },
        });
      }),
    );
  });
});

describe('/settings import dyno', () => {
  it('previews by default, saves only original cases, reports skips, and deduplicates saves', async () => {
    const w = world([
      { ...legacy('Warn', 5), webhook_id: dynoId },
      legacy('Clear Warn', 4),
      legacy('Mute', 3),
      legacy('Kick', 2),
      legacy(),
    ]);
    const preview = await run(w);
    expect(preview.content).toContain('Would import: **2**');
    expect(preview.content).toContain('Unrecognised Dyno messages: **1**');
    expect(preview.content).toContain('Not original Dyno messages: **1**');
    expect(preview.content).toContain('Unsupported actions: Mute: 1');
    expect(preview.content).not.toContain('Private');
    expect(getCase(db, guildId, 1)).toBeUndefined();
    expect((await run(w, { 'dry-run': false })).content).toContain('Imported: **2**');
    expect(saved(1)).toMatchObject({
      importChannelId: channelId,
      actorId,
      targetId,
      action: 'ban',
      status: 'applied',
      reason,
      createdAt: Date.parse(timestamp),
      expiresAt: null,
      relatedCaseId: null,
    });
    expect((await run(w, { 'dry-run': false })).content).toContain(
      'Imported: **0** · Already imported: **2**',
    );
    expect((await run(w)).content).toContain('Would import: **0** · Already imported: **2**');
    expect(getCase(db, guildId, 3)).toBeUndefined();
    for (const method of ['post', 'patch', 'delete'] as const)
      expect(w.guild.client.rest[method]).not.toHaveBeenCalled();
  });

  it('uses an exclusive bounded cursor and refuses a non-snowflake cursor', async () => {
    const w = world(Array.from({ length: 100 }, (_, i) => legacy('Kick', 100 - i)));
    expect((await run(w)).content).toContain(`before:${messageId(1)}`);
    expect(w.get.mock.lastCall?.[0]).toBe(Routes.channelMessages(channelId));
    expect(w.get.mock.lastCall?.[1].query.toString()).toBe('limit=100');
    await run(w, { before: messageId(1) });
    expect(w.get.mock.lastCall?.[1].query.toString()).toBe(`limit=100&before=${messageId(1)}`);
    expect((await run(w, { before: '<@someone>' })).content).toContain('exact `before`');
    expect(w.get).toHaveBeenCalledTimes(2);
  });

  it('requires fresh staff and source access, then rechecks access after the fetch', async () => {
    const w = world([legacy()]);
    w.actor.permissions = new PermissionsBitField(P.ManageGuild);
    expect((await run(w)).content).toContain('Manage Messages');
    w.actor.permissions = new PermissionsBitField(P.ManageMessages);
    expect((await run(w)).content).toContain('Manage Server');
    w.actor.permissions = new PermissionsBitField(P.ManageGuild | P.ManageMessages);
    w.perms.bot = P.ViewChannel;
    expect((await run(w)).content).toContain('Read Message History');
    expect(w.get).not.toHaveBeenCalled();
    w.perms.bot = historyRead;
    w.get.mockImplementationOnce(async () => {
      w.perms.actor = P.ViewChannel;
      return [legacy()];
    });
    expect((await run(w, { 'dry-run': false })).content).toContain('Read Message History');
    expect(saved(1)).toBeUndefined();
    w.perms.actor = historyRead;
    w.get.mockRejectedValueOnce(new Error('private source failure'));
    expect((await run(w, { 'dry-run': false })).content).toContain('No cases were saved');
    expect(saved(1)).toBeUndefined();
  });

  it('pages by case time and ID across native cases and separately saved imports', async () => {
    const start = Date.parse(timestamp);
    const recent = native('warn', 'recent', start + 60_000);
    const batch = (last: number) =>
      Array.from({ length: 11 }, (_, i) => {
        const n = last - i;
        // Cases 13, 14 and 15 tie across the first page boundary.
        const at = start + (n >= 13 && n <= 15 ? 14 : n) * 1_000;
        return legacy('Warn', n, reason, new Date(at).toISOString());
      });
    const w = world(batch(22));
    await run(w, { 'dry-run': false });
    w.get.mockResolvedValueOnce(batch(11));
    await run(w, { 'dry-run': false, before: messageId(12) });
    const expected = [recent.id, ...Array.from({ length: 22 }, (_, i) => saved(22 - i)?.id)];
    const numbers = (view: { content: string }) =>
      Array.from(view.content.matchAll(/^#(\d+) ·/gm), (match) => Number(match[1]));

    const first = await slash(w.guild, 'mod', 'history', { 'user-id': targetId });
    expect(numbers(first)).toEqual(expected.slice(0, 10));
    const second = await turnHistoryPage(w, first, 'Older');
    expect(numbers(second)).toEqual(expected.slice(10, 20));
    const third = await turnHistoryPage(w, second, 'Older');
    expect(numbers(third)).toEqual(expected.slice(20));
    const back = await turnHistoryPage(w, third, 'Newer');
    expect(numbers(back)).toEqual(expected.slice(10, 20));
    expect(numbers(await turnHistoryPage(w, back, 'Newer'))).toEqual(expected.slice(0, 10));
  });

  it('filters inaccessible rows before paging, and rechecks on direct, menu and button views', async () => {
    const older = native('warn', 'old');
    const w = world(Array.from({ length: 11 }, (_, i) => legacy('Warn', 11 - i)));
    await run(w, { 'dry-run': false });
    const latest = saved(11)?.id;
    const history = () => slash(w.guild, 'mod', 'history', { 'user-id': targetId });
    const detail = () => slash(w.guild, 'mod', 'case', { id: latest });
    const visible = await history();
    expect(visible.content).toContain('Dyno import');
    expect(visible.content).not.toContain('Native old');
    expect((await detail()).content).toContain('‹@1234>');
    expect((await detail()).content).not.toContain('<@1234>');
    w.perms.actor = P.ViewChannel;
    expect((await detail()).content).toBe(noCase);
    expect(await history()).toMatchObject({
      content: expect.stringContaining('Native old'),
      components: [],
    });
    const next = await turnHistoryPage(w, visible, 'Older');
    expect(next).toMatchObject({
      content: expect.stringContaining(`#${older.id} ·`),
      components: [],
    });
    expect(next.content).not.toContain('Dyno import');
    w.perms.actor = historyRead;
    w.deleteChannel();
    expect((await detail()).content).toBe(noCase);
    const editReply = vi.fn();
    await historyMenu(
      {
        guild: w.guild,
        user: makeUser(actorId),
        targetUser: makeUser(targetId),
        deferReply: vi.fn(),
        editReply,
      } as never,
      db,
    );
    expect(editReply.mock.lastCall?.[0]).toMatchObject({
      content: expect.stringContaining('Native old'),
      components: [],
    });
    expect(editReply.mock.lastCall?.[0].content).not.toContain('Dyno import');
  });

  it('does not create active warnings, reversals, timers, or new appeal outcomes', async () => {
    const first = native('ban', 'native-ban');
    setAppealsChannel(db, guildId, channelId, 1);
    const w = world([legacy('Unban', 3), legacy('Warn', 2), legacy()]);
    await run(w, { 'dry-run': false });
    expect(countActiveWarnings(db, guildId, targetId)).toBe(0);
    const warning = saved(2);
    const ban = saved(1);
    if (!warning || !ban) throw new Error('Missing imported cases');
    expect(
      revokeWarning(db, {
        guildId,
        actorId,
        interactionId: 'revoke',
        relatedCaseId: warning.id,
        reason,
        createdAt: 1,
      }),
    ).toEqual({ kind: 'not-found' });
    const rejected = await slash(w.guild, 'mod', 'revoke-warning', { case: warning.id });
    expect(rejected.content).toContain('not a recorded warning');
    expect(getTempBan(db, guildId, targetId)).toBeUndefined();
    expect(
      appealableCase(db, { guildId, caseId: ban.id, interactionId: ban.interactionId }, targetId),
    ).toEqual({ why: appealReplies.notAppealable });
    expect(
      appealableCase(
        db,
        { guildId, caseId: first.id, interactionId: first.interactionId },
        targetId,
      ),
    ).toMatchObject({ entry: { id: first.id } });
  });
});
