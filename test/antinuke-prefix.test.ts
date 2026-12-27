import { container } from '@sapphire/framework';
import { Events, PermissionFlagsBits } from 'discord.js';
import { beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import {
  antinukePrefixHint,
  beginQuarantine,
  isQuarantined,
  setQuarantineRoleStatus,
} from '../src/features/antinuke/index.js';
import { makeNukeWorld, nukeIds } from './support/antinuke.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeUser } from './support/interaction.js';
import { makeMessage } from './support/message.js';

const { guildId, actorId } = nukeIds;
const client = createClient(testEnv);
await client.stores.load();

beforeEach(() => {
  container.db = testDatabase();
});

async function send(content: string) {
  const world = makeNukeWorld();
  const { high, staff } = world.roles;
  world.guild.roles.cache.delete(high.id);
  world.actor.roles.cache.clear();
  world.actor.permissions.remove(PermissionFlagsBits.Administrator);
  staff.permissions.add(PermissionFlagsBits.Administrator);
  const key = { guildId, userId: actorId };
  beginQuarantine(container.db, { ...key, roleIds: [staff.id], now: 1 });
  setQuarantineRoleStatus(container.db, { ...key, roleId: staff.id }, 'removed');
  const guild = Object.assign(world.guild, { client: { user: { id: nukeIds.botId } } });
  Object.assign(guild.members, { fetchMe: async () => world.bot });
  vi.spyOn(client.users, 'send').mockResolvedValue({} as never);
  const message = makeMessage(client, content, { author: makeUser(actorId), guild, guildId });
  client.emit(Events.MessageCreate, message as never);
  await vi.waitFor(() => expect(message.reply).toHaveBeenCalledOnce(), { timeout: 2000 });
  return { text: cardText(message.reply.mock.calls[0]?.[0] as never), world };
}

it('?antinuke restore lifts the quarantine that took the sender’s Administrator', async () => {
  const { text, world } = await send('?antinuke restore');
  expect(text).toContain('no longer quarantined');
  expect(isQuarantined(container.db, guildId, actorId)).toBe(false);
  expect(world.actor.roles.cache.has(world.roles.staff.id)).toBe(true);
});

it.each(['?antinuke', '?antinuke disable', '?antinuke restore <@200000000000000005>'])(
  '%s only answers what the prefix form does',
  async (content) => {
    expect((await send(content)).text).toContain(antinukePrefixHint('?'));
    expect(isQuarantined(container.db, guildId, actorId)).toBe(true);
  },
);
