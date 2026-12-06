import { container } from '@sapphire/framework';
import { Events } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import {
  clearGatePanelsUsing,
  gatePanel,
  gatePanelGuilds,
  joinGate,
  setGateAge,
  setGatePanelMessage,
  setJoinGate,
} from '../src/features/gate/index.js';
import { purgeGuild } from '../src/features/guilds/purge.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { testEnv } from './support/env.js';

const guildId = '2';
let client: ReturnType<typeof createClient>;
let configSend: ReturnType<typeof vi.fn>;
let panel: {
  id: string;
  isSendable: () => boolean;
  send: ReturnType<typeof vi.fn>;
  messages: { edit: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
  gatePanel.reset();
  configSend = vi.fn(async () => ({}));
  client.channels.cache.set('50', { id: '50', isSendable: () => true, send: configSend } as never);
  setLogChannel(container.db, guildId, 'config', '50', 1);
  panel = {
    id: '70',
    isSendable: () => true,
    send: vi.fn(async () => ({ id: 'panel-2' })),
    messages: {
      edit: vi.fn(async () => {
        throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      }),
      delete: vi.fn(async () => undefined),
    },
  };
  client.channels.cache.set('70', panel as never);
  setJoinGate(container.db, guildId, { channelId: '70', roleId: '10', messageId: 'panel-1' }, 1);
});

const notices = () => JSON.stringify(configSend.mock.calls);

describe('join gate store', () => {
  it('keeps the age check when the panel moves, and stores a re-post only in its channel', () => {
    setGateAge(container.db, guildId, 7, 'kick', 1);
    setJoinGate(container.db, guildId, { channelId: '71', roleId: '10', messageId: 'p' }, 2);
    expect(joinGate(container.db, guildId)).toMatchObject({ channelId: '71', minAgeDays: 7 });
    expect(setGatePanelMessage(container.db, guildId, '70', 'x', 3)).toBe(false);
    expect(setGatePanelMessage(container.db, guildId, '71', 'x', 3)).toBe(true);
    expect(gatePanelGuilds(container.db)).toEqual([guildId]);
  });

  it('keeps a kick age check but drops a block one when the panel goes', () => {
    setGateAge(container.db, guildId, 7, 'kick', 1);
    clearGatePanelsUsing(container.db, { channelId: '70' }, 2);
    expect(joinGate(container.db, guildId)).toEqual({ minAgeDays: 7, ageAction: 'kick' });
    setJoinGate(container.db, guildId, { channelId: '70', roleId: '10', messageId: 'p' }, 3);
    setGateAge(container.db, guildId, 7, 'block', 4);
    clearGatePanelsUsing(container.db, { guildId, roleId: '10' }, 5);
    expect(joinGate(container.db, guildId)).toEqual({ minAgeDays: 0, ageAction: 'kick' });
  });

  it("is deleted with a departed server's data", () => {
    purgeGuild(container.db, guildId);
    expect(joinGate(container.db, guildId).channelId).toBeUndefined();
  });
});

describe('join gate cleanup and panel', () => {
  it('turns the panel off when its channel is deleted, and tells the config log', async () => {
    client.emit(Events.ChannelDelete, { id: '70', guildId, guild: { id: guildId } } as never);
    await settle();
    expect(joinGate(container.db, guildId).channelId).toBeUndefined();
    expect(notices()).toContain('panel channel was deleted, so the Verify panel is off');
  });

  it('turns the panel off and removes it when its role is deleted', async () => {
    client.emit(Events.GuildRoleDelete, { id: '10', guild: { id: guildId } } as never);
    await settle();
    expect(joinGate(container.db, guildId).roleId).toBeUndefined();
    expect(panel.messages.delete).toHaveBeenCalledWith('panel-1');
    expect(notices()).toContain('verification role was deleted');
  });

  it('posts the panel again when someone deletes it, or purges it', async () => {
    client.emit(Events.MessageDelete, { id: 'panel-1', guildId } as never);
    await settle();
    expect(panel.send).toHaveBeenCalledOnce();
    expect(JSON.stringify(panel.send.mock.calls[0])).toContain('gate:verify');
    expect(joinGate(container.db, guildId).messageId).toBe('panel-2');
    // Some other message: nothing to do.
    client.emit(Events.MessageDelete, { id: 'other', guildId } as never);
    client.emit(
      Events.MessageBulkDelete,
      new Map([['panel-2', {}]]) as never,
      { id: '70', guildId } as never,
    );
    await settle();
    expect(panel.send).toHaveBeenCalledTimes(2);
  });
});
