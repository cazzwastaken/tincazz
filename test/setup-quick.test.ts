import { container } from '@sapphire/framework';
import {
  ChannelType,
  type ContainerBuilder,
  type OverwriteData,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import {
  addAiChatChannel,
  aiChatChannels,
  aiChatEnabled,
  aiChatServerInfo,
  setAiChatEnabled,
} from '../src/features/ai-chat/index.js';
import {
  joinLogs,
  logChannelId,
  messageLogsMode,
  setLogChannel,
} from '../src/features/settings/store.js';
import {
  applyQuickSetup,
  createdLogChannelName,
  decodeSetupId,
  type QuickDraft,
  type SetupState,
  setupCard,
} from '../src/features/setup/index.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';

const guildId = '2';
const actorId = '9';
const all = PermissionsBitField.All;

function channel(id: string, bits = all) {
  return {
    id,
    guildId,
    type: ChannelType.GuildText,
    flags: { any: () => false },
    isSendable: () => true,
    permissionsFor: () => new PermissionsBitField(bits),
    send: vi.fn(async (_options: unknown) => ({ id: '11', edit: vi.fn(async () => undefined) })),
    delete: vi.fn(async (_reason?: string) => undefined),
    messages: { delete: vi.fn(async () => undefined) },
  };
}

function world(channels: ReturnType<typeof channel>[] = [], bits = all, createdBits = all) {
  const actor = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
  const cache = new Map(channels.map((c) => [c.id, c]));
  const made = channel('70', createdBits);
  const role = (id: string, permissions: bigint, managed = false) => ({
    id,
    managed,
    position: 1,
    permissions: new PermissionsBitField(permissions),
  });
  const create = vi.fn(
    async (_options: { name: string; permissionOverwrites: OverwriteData[] }) => {
      cache.set(made.id, made);
      return made;
    },
  );
  const guild = {
    id: guildId,
    available: true,
    client: { application: { id: '1234' } },
    fetch: vi.fn(async () => undefined),
    channels: { cache, create },
    roles: {
      cache: new Map(
        [
          role(guildId, PermissionFlagsBits.ManageGuild),
          role('5', PermissionFlagsBits.ManageGuild),
          role('6', PermissionFlagsBits.SendMessages),
          role('7', PermissionFlagsBits.ManageGuild, true),
        ].map((r) => [r.id, r]),
      ),
    },
    members: {
      me: {
        id: 'me',
        roles: { highest: { position: 8 } },
        permissions: new PermissionsBitField(bits),
      },
      cache: new Map(),
      fetch: vi.fn(async () => ({ permissions: actor })),
    },
  };
  return { guild, made, create, actor };
}

type World = ReturnType<typeof world>;

const apply = (w: World, draft: QuickDraft) =>
  applyQuickSetup(
    {
      db: container.db,
      actorId,
      getGuild: () => w.guild as never,
      manageServerText: 'You need Manage Server.',
    },
    draft,
    () => undefined,
  );

const show = (w: World, quick?: SetupState['quick']) =>
  setupCard(
    container.db,
    w.guild as never,
    { actorId, originId: '42' },
    {
      page: 'quick',
      ...(quick ? { quick } : {}),
    },
  );

/** The Turn on button: what it would do, and whether it can be pressed. */
function goButton(card: ContainerBuilder) {
  for (const component of card.toJSON().components) {
    for (const control of 'components' in component ? component.components : []) {
      if (!('custom_id' in control)) continue;
      const action = decodeSetupId(control.custom_id)?.action;
      if (action?.kind === 'qkGo') return { draft: action.draft, disabled: control.disabled };
    }
  }
  return undefined;
}

const logs = () =>
  (['mod', 'config', 'economy'] as const).map((kind) => logChannelId(container.db, guildId, kind));

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
  container.aiChat = {} as never;
});

afterEach(() => {
  container.aiChat = undefined as never;
  closeDatabase(container.db);
});

describe('quick setup page', () => {
  it('starts with the recommended set on an untouched server, without AI server lookups', () => {
    const w = world();
    expect(goButton(show(w))).toEqual({
      draft: { features: ['ai', 'logs', 'joins', 'deleted'] },
      disabled: false,
    });
    expect(cardText({ components: [show(w)] })).toContain(`#${createdLogChannelName}`);
    expect(w.create).not.toHaveBeenCalled();
  });

  it('ticks nothing on a configured server and lists only what is off', () => {
    setAiChatEnabled(container.db, guildId, true, 1);
    const card = show(world());
    expect(goButton(card)).toEqual({ draft: { features: [] }, disabled: true });
    expect(JSON.stringify(card)).toContain('Staff logs');
    expect(JSON.stringify(card)).not.toContain('Answers when someone');
  });

  it('does not offer AI chat when the bot has no API key', () => {
    container.aiChat = undefined as never;
    const card = show(world(), { features: ['ai', 'lookups', 'joins'] });
    expect(goButton(card)?.draft.features).toEqual(['logs', 'joins']);
    expect(JSON.stringify(card)).not.toContain('AI chat');
  });

  it('adds what a pick needs', () => {
    expect(goButton(show(world(), { features: ['lookups'] }))?.draft.features).toEqual([
      'ai',
      'lookups',
    ]);
    setLogChannel(container.db, guildId, 'mod', '50', 1);
    expect(goButton(show(world(), { features: ['joins'] }))?.draft.features).toEqual(['joins']);
  });

  it('asks for a channel when it cannot create one', () => {
    const w = world(
      [channel('50')],
      all & ~PermissionFlagsBits.ManageChannels & ~PermissionFlagsBits.Administrator,
    );
    const card = show(w, { features: ['logs'] });
    expect(goButton(card)?.disabled).toBe(true);
    expect(cardText({ components: [card] })).toContain('I need **Manage Channels** to create one');
    expect(goButton(show(w, { features: ['logs'], logChannelId: '50' }))?.disabled).toBe(false);
  });

  it('says so when everything is on', async () => {
    const w = world();
    await apply(w, { features: ['ai', 'lookups', 'logs', 'joins', 'deleted'] });
    const card = show(w);
    expect(goButton(card)).toBeUndefined();
    expect(cardText({ components: [card] })).toContain('already on');
  });
});

describe('Turn on', () => {
  it('sets up everything in a private channel it creates', async () => {
    const w = world();
    const result = await apply(w, { features: ['ai', 'logs', 'joins', 'deleted'] });
    expect(result).toMatchObject({ ok: true });
    expect(logs()).toEqual(['70', '70', '70']);
    expect(joinLogs(container.db, guildId)).toBe(true);
    expect(messageLogsMode(container.db, guildId)).toBe('metadata');
    expect(aiChatEnabled(container.db, guildId)).toBe(true);
    expect(aiChatServerInfo(container.db, guildId)).toBe(false);
    const options = w.create.mock.calls[0]?.[0];
    expect(options?.name).toBe(createdLogChannelName);
    const overwrites = options?.permissionOverwrites ?? [];
    expect(overwrites[0]).toMatchObject({ id: guildId, deny: [PermissionFlagsBits.ViewChannel] });
    // The bot, who set it up and the staff role: not @everyone, plain roles or other bots' roles.
    expect(overwrites.slice(1).map(({ id }) => id)).toEqual(['me', actorId, '5']);
  });

  it('never moves a log that has a channel, and puts the rest beside it', async () => {
    const w = world([channel('50'), channel('60')]);
    setLogChannel(container.db, guildId, 'mod', '50', 1);
    expect(await apply(w, { features: ['logs'], logChannelId: '60' })).toMatchObject({ ok: true });
    expect(logs()).toEqual(['50', '60', '60']);
  });

  it('uses the log channel in use when none is chosen', async () => {
    const w = world([channel('50')]);
    setLogChannel(container.db, guildId, 'config', '50', 1);
    expect(await apply(w, { features: ['logs'] })).toMatchObject({ ok: true });
    expect(logs()).toEqual(['50', '50', '50']);
    expect(w.create).not.toHaveBeenCalled();
  });

  it('deletes the channel it created when the logs could not be set, and still turns on AI chat', async () => {
    const w = world([], all, PermissionFlagsBits.ViewChannel);
    const result = await apply(w, { features: ['ai', 'logs', 'joins', 'deleted'] });
    expect(result.ok).toBe(false);
    expect(w.made.delete).toHaveBeenCalledOnce();
    expect(logs()).toEqual([undefined, undefined, undefined]);
    // They would post nowhere without a mod log.
    expect(joinLogs(container.db, guildId)).toBe(false);
    expect(messageLogsMode(container.db, guildId)).toBe('off');
    expect(aiChatEnabled(container.db, guildId)).toBe(true);
    expect(result.text).toContain('🟢 AI chat');
    expect(result.text).toContain('⚠️ Join and leave log: needs the staff logs first');
  });

  it('limits AI chat to the chosen channel, or leaves it off when that channel is gone', async () => {
    const gone = await apply(world(), { features: ['ai', 'lookups'], aiChannelId: '50' });
    expect(gone).toMatchObject({ ok: false });
    expect(aiChatEnabled(container.db, guildId)).toBe(false);
    expect(aiChatServerInfo(container.db, guildId)).toBe(false);

    const w = world([channel('50')]);
    expect(await apply(w, { features: ['ai', 'lookups'], aiChannelId: '50' })).toMatchObject({
      ok: true,
    });
    expect(aiChatChannels(container.db, guildId)).toEqual(['50']);
    expect(aiChatEnabled(container.db, guildId)).toBe(true);
    expect(aiChatServerInfo(container.db, guildId)).toBe(true);
  });

  it('keeps an AI chat channel list made before', async () => {
    addAiChatChannel(container.db, guildId, '60', 1);
    await apply(world([channel('50')]), { features: ['ai'], aiChannelId: '50' });
    expect(aiChatChannels(container.db, guildId)).toEqual(['60']);
  });

  it('changes nothing without Manage Server, or when all of it is on already', async () => {
    const w = world();
    w.actor.remove(PermissionFlagsBits.ManageGuild);
    expect(await apply(w, { features: ['ai', 'logs'] })).toMatchObject({ unauthorized: true });
    expect(w.create).not.toHaveBeenCalled();
    expect(aiChatEnabled(container.db, guildId)).toBe(false);
    setAiChatEnabled(container.db, guildId, true, 1);
    expect(await apply(world(), { features: ['ai'] })).toMatchObject({ ok: false });
  });

  it('reports what it did when a later permission check fails, and can be pressed again', async () => {
    const w = world();
    const fetched = { permissions: w.actor };
    const down = async () => {
      throw new Error('Discord failed');
    };
    // One check at the start and two for the logs pass; the join log's fails.
    w.guild.members.fetch
      .mockResolvedValueOnce(fetched)
      .mockResolvedValueOnce(fetched)
      .mockResolvedValueOnce(fetched)
      .mockImplementationOnce(down);
    const draft: QuickDraft = { features: ['ai', 'logs', 'joins'] };
    const result = await apply(w, draft);
    expect(result).toMatchObject({ ok: false });
    expect(result).not.toHaveProperty('unauthorized');
    expect(result.text).toContain('🟢 Staff logs go to <#70>');
    expect(result.text).toContain('I stopped there');
    expect(result.text).not.toContain('No settings changed');
    expect(aiChatEnabled(container.db, guildId)).toBe(false);
    expect(goButton(show(w, draft))?.draft.features).toEqual(['ai', 'joins']);
    expect(await apply(w, draft)).toMatchObject({ ok: true });
    expect(w.create).toHaveBeenCalledOnce();
  });

  it('names the logs it set before one of them failed', async () => {
    const w = world([channel('50')]);
    setLogChannel(container.db, guildId, 'mod', '50', 1);
    const target = w.guild.channels.cache.get('50');
    target?.send
      .mockResolvedValueOnce({ id: '11', edit: vi.fn(async () => undefined) })
      .mockRejectedValueOnce(new Error('Discord failed'));
    const result = await apply(w, { features: ['logs'] });
    expect(result.ok).toBe(false);
    expect(result.text).toContain('🟢 The economy log goes to <#50>');
    expect(result.text).toContain("⚠️ The config log: I couldn't post in <#50>");
    expect(logs()).toEqual(['50', undefined, '50']);
  });
});
