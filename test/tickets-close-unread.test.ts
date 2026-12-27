import { Collection, PermissionsBitField, RESTJSONErrorCodes } from 'discord.js';
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import {
  closeTicket,
  getTicket,
  openTicket,
  ticketAutoCloseJob,
  ticketPanels,
} from '../src/features/tickets/index.js';
import { setTicketTranscripts, ticketInChannel } from '../src/features/tickets/store.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import {
  discordError,
  ids,
  memberBits,
  resetTickets,
  say,
  seedPanel,
  snowflake,
  type TicketWorld,
  ticketWorld,
} from './support/tickets.js';

const openedAt = Date.UTC(2026, 0, 2);
const closedAt = Date.UTC(2026, 0, 3);
let client: ReturnType<typeof createClient>;
let db: Db;
let world: TicketWorld;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  db = testDatabase();
  resetTickets(db);
  world = ticketWorld(client);
});

afterEach(() => ticketPanels.reset());

it('keeps the channel when what was written since the transcript cannot be read', async () => {
  setTicketTranscripts(db, ids.guild, ids.transcripts, 1);
  const { panel, category } = seedPanel(db, { category: { mode: 'channel' } });
  const opened = await openTicket(
    db,
    {
      guild: world.asGuild,
      user: { id: ids.opener, username: 'Opener Person' },
      panelId: panel.id,
      categoryId: category.id,
      creationId: snowflake(),
      answers: [],
      permissions: new PermissionsBitField(memberBits),
    },
    openedAt,
  );
  if (!opened.ok) throw new Error(opened.reason);
  const ticket = ticketInChannel(db, opened.channelId);
  const channel = world.created.find(({ id }) => id === opened.channelId);
  if (!ticket || !channel) throw new Error('no ticket channel');

  // The transcript goes out, then the delete drops: the ticket stays closing.
  say(world, channel, ids.opener, 'Before');
  channel.delete.mockRejectedValueOnce(new Error('socket hang up'));
  await closeTicket(db, world.asGuild, ticket, { closedBy: ids.staff, reason: null }, closedAt);
  expect(world.transcripts.send).toHaveBeenCalledOnce();
  say(world, channel, ids.staff, 'After');

  channel.messages.fetch.mockRejectedValueOnce(discordError(RESTJSONErrorCodes.MissingAccess));
  await ticketAutoCloseJob.run(
    { guilds: { cache: new Collection([[ids.guild, world.guild]]) } } as never,
    closedAt + 3_600_000,
  );

  expect(getTicket(db, ids.guild, ticket.id)?.status).toBe('closed');
  expect(channel.delete).toHaveBeenCalledOnce();
  expect(cardText(channel.send.mock.calls.at(-1)?.[0])).toContain('this channel stays');
});
