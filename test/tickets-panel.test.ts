import { Collection, Events, RESTJSONErrorCodes } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import { isOwnDelete } from '../src/features/moderation/own-deletes.js';
import { clip } from '../src/features/moderation/staff-text.js';
import { ticketFormModal, ticketPanelCard } from '../src/features/tickets/cards.js';
import {
  encodeTicketId,
  startTickets,
  ticketLimits,
  ticketPanelKey,
  ticketPanels,
} from '../src/features/tickets/index.js';
import {
  createTicketPanel,
  getTicketPanel,
  type TicketCategory,
  type TicketPanel,
} from '../src/features/tickets/store.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import {
  allBits,
  configLog,
  discordError,
  ids,
  interact,
  resetTickets,
  say,
  seedPanel,
  type TextStub,
  type TicketWorld,
  ticketCommand,
  ticketWorld,
} from './support/tickets.js';

let client: ReturnType<typeof createClient>;
let db: Db;
let world: TicketWorld;
const elsewhere = '200000000000000002';

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  db = testDatabase();
  resetTickets(db);
  world = ticketWorld(client);
});

afterEach(() => {
  vi.useRealTimers();
  client.guilds.cache.delete(ids.guild);
  ticketPanels.reset();
});

/** Discord no longer has these messages: editing one fails with Unknown Message. */
function forget(channel: TextStub, ...messageIds: string[]) {
  const gone = new Set(messageIds);
  channel.messages.edit.mockImplementation(async (messageId: string) => {
    if (gone.has(messageId)) throw discordError(RESTJSONErrorCodes.UnknownMessage, 404);
    return { id: messageId };
  });
}

/** A panel with one ticket type, posted in the panel channel. */
async function postedPanel() {
  const target = seedPanel(db);
  expect(await ticketPanels.ensure(ticketPanelKey(ids.guild, target.panel.id))).toBe('reposted');
  const messageId = getTicketPanel(db, ids.guild, target.panel.id)?.messageId;
  if (!messageId) throw new Error('the panel was not posted');
  return { ...target, messageId };
}

const storedMessage = (panel: TicketPanel) => getTicketPanel(db, ids.guild, panel.id)?.messageId;

const openButton = ({ panel, category }: { panel: TicketPanel; category: TicketCategory }) =>
  encodeTicketId({ kind: 'open', guildId: ids.guild, panelId: panel.id, categoryId: category.id });

/** A message's delete event, as an uncached message arrives. */
const deletion = (id: string, channelId: string = ids.panelChannel) => ({
  id,
  guildId: ids.guild,
  channelId,
  partial: true,
});

const purge = (messageIds: string[], channelId: string = ids.panelChannel) =>
  client.emit(
    Events.MessageBulkDelete,
    new Collection(messageIds.map((id) => [id, deletion(id, channelId)])) as never,
    { id: channelId, guildId: ids.guild } as never,
  );

describe('a deleted panel', () => {
  it('is posted again when its message is deleted', async () => {
    const posted = await postedPanel();
    forget(world.panelChannel, posted.messageId);

    client.emit(Events.MessageDelete, deletion(posted.messageId) as never);

    await vi.waitFor(() =>
      expect(storedMessage(posted.panel)).toBe(world.panelChannel.history[1]?.id),
    );
    expect(world.panelChannel.send).toHaveBeenCalledTimes(2);
    const again = world.panelChannel.send.mock.calls[1]?.[0];
    expect(cardText(again)).toContain('## Support');
    expect(cardButtons(again)).toEqual([openButton(posted)]);
  });

  it('is posted again, each one, when a purge takes it', async () => {
    const first = await postedPanel();
    const second = await postedPanel();
    const chat = say(world, world.panelChannel, ids.opener, 'hello');
    forget(world.panelChannel, first.messageId, second.messageId);

    purge([first.messageId, chat.id, second.messageId]);

    await vi.waitFor(() => {
      expect(storedMessage(first.panel)).not.toBe(first.messageId);
      expect(storedMessage(second.panel)).not.toBe(second.messageId);
    });
    // Each posted once, then once again.
    expect(world.panelChannel.send).toHaveBeenCalledTimes(4);
    const reposts = world.panelChannel.send.mock.calls.slice(2);
    expect(reposts.map(([payload]) => cardButtons(payload))).toEqual([
      [openButton(first)],
      [openButton(second)],
    ]);
    expect(storedMessage(first.panel)).toBe(world.panelChannel.history.at(-2)?.id);
    expect(storedMessage(second.panel)).toBe(world.panelChannel.history.at(-1)?.id);
  });

  it('is left alone when other messages are deleted', async () => {
    const posted = await postedPanel();
    const chat = say(world, world.panelChannel, ids.opener, 'hello');
    const more = say(world, world.panelChannel, ids.outsider, 'hi');

    client.emit(Events.MessageDelete, deletion(chat.id) as never);
    purge([more.id]);
    // The panel's own delete, handled after those: the only one that touches it.
    forget(world.panelChannel, posted.messageId);
    client.emit(Events.MessageDelete, deletion(posted.messageId) as never);

    await vi.waitFor(() => expect(storedMessage(posted.panel)).not.toBe(posted.messageId));
    expect(world.panelChannel.messages.edit).toHaveBeenCalledOnce();
    expect(world.panelChannel.send).toHaveBeenCalledTimes(2);
  });
});

describe('at startup', () => {
  it('posts the panels that are missing and edits the rest, in the servers the bot is in', async () => {
    const unposted = seedPanel(db);
    const kept = await postedPanel();
    const lost = await postedPanel();
    // Deleted while the bot was offline.
    forget(world.panelChannel, lost.messageId);
    const away = createTicketPanel(
      db,
      elsewhere,
      ids.admin,
      { channelId: ids.otherChannel, title: 'Away', description: '', style: 'buttons' },
      1,
    );
    if (away === 'full') throw new Error('panel limit');
    client.guilds.cache.set(ids.guild, world.guild as never);
    world.panelChannel.send.mockClear();
    world.panelChannel.messages.edit.mockClear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const started = startTickets(db);
    // The panels are staggered, a second apart.
    await vi.advanceTimersByTimeAsync(3 * ticketLimits.readyStaggerMs);
    await started;

    expect(world.panelChannel.send).toHaveBeenCalledTimes(2);
    expect(storedMessage(unposted.panel)).toBe(world.panelChannel.history.at(-2)?.id);
    expect(storedMessage(lost.panel)).toBe(world.panelChannel.history.at(-1)?.id);
    expect(storedMessage(kept.panel)).toBe(kept.messageId);
    expect(world.panelChannel.messages.edit).toHaveBeenCalledWith(
      kept.messageId,
      expect.anything(),
    );
    // A server the bot is not in keeps its panel until the bot is back.
    expect(getTicketPanel(db, elsewhere, away.id)?.messageId).toBeNull();
  });
});

describe('moving a panel with /tickets panel edit', () => {
  const edit = (panelId: number, options: Record<string, unknown>) =>
    interact(
      client,
      ticketCommand(
        client,
        world,
        {
          commandName: 'tickets',
          subcommandGroup: 'panel',
          subcommand: 'edit',
          options: { panel: panelId, ...options },
        },
        { userId: ids.admin, permissions: allBits },
      ),
    );

  it('posts it in the new channel first, then deletes the old message', async () => {
    const log = configLog(client, db);
    const posted = await postedPanel();
    const desk = world.textChannel(ids.otherChannel, { name: 'help-desk' });
    let markedFirst: boolean | undefined;
    world.panelChannel.messages.delete.mockImplementationOnce(async (messageId: string) => {
      // Marked as the bot's own delete before it happens, so no message log reports it.
      markedFirst = isOwnDelete(ids.panelChannel, messageId);
    });

    const command = await edit(posted.panel.id, { channel: desk });

    expect(cardText(command.editReply.mock.calls[0]?.[0])).toBe(
      `Moved the panel **Support** to <#${ids.otherChannel}>. Tickets already open stay where they are.`,
    );
    expect(desk.send).toHaveBeenCalledOnce();
    expect(cardButtons(desk.send.mock.calls[0]?.[0])).toEqual([openButton(posted)]);
    await vi.waitFor(() =>
      expect(world.panelChannel.messages.delete).toHaveBeenCalledWith(posted.messageId),
    );
    const [posting] = desk.send.mock.invocationCallOrder;
    const [deleting] = world.panelChannel.messages.delete.mock.invocationCallOrder;
    expect(posting).toBeLessThan(deleting ?? 0);
    expect(markedFirst).toBe(true);
    const moved = desk.history[0]?.id ?? '';
    expect(getTicketPanel(db, ids.guild, posted.panel.id)).toMatchObject({
      channelId: ids.otherChannel,
      messageId: moved,
    });
    await vi.waitFor(() =>
      expect(log.text()).toContain(`Moved from <#${ids.panelChannel}> to <#${ids.otherChannel}>`),
    );

    // The old message's delete is the bot's own: nothing is posted again for it.
    client.emit(Events.MessageDelete, deletion(posted.messageId) as never);
    // Deleting the new one posts it again, in its new channel.
    forget(desk, moved);
    client.emit(Events.MessageDelete, deletion(moved, ids.otherChannel) as never);
    await vi.waitFor(() => expect(desk.send).toHaveBeenCalledTimes(2));
    expect(world.panelChannel.send).toHaveBeenCalledOnce();
  });

  it('leaves it as it was when it cannot be posted in the new channel', async () => {
    const log = configLog(client, db);
    const posted = await postedPanel();
    const desk = world.textChannel(ids.otherChannel, { name: 'help-desk' });
    desk.send.mockRejectedValueOnce(discordError(RESTJSONErrorCodes.MissingAccess));

    const command = await edit(posted.panel.id, { channel: desk, title: 'Help desk' });

    expect(cardText(command.editReply.mock.calls[0]?.[0])).toBe(
      `I couldn't post the panel in <#${ids.otherChannel}>, so it stays in <#${ids.panelChannel}> unchanged. Check my permissions there.`,
    );
    expect(getTicketPanel(db, ids.guild, posted.panel.id)).toMatchObject({
      channelId: ids.panelChannel,
      messageId: posted.messageId,
      title: 'Support',
    });
    expect(world.panelChannel.messages.delete).not.toHaveBeenCalled();
    expect(desk.history).toEqual([]);
    expect(log.send).not.toHaveBeenCalled();

    // It still works where it was: deleted there, it is posted there again.
    forget(world.panelChannel, posted.messageId);
    client.emit(Events.MessageDelete, deletion(posted.messageId) as never);
    await vi.waitFor(() => expect(world.panelChannel.send).toHaveBeenCalledTimes(2));
    expect(desk.send).toHaveBeenCalledOnce();
  });
});

describe('texts full of emoji', () => {
  // discord.js throws for a text over its limit in UTF-16 units, which stops the whole panel.
  const emoji = (count: number) => '😀'.repeat(count);

  it.each(['buttons', 'menu'] as const)('still draw a panel with %s', (style) => {
    const { panel, category } = seedPanel(db);
    const card = ticketPanelCard({ ...panel, style }, [
      { ...category, label: emoji(80), description: emoji(100) },
    ]);
    expect(JSON.stringify(card.toJSON())).toContain(`"${emoji(39)}…"`);
  });

  it('still open the form', () => {
    const { category } = seedPanel(db);
    const form = ticketFormModal('x', { ...category, label: emoji(80) }, [
      {
        guildId: ids.guild,
        categoryId: category.id,
        position: 0,
        label: emoji(45),
        placeholder: emoji(100),
        style: 'short',
        required: true,
      },
    ]);
    expect(form.toJSON().title).toBe(`${emoji(22)}…`);
  });

  it('are cut within the limit, between emoji, and only when they are too long', () => {
    for (const text of [emoji(10), `a${emoji(10)}`, 'abcdefghijkl']) {
      for (let max = 2; max <= 24; max++) {
        const cut = clip(text, max);
        expect(cut.length).toBeLessThanOrEqual(max);
        // Half an emoji can't be encoded: it would come back as a replacement character.
        expect(Buffer.from(cut).toString()).toBe(cut);
        if (text.length <= max) expect(cut).toBe(text);
      }
    }
  });
});
