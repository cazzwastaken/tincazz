import { container } from '@sapphire/framework';
import {
  ChannelType,
  Collection,
  type MessageCreateOptions,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { ModCommand } from '../src/commands/admin/mod.js';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import {
  appealLimits,
  appealReplies,
  attachAppealCard,
  claimAppeal,
  decideAppeal,
  encodeAppealId,
  getAppeal,
  retryAppealCard,
  setAppealsChannel,
} from '../src/features/appeals/index.js';
import { purgeGuild } from '../src/features/guilds/purge.js';
import { auditReason, getCase } from '../src/features/moderation/cases.js';
import { setEscalationRule } from '../src/features/moderation/escalation-rules.js';
import { setModerationDmDefaults } from '../src/features/settings/store.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';
import { apiError, makeModWorld, modIds } from './support/moderation.js';

const { guildId, actorId, targetId, botId } = modIds;
const appealsId = '100000000000000010';
const replacementId = '100000000000000011';
const day = 86_400_000;

let client: ReturnType<typeof createClient>;
let command: ModCommand;
let world: ReturnType<typeof makeModWorld>;
let nextInteraction = 0;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  command = client.stores.get('commands').get('mod') as ModCommand;
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  world = makeModWorld();
});

afterEach(() => {
  client.guilds.cache.delete(guildId);
  closeDatabase(container.db);
});

async function mod(action: string, options: Record<string, unknown>) {
  const interaction = {
    ...makeChatInput(client, {
      commandName: 'mod',
      subcommand: action,
      userId: actorId,
      guild: world.guild,
      guildId,
      options,
    }),
    id: String(100_000_000_000_000_000n + BigInt(++nextInteraction)),
    client: { user: makeUser(botId, true) },
  };
  await command.chatInputRun(interaction as never);
  return interaction.editReply.mock.calls[0]?.[0].content as string;
}

const user = makeUser(targetId);
const dms = () => world.target.send.mock.calls.map(([message]) => JSON.stringify(message));
function dmId(kind: 'open' | 'form', caseId: number) {
  const entry = getCase(container.db, guildId, caseId);
  if (!entry) throw new Error(`No case #${caseId}`);
  return encodeAppealId({ kind, guildId, caseId, interactionId: entry.interactionId });
}

const appealButton = (caseId: number) => dmId('open', caseId);

describe('ban DMs with appeals on', () => {
  beforeEach(() => {
    setModerationDmDefaults(container.db, guildId, { notify: false }, 1);
  });

  it('carry an Appeal button, and are sent even when the server default is off', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    expect(await mod('ban', { user, reason: 'Spam' })).toContain('DM sent.');
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).toContain(appealButton(1));
    expect(dms()[0]).toContain('Appeal');
  });

  it('carry the button on a timed ban too', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    await mod('ban', { user, reason: 'Spam', duration: '7d' });
    expect(dms()[0]).toContain(appealButton(1));
  });

  it('are not sent when staff pass notify:false', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    await mod('ban', { user, reason: 'Spam', notify: false });
    expect(dms()).toEqual([]);
  });

  it('follow the server default and have no button while appeals are off', async () => {
    await mod('ban', { user, reason: 'Spam' });
    expect(dms()).toEqual([]);
    setModerationDmDefaults(container.db, guildId, { notify: true }, 1);
    world = makeModWorld();
    await mod('ban', { user, reason: 'Spam' });
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).not.toContain('ap:o:');
  });

  it.each([true, false])(
    'uses appeals setting at ban write time (enabled: %s)',
    async (enabled) => {
      setAppealsChannel(container.db, guildId, enabled ? undefined : appealsId, 1);
      world.fetchBan.mockImplementationOnce(async () => {
        setAppealsChannel(container.db, guildId, enabled ? appealsId : undefined, 2);
        throw apiError(RESTJSONErrorCodes.UnknownBan, 404);
      });
      await mod('ban', { user, reason: 'Spam' });
      if (enabled) {
        expect(dms()).toHaveLength(1);
        expect(dms()[0]).toContain(appealButton(1));
      } else {
        expect(dms()).toEqual([]);
      }
    },
  );
  it('never add the button to other actions', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    setModerationDmDefaults(container.db, guildId, { notify: true }, 1);
    await mod('kick', { user, reason: 'Spam' });
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).not.toContain('ap:o:');
  });

  it('come with an escalation ban, for the ban case, unless the warning said notify:false', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    setEscalationRule(container.db, guildId, { warnings: 1, action: 'ban', durationMs: day }, 1);
    await mod('warn', { user, reason: 'Spam' });
    expect(getCase(container.db, guildId, 2)).toMatchObject({ action: 'ban' });
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).toContain(appealButton(2));
    expect(dms()[0]).toContain('cases #1 and #2');

    purgeGuild(container.db, guildId);
    world = makeModWorld();
    setModerationDmDefaults(container.db, guildId, { notify: false }, 1);
    setAppealsChannel(container.db, guildId, appealsId, 1);
    setEscalationRule(container.db, guildId, { warnings: 1, action: 'ban', durationMs: null }, 1);
    await mod('warn', { user, reason: 'Spam', notify: false });
    expect(getCase(container.db, guildId, 2)).toMatchObject({ action: 'ban' });
    expect(dms()).toEqual([]);
  });

  it.each([true, false])(
    'uses the warning reason override in the forced ban DM (include: %s)',
    async (includeReason) => {
      setModerationDmDefaults(
        container.db,
        guildId,
        { notify: false, includeReason: !includeReason },
        1,
      );
      setEscalationRule(container.db, guildId, { warnings: 1, action: 'ban', durationMs: null }, 1);
      world.fetchBan.mockImplementationOnce(async () => {
        setAppealsChannel(container.db, guildId, appealsId, 2);
        throw apiError(RESTJSONErrorCodes.UnknownBan, 404);
      });
      const reply = await mod('warn', {
        user,
        reason: 'Flooding',
        'include-reason': includeReason,
      });
      expect(dms()).toHaveLength(1);
      expect(dms()[0]).toContain(appealButton(2));
      expect(dms()[0]?.includes('**Reason:** Flooding')).toBe(includeReason);
      expect(reply).not.toContain('had no effect');
    },
  );
});

type StaffMessage = {
  id: string;
  author: { id: string };
  createdTimestamp: number;
  components: unknown[];
};

/** The server as the DM handlers see it, with freshly fetched channels, roles and permissions. */
function appealsWorld({ everyoneCanView = false } = {}) {
  const everyone = { id: guildId };
  let nextMessage = 10n ** 18n;
  const makeChannel = (id: string, publicChannel: boolean) => {
    const messages = new Collection<string, StaffMessage>();
    let botPermissions: bigint | null = PermissionsBitField.All;
    const send = vi.fn(async (message: MessageCreateOptions) => {
      const id = String(nextMessage++);
      const components = JSON.parse(JSON.stringify(message.components), (_key, value) =>
        value?.custom_id ? { ...value, customId: value.custom_id } : value,
      );
      messages.set(id, { id, author: { id: botId }, createdTimestamp: Date.now(), components });
      return { id };
    });
    const fetch = vi.fn(
      async ({ message, limit, before }: { message?: string; limit?: number; before?: string }) => {
        if (message) {
          const saved = messages.get(message);
          if (!saved) throw apiError(RESTJSONErrorCodes.UnknownMessage, 404);
          return saved;
        }
        const page = messages
          .filter((entry) => !before || BigInt(entry.id) < BigInt(before))
          .sort((a, b) => (a.id < b.id ? 1 : -1))
          .first(limit ?? 100);
        return new Collection(page.map((entry) => [entry.id, entry]));
      },
    );
    const channel = {
      id,
      guildId,
      type: ChannelType.GuildText,
      permissionsFor: (who: unknown) =>
        who === everyone
          ? new PermissionsBitField(publicChannel ? PermissionFlagsBits.ViewChannel : 0n)
          : botPermissions === null
            ? null
            : new PermissionsBitField(botPermissions),
      send,
      messages: { fetch },
    };
    return {
      channel,
      send,
      messages,
      fetch,
      setPermissions: (bits: bigint | null) => {
        botPermissions = bits;
      },
    };
  };
  const first = makeChannel(appealsId, everyoneCanView);
  const channels = new Map([[appealsId, first.channel]]);
  const channelFetch = vi.fn(async (id: string) => {
    const channel = channels.get(id);
    if (!channel) throw apiError(RESTJSONErrorCodes.UnknownChannel, 404);
    return channel;
  });
  Object.assign(world.guild.members, { fetchMe: vi.fn(async () => world.bot) });
  Object.assign(world.guild, {
    channels: { cache: new Map(channels), fetch: channelFetch },
    roles: { everyone, fetch: vi.fn(async () => new Collection([[guildId, everyone]])) },
  });
  // Banned unless a test says otherwise.
  const entry = getCase(container.db, guildId, 1);
  world.fetchBan.mockImplementation(async () => ({ reason: entry ? auditReason(entry) : null }));
  client.guilds.cache.set(guildId, world.guild as never);
  setAppealsChannel(container.db, guildId, appealsId, 1);
  return {
    ...first,
    channels,
    channelFetch,
    replacement() {
      const replacement = makeChannel(replacementId, false);
      channels.set(replacementId, replacement.channel);
      setAppealsChannel(container.db, guildId, replacementId, 2);
      return replacement;
    },
  };
}

const text = 'I am sorry, I will not spam again. Please let me back in.';

async function banned() {
  setAppealsChannel(container.db, guildId, appealsId, 1);
  await mod('ban', { user, reason: 'Spam <@1> **bold**' });
  return 1;
}

/** Presses a DM handler as `userId`, in a DM unless `inGuild`. */
async function press(
  name: 'appeal-open' | 'appeal-form',
  customId: string,
  userId: string = targetId,
  raw = text,
) {
  const handler = client.stores.get('interaction-handlers').get(name);
  const interaction = {
    customId,
    guildId: null,
    guild: null,
    user: makeUser(userId),
    reply: vi.fn(async (_options: unknown) => ({})),
    deferReply: vi.fn(async (_options: unknown) => ({})),
    editReply: vi.fn(async (_options: unknown) => ({})),
    showModal: vi.fn(async (_modal: unknown) => ({})),
    fields: { getTextInputValue: () => raw },
  };
  const parsed = await handler?.parse(interaction as never);
  if (!parsed?.isSome()) throw new Error(`${name} did not take ${customId}`);
  await handler?.run(interaction as never, parsed.unwrap());
  return interaction;
}

const json = (value: unknown) => JSON.stringify(value);

const submit = async (caseId: number, raw = text) =>
  json((await press('appeal-form', dmId('form', caseId), targetId, raw)).editReply.mock.calls[0]);

/** Simulate aging across a restart, without sleeping or changing Discord's own timestamps. */
function ageClaim(caseId: number) {
  container.db.$client
    .prepare(
      'UPDATE moderation_appeals SET publish_attempt_at = ? WHERE guild_id = ? AND case_id = ?',
    )
    .run(Date.now() - appealLimits.abandonedClaimMs - 1, guildId, caseId);
}

describe('the Appeal button', () => {
  it('opens the form for the banned user only', async () => {
    const caseId = await banned();
    appealsWorld();
    const id = appealButton(caseId);
    const opened = await press('appeal-open', id);
    expect(opened.showModal).toHaveBeenCalledOnce();
    expect(json(opened.showModal.mock.calls[0])).toContain(dmId('form', caseId));
    const stranger = await press('appeal-open', id, actorId);
    expect(stranger.showModal).not.toHaveBeenCalled();
    expect(json(stranger.reply.mock.calls[0])).toContain(appealReplies.notYours);
  });

  it('refuses when appeals are off, the bot left, or the appeal is still posting', async () => {
    const caseId = await banned();
    const id = appealButton(caseId);
    expect(json((await press('appeal-open', id)).reply.mock.calls[0])).toContain(
      appealReplies.serverGone,
    );
    appealsWorld();
    claimAppeal(container.db, {
      guildId,
      caseId,
      userId: targetId,
      channelId: appealsId,
      text,
      now: Date.now(),
    });
    expect(json((await press('appeal-open', id)).reply.mock.calls[0])).toContain(
      appealReplies.posting,
    );
    setAppealsChannel(container.db, guildId, undefined, 1);
    expect(json((await press('appeal-open', id)).reply.mock.calls[0])).toContain(appealReplies.off);
  });

  it('cannot use an old button or open form for a new ban that reused its numeric case ID', async () => {
    const firstCase = await banned();
    appealsWorld();
    const oldButton = appealButton(firstCase);
    const oldForm = dmId('form', firstCase);
    expect((await press('appeal-open', oldButton)).showModal).toHaveBeenCalledOnce();

    purgeGuild(container.db, guildId);
    world = makeModWorld();
    const replacementCase = await banned();
    const { send } = appealsWorld();
    expect(replacementCase).toBe(firstCase);
    expect(json((await press('appeal-open', oldButton)).reply.mock.calls[0])).toContain(
      appealReplies.notAppealable,
    );
    expect(json((await press('appeal-form', oldForm)).editReply.mock.calls[0])).toContain(
      appealReplies.notAppealable,
    );
    expect(send).not.toHaveBeenCalled();
    expect(await submit(replacementCase)).toContain(appealReplies.sent);
  });
});

describe('the appeal form', () => {
  it('posts the appeal for staff, safely, with Accept and Deny, once', async () => {
    const caseId = await banned();
    const { send, messages } = appealsWorld();
    const id = dmId('form', caseId);
    const sent = await press('appeal-form', id);
    expect(sent.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(json(sent.editReply.mock.calls[0])).toContain(appealReplies.sent);
    expect(send).toHaveBeenCalledOnce();
    const card = json(send.mock.calls[0]);
    expect(card).toContain('Ban appeal · case #1');
    expect(card).toContain('Please let me back in');
    // The ban reason is staff text: no mention or Markdown renders.
    expect(card).toContain('‹@1>');
    expect(card).toContain('\\\\*\\\\*bold\\\\*\\\\*');
    expect(card).toContain('"allowedMentions":{"parse":[]}');
    const publishToken = getAppeal(container.db, guildId, caseId)?.publishToken ?? undefined;
    expect(card).toContain(encodeAppealId({ kind: 'accept', guildId, caseId, publishToken }));
    expect(card).toContain(encodeAppealId({ kind: 'deny', guildId, caseId, publishToken }));
    expect(getAppeal(container.db, guildId, caseId)).toMatchObject({
      status: 'open',
      messageId: messages.first()?.id,
      channelId: appealsId,
    });
    const again = await press('appeal-form', id);
    expect(json(again.editReply.mock.calls[0])).toContain(appealReplies.already);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(['same card', 'different message', 'different publication'] as const)(
    'checks delivery when staff attach the %s before the send returns',
    async (kind) => {
      const caseId = await banned();
      const source = appealsWorld();
      const send = source.send.getMockImplementation();
      if (!send) throw new Error('Missing Discord send fixture');
      source.send.mockImplementationOnce(async (message) => {
        const sent = await send(message);
        const db = container.db;
        const pending = getAppeal(db, guildId, caseId);
        if (!pending) throw new Error('No pending publication');
        const attached =
          kind === 'different publication'
            ? retryAppealCard(db, pending, appealsId, Date.now())
            : pending;
        const messageId = kind === 'different message' ? 'other' : sent.id;
        if (!attached || !attachAppealCard(db, attached, messageId)) {
          throw new Error('Could not attach staff card');
        }
        decideAppeal(db, guildId, caseId, { status: 'denied', actorId, now: Date.now() });
        return sent;
      });
      expect(await submit(caseId)).toContain(
        kind === 'same card' ? appealReplies.sent : appealReplies.postUncertain,
      );
      expect(getAppeal(container.db, guildId, caseId)?.status).toBe('denied');
      expect(source.send).toHaveBeenCalledOnce();
    },
  );

  it('checks the ban over REST and refuses a lifted or unreadable one', async () => {
    const caseId = await banned();
    appealsWorld();
    const id = dmId('form', caseId);
    world.fetchBan.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.UnknownBan, 404));
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.notBanned,
    );
    world.fetchBan.mockRejectedValueOnce(new Error('timeout'));
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.banUnknown,
    );
    world.fetchBan.mockResolvedValueOnce({ reason: 'Replaced directly in Discord' });
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.banReplaced,
    );
    expect(getAppeal(container.db, guildId, caseId)).toBeUndefined();
  });

  it('never posts to a public channel, and releases the claim only after Discord confirms refusal', async () => {
    const caseId = await banned();
    const id = dmId('form', caseId);
    const open = appealsWorld({ everyoneCanView: true });
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.postFailed,
    );
    expect(open.send).not.toHaveBeenCalled();
    const { send } = appealsWorld();
    send.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingAccess, 403));
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.postFailed,
    );
    expect(getAppeal(container.db, guildId, caseId)).toBeUndefined();
    // The user can try again.
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.sent,
    );
  });

  it('refuses an appeal too short to read', async () => {
    const caseId = await banned();
    appealsWorld();
    expect(await submit(caseId, ` ${'​'.repeat(50)} pls `)).toContain(`${appealLimits.textMin}`);
    expect(getAppeal(container.db, guildId, caseId)).toBeUndefined();
  });

  it('finds an unconfirmed card in the original channel without posting to the new one', async () => {
    const caseId = await banned();
    const source = appealsWorld();
    const send = source.send.getMockImplementation();
    if (!send) throw new Error('Missing Discord send fixture');
    source.send.mockImplementationOnce(async (message) => {
      await send(message);
      throw new Error('response lost');
    });
    expect(await submit(caseId)).toContain(appealReplies.postUncertain);
    const original = source.messages.first();
    if (!original) throw new Error('Discord did not create the original card');
    expect(getAppeal(container.db, guildId, caseId)).toMatchObject({
      channelId: appealsId,
      messageId: null,
      text,
    });
    expect(await submit(caseId)).toContain(appealReplies.posting);
    ageClaim(caseId);
    const replacement = source.replacement();
    // Even with the correct component IDs, a message by a different author is not ours.
    const newer = String(BigInt(original.id) + 1n);
    source.messages.set(newer, { ...original, id: newer, author: { id: actorId } });
    expect(await submit(caseId, 'This edit should never overwrite my first appeal.')).toContain(
      appealReplies.sent,
    );
    expect(getAppeal(container.db, guildId, caseId)).toMatchObject({
      channelId: appealsId,
      messageId: original.id,
      text,
    });
    expect(source.send).toHaveBeenCalledOnce();
    expect(replacement.send).not.toHaveBeenCalled();
    expect(world.target.send).toHaveBeenCalledOnce();
  });

  it('posts only the original text once history confirms the unconfirmed card is absent', async () => {
    const caseId = await banned();
    const source = appealsWorld();
    source.send.mockRejectedValueOnce(new Error('connection reset'));
    expect(await submit(caseId)).toContain(appealReplies.postUncertain);
    const first = getAppeal(container.db, guildId, caseId);
    ageClaim(caseId);

    const newChannel = source.replacement();
    const changedText = 'This should not replace the text we originally saved.';
    expect(await submit(caseId, changedText)).toContain(appealReplies.sent);
    expect(json(newChannel.send.mock.calls[0])).toContain(text);
    expect(json(newChannel.send.mock.calls[0])).not.toContain(changedText);
    expect(getAppeal(container.db, guildId, caseId)).toMatchObject({
      channelId: replacementId,
      text,
      createdAt: first?.createdAt,
    });
    expect(await submit(caseId)).toContain(appealReplies.already);
    expect(newChannel.send).toHaveBeenCalledOnce();
  });

  it.each(['message', 'channel'])(
    'retains the appeal when replacing a confirmed missing %s',
    async (what) => {
      const caseId = await banned();
      const source = appealsWorld();
      expect(await submit(caseId)).toContain(appealReplies.sent);
      const first = getAppeal(container.db, guildId, caseId);
      if (what === 'message') source.messages.clear();
      else source.channels.delete(appealsId);

      const newChannel = source.replacement();
      newChannel.send.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingAccess, 403));
      expect(await submit(caseId)).toContain(appealReplies.repostFailed);
      expect(getAppeal(container.db, guildId, caseId)).toMatchObject({ text, messageId: null });

      expect(await submit(caseId)).toContain(appealReplies.sent);
      expect(getAppeal(container.db, guildId, caseId)).toMatchObject({
        channelId: replacementId,
        messageId: newChannel.messages.first()?.id,
        text,
        createdAt: first?.createdAt,
      });
      expect(world.target.send).toHaveBeenCalledOnce();
    },
  );

  it.each([null, PermissionFlagsBits.ViewChannel])(
    'won’t assume an empty history when history permissions are absent or unknown (%s)',
    async (permissions) => {
      const caseId = await banned();
      const source = appealsWorld();
      source.send.mockRejectedValueOnce(new Error('timeout'));
      expect(await submit(caseId)).toContain(appealReplies.postUncertain);
      ageClaim(caseId);
      source.setPermissions(permissions);
      const newChannel = source.replacement();
      expect(await submit(caseId)).toContain(appealReplies.recoveryUnavailable);
      expect(source.fetch).not.toHaveBeenCalled();
      expect(newChannel.send).not.toHaveBeenCalled();
      expect(getAppeal(container.db, guildId, caseId)).toMatchObject({
        channelId: appealsId,
        messageId: null,
        text,
      });
    },
  );

  it('rejects an empty history result if the bot lost history access during the read', async () => {
    const caseId = await banned();
    const source = appealsWorld();
    source.send.mockRejectedValueOnce(new Error('timeout'));
    expect(await submit(caseId)).toContain(appealReplies.postUncertain);
    ageClaim(caseId);
    const newChannel = source.replacement();
    source.fetch.mockImplementationOnce(async () => {
      source.setPermissions(PermissionFlagsBits.ViewChannel);
      return new Collection<string, StaffMessage>();
    });
    expect(await submit(caseId)).toContain(appealReplies.recoveryUnavailable);
    expect(newChannel.send).not.toHaveBeenCalled();
  });

  it('does not republish when the bounded history search cannot reach the saved attempt', async () => {
    const caseId = await banned();
    const source = appealsWorld();
    source.send.mockRejectedValueOnce(new Error('timeout'));
    expect(await submit(caseId)).toContain(appealReplies.postUncertain);
    ageClaim(caseId);
    const newChannel = source.replacement();
    const total = appealLimits.historyPages * appealLimits.historyPageSize + 1;
    for (let i = 0; i < total; i++) {
      const id = String(10n ** 18n + BigInt(i));
      source.messages.set(id, {
        id,
        createdTimestamp: Date.now(),
        author: { id: actorId },
        components: [],
      });
    }
    expect(await submit(caseId)).toContain(appealReplies.recoveryIncomplete);
    expect(source.fetch).toHaveBeenCalledTimes(appealLimits.historyPages);
    expect(newChannel.send).not.toHaveBeenCalled();
  });

  it('honors changes to the destination while the submit checks are in flight', async () => {
    const caseId = await banned();
    const source = appealsWorld();
    const read = world.fetchBan.getMockImplementation();
    if (!read) throw new Error('Missing ban fixture');
    world.fetchBan.mockImplementationOnce(async (options) => {
      setAppealsChannel(container.db, guildId, undefined, 2);
      return read(options);
    });
    expect(await submit(caseId)).toContain(appealReplies.off);
    expect(source.send).not.toHaveBeenCalled();
    expect(getAppeal(container.db, guildId, caseId)).toBeUndefined();
  });
});
