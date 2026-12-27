import { MessageFlags, PermissionsBitField } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import { beginQuarantine, quarantineRefusal } from '../src/features/antinuke/store.js';
import { staffOnly } from '../src/features/tickets/actions.js';
import {
  closeTicket,
  encodeTicketId,
  getTicket,
  notInTicket,
  openTicket,
  ticketPanelList,
  ticketPanels,
  ticketsNeedManageServer,
} from '../src/features/tickets/index.js';
import { notThisTicket } from '../src/features/tickets/interactions.js';
import {
  getTicketCategory,
  getTicketPanel,
  ticketInChannel,
  ticketQuestionList,
} from '../src/features/tickets/store.js';
import { confirmCancelled, confirmExpired, confirmNotYours } from '../src/features/ui/confirm.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import {
  allBits,
  ids,
  interact,
  memberBits,
  type Presser,
  privateText,
  resetTickets,
  seedPanel,
  snowflake,
  type TicketWorld,
  ticketButton,
  ticketCommand,
  ticketModal,
  ticketWorld,
} from './support/tickets.js';

let client: ReturnType<typeof createClient>;
let db: Db;
let world: TicketWorld;
const closeRefusal = 'Only the staff of this ticket or the member who opened it can close it.';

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

/** A thread ticket opened by the opener, staffed by the staff role. */
async function threadTicket() {
  const target = seedPanel(db);
  const result = await openTicket(
    db,
    {
      guild: world.asGuild,
      user: { id: ids.opener, username: 'Opener Person' },
      panelId: target.panel.id,
      categoryId: target.category.id,
      creationId: snowflake(),
      answers: [],
      permissions: new PermissionsBitField(memberBits),
    },
    Date.UTC(2026, 0, 2),
  );
  if (!result.ok) throw new Error(result.reason);
  const ticket = ticketInChannel(db, result.channelId);
  const thread = world.opened.find(({ id }) => id === result.channelId);
  if (!ticket || !thread) throw new Error('no ticket opened');
  return { ticket, thread };
}

/** `/ticket <subcommand>` used by `who` in `channelId`. */
const slash = (
  subcommand: string,
  who: Presser,
  channelId: string,
  options: Record<string, unknown> = {},
) =>
  interact(
    client,
    ticketCommand(
      client,
      world,
      { commandName: 'ticket', subcommand, options },
      { ...who, channelId },
    ),
  );

/** `/tickets <group> <subcommand>`. */
const tickets = (
  subcommandGroup: string,
  subcommand: string,
  who: Presser,
  options: Record<string, unknown> = {},
) =>
  interact(
    client,
    ticketCommand(
      client,
      world,
      { commandName: 'tickets', subcommandGroup, subcommand, options },
      who,
    ),
  );

/** What a deferred interaction finally said. */
const finalText = (interaction: { editReply: { mock: { calls: unknown[][] } } }) =>
  cardText(interaction.editReply.mock.calls[0]?.[0]);

const staff: Presser = { userId: ids.staff, roles: [ids.staffRole] };
/** Manage Server, without a staff role. */
const admin: Presser = { userId: ids.admin, permissions: allBits };
const opener: Presser = { userId: ids.opener };
const outsider: Presser = { userId: ids.outsider };

describe('/ticket for members without a staff role', () => {
  it.each([
    ['claim', {}],
    ['add', { user: { id: ids.admin } }],
    ['remove', { user: { id: ids.staff } }],
    ['rename', { name: 'not yours' }],
  ])('refuses %s privately, changing nothing', async (subcommand, options) => {
    const { ticket, thread } = await threadTicket();
    const addedAtOpen = thread.members.add.mock.calls.length;

    for (const who of [opener, outsider]) {
      const command = await slash(subcommand, who, thread.id, options);
      expect(privateText(command)).toBe(staffOnly);
      expect(command.deferReply).not.toHaveBeenCalled();
    }

    expect(getTicket(db, ids.guild, ticket.id)).toEqual(ticket);
    expect(thread.members.add).toHaveBeenCalledTimes(addedAtOpen);
    expect(thread.members.remove).not.toHaveBeenCalled();
    expect(thread.setName).not.toHaveBeenCalled();
    expect(thread.edits).toEqual([]);
  });

  it('lets the opener close their ticket, but no other member', async () => {
    const { ticket, thread } = await threadTicket();

    const refused = await slash('close', outsider, thread.id, { reason: 'bye' });
    expect(privateText(refused)).toBe(closeRefusal);
    expect(getTicket(db, ids.guild, ticket.id)?.status).toBe('open');
    expect(thread.locked).toBe(false);

    const closed = await slash('close', opener, thread.id, { reason: 'Sorted' });
    expect(closed.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(finalText(closed)).toBe('Closed ticket #1.');
    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: ids.opener,
      closeReason: 'Sorted',
    });
    expect(thread.locked).toBe(true);
  });

  it('refuses the Claim and Close buttons privately too', async () => {
    const { ticket, thread } = await threadTicket();
    const ref = { guildId: ids.guild, ticketId: ticket.id };
    const press = (kind: 'claim' | 'close', who: Presser) =>
      interact(
        client,
        ticketButton(client, world, encodeTicketId({ kind, ...ref }), {
          ...who,
          channelId: thread.id,
        }),
      );

    expect(privateText(await press('claim', opener))).toBe(staffOnly);
    const close = await press('close', outsider);
    expect(privateText(close)).toBe(closeRefusal);
    expect(close.showModal).not.toHaveBeenCalled();
    expect(getTicket(db, ids.guild, ticket.id)).toEqual(ticket);
  });

  it('goes by the roles Discord sends with the interaction, not the cached member', async () => {
    const { ticket, thread } = await threadTicket();
    // The cache still says the outsider has the staff role; Discord says they no longer do.
    world.members.get(ids.outsider)?.roles.cache.set(ids.staffRole, { id: ids.staffRole });
    expect(privateText(await slash('claim', outsider, thread.id))).toBe(staffOnly);

    // And a role given a moment ago counts before the cache hears of it.
    const newcomer = '500000000000000006';
    world.join(newcomer, { username: 'newcomer', permissions: memberBits });
    const claim = await slash('claim', { userId: newcomer, roles: [ids.staffRole] }, thread.id);
    expect(finalText(claim)).toBe(`🙋 <@${newcomer}> claimed this ticket and will handle it.`);
    expect(getTicket(db, ids.guild, ticket.id)?.claimedBy).toBe(newcomer);
  });
});

describe('ticket controls used outside their ticket', () => {
  it.each(['claim', 'unclaim', 'close'] as const)('refuses the %s button', async (kind) => {
    const { ticket } = await threadTicket();
    // Such as the leftover thread of an open that failed, whose number another ticket got.
    const press = await interact(
      client,
      ticketButton(
        client,
        world,
        encodeTicketId({ kind, guildId: ids.guild, ticketId: ticket.id }),
        { ...staff, channelId: ids.otherChannel },
      ),
    );
    expect(privateText(press)).toBe(notThisTicket);
    expect(press.showModal).not.toHaveBeenCalled();
    expect(getTicket(db, ids.guild, ticket.id)).toEqual(ticket);
  });

  it('refuses the close form', async () => {
    const { ticket, thread } = await threadTicket();
    const form = await interact(
      client,
      ticketModal(
        client,
        world,
        encodeTicketId({ kind: 'reason', guildId: ids.guild, ticketId: ticket.id }),
        {},
        { ...staff, channelId: ids.otherChannel },
      ),
    );
    expect(privateText(form)).toBe(notThisTicket);
    expect(getTicket(db, ids.guild, ticket.id)?.status).toBe('open');
    expect(thread.locked).toBe(false);
  });
});

describe('/ticket for staff', () => {
  it('refuses to take the bot itself out', async () => {
    const { thread } = await threadTicket();
    const remove = await slash('remove', staff, thread.id, { user: { id: ids.bot } });
    expect(privateText(remove)).toContain('I have to stay in the ticket');
    expect(thread.members.remove).not.toHaveBeenCalled();
  });

  it('lets a staff role holder claim, add and remove, said in the ticket for everyone', async () => {
    const { ticket, thread } = await threadTicket();
    const ref = { guildId: ids.guild, ticketId: ticket.id };

    const claim = await slash('claim', staff, thread.id);
    expect(claim.deferReply).toHaveBeenCalledWith();
    expect(finalText(claim)).toBe(`🙋 <@${ids.staff}> claimed this ticket and will handle it.`);
    expect(getTicket(db, ids.guild, ticket.id)?.claimedBy).toBe(ids.staff);
    // Its first message shows the claim, with Unclaim in place of Claim.
    const header = thread.edits.at(-1)?.payload;
    expect(thread.edits.at(-1)?.messageId).toBe(ticket.headerMessageId);
    expect(cardText(header)).toContain(`🙋 Claimed by <@${ids.staff}>`);
    expect(cardButtons(header)).toEqual([
      encodeTicketId({ kind: 'unclaim', ...ref }),
      encodeTicketId({ kind: 'close', ...ref }),
    ]);

    const add = await slash('add', staff, thread.id, { user: { id: ids.outsider } });
    expect(thread.members.add).toHaveBeenLastCalledWith(ids.outsider);
    expect(finalText(add)).toBe(`<@${ids.staff}> added <@${ids.outsider}> to this ticket.`);
    expect(add.editReply.mock.calls[0]?.[0]).toMatchObject({
      allowedMentions: { users: [ids.outsider] },
    });

    const remove = await slash('remove', staff, thread.id, { user: { id: ids.outsider } });
    expect(thread.members.remove).toHaveBeenCalledWith(ids.outsider);
    expect(finalText(remove)).toBe(`<@${ids.staff}> removed <@${ids.outsider}> from this ticket.`);

    // The opener stays: their ticket is closed instead.
    const removeOpener = await slash('remove', staff, thread.id, { user: { id: ids.opener } });
    expect(privateText(removeOpener)).toBe('They opened this ticket: close it instead.');
    expect(thread.members.remove).toHaveBeenCalledOnce();
  });

  it('treats Manage Server as staff of every ticket', async () => {
    const { ticket, thread } = await threadTicket();

    const rename = await slash('rename', admin, thread.id, { name: 'Billing question' });
    expect(thread.setName).toHaveBeenCalledWith(
      'Billing question',
      `Ticket #1: renamed by ${ids.admin}`,
    );
    expect(finalText(rename)).toBe(`<@${ids.admin}> renamed this ticket to **Billing question**.`);

    await slash('claim', admin, thread.id);
    expect(getTicket(db, ids.guild, ticket.id)?.claimedBy).toBe(ids.admin);

    const close = await slash('close', admin, thread.id);
    expect(finalText(close)).toBe('Closed ticket #1.');
    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: ids.admin,
      closeReason: null,
    });
  });

  it('lets only the claimer or a Manage Server member unclaim', async () => {
    const { ticket, thread } = await threadTicket();
    await slash('claim', staff, thread.id);
    const colleague = '500000000000000006';
    world.join(colleague, {
      roles: [ids.staffRole],
      username: 'colleague',
      permissions: memberBits,
    });
    const refusal = `Only <@${ids.staff}> or a Manage Server member can unclaim it.`;

    for (const who of [opener, outsider, { userId: colleague, roles: [ids.staffRole] }]) {
      expect(privateText(await slash('unclaim', who, thread.id))).toBe(refusal);
    }
    expect(getTicket(db, ids.guild, ticket.id)?.claimedBy).toBe(ids.staff);

    const taken = await slash('unclaim', admin, thread.id);
    expect(finalText(taken)).toBe(
      `<@${ids.admin}> took this ticket off <@${ids.staff}>: any staff member can claim it.`,
    );
    expect(getTicket(db, ids.guild, ticket.id)?.claimedBy).toBeNull();
  });
});

describe('/ticket for a member anti-nuke quarantined', () => {
  const quarantine = (userId: string) => {
    beginQuarantine(db, { guildId: ids.guild, userId, roleIds: [], now: 1 });
    const refusal = quarantineRefusal(db, ids.guild, userId);
    if (!refusal) throw new Error('not quarantined');
    return refusal;
  };

  it.each([
    ['claim', {}],
    ['add', { user: { id: ids.outsider } }],
    ['remove', { user: { id: ids.outsider } }],
    ['rename', { name: 'mine now' }],
    ['close', { reason: 'bye' }],
  ])(
    'refuses %s to quarantined staff, with the refusal every staff command gives',
    async (subcommand, options) => {
      const { ticket, thread } = await threadTicket();
      const addedAtOpen = thread.members.add.mock.calls.length;

      // A staff role holder, and a Manage Server member who kept the permission.
      for (const who of [staff, admin]) {
        const refusal = quarantine(who.userId);
        const command = await slash(subcommand, who, thread.id, options);
        expect(privateText(command)).toBe(refusal);
        expect(refusal).toContain('Anti-nuke quarantined you');
        expect(command.deferReply).not.toHaveBeenCalled();
      }

      expect(getTicket(db, ids.guild, ticket.id)).toEqual(ticket);
      expect(thread.members.add).toHaveBeenCalledTimes(addedAtOpen);
      expect(thread.members.remove).not.toHaveBeenCalled();
      expect(thread.setName).not.toHaveBeenCalled();
      expect(thread.locked).toBe(false);
    },
  );

  it('refuses the Claim, Unclaim and Close buttons and the close form too', async () => {
    const { ticket, thread } = await threadTicket();
    await slash('claim', staff, thread.id);
    const claimed = getTicket(db, ids.guild, ticket.id);
    const refusal = quarantine(ids.staff);
    const ref = { guildId: ids.guild, ticketId: ticket.id };
    const where = { ...staff, channelId: thread.id };

    for (const kind of ['claim', 'unclaim', 'close'] as const) {
      const press = await interact(
        client,
        ticketButton(client, world, encodeTicketId({ kind, ...ref }), where),
      );
      expect(privateText(press)).toBe(refusal);
      expect(press.showModal).not.toHaveBeenCalled();
    }
    // A close form opened before the quarantine does not get around it.
    const form = await interact(
      client,
      ticketModal(
        client,
        world,
        encodeTicketId({ kind: 'reason', ...ref }),
        { reason: 'x' },
        where,
      ),
    );
    expect(privateText(form)).toBe(refusal);
    // Nor does the slash form of unclaiming their own claim.
    expect(privateText(await slash('unclaim', staff, thread.id))).toBe(refusal);

    expect(getTicket(db, ids.guild, ticket.id)).toEqual(claimed);
    expect(thread.locked).toBe(false);
  });

  it('still lets them close a ticket they opened themselves, but not act as its staff', async () => {
    const { ticket, thread } = await threadTicket();
    // The opener also holds the staff role, and is quarantined.
    const openerStaff: Presser = { userId: ids.opener, roles: [ids.staffRole] };
    const refusal = quarantine(ids.opener);

    expect(privateText(await slash('claim', openerStaff, thread.id))).toBe(refusal);
    const press = await interact(
      client,
      ticketButton(
        client,
        world,
        encodeTicketId({ kind: 'close', guildId: ids.guild, ticketId: ticket.id }),
        { ...openerStaff, channelId: thread.id },
      ),
    );
    expect(press.showModal).toHaveBeenCalledOnce();

    const closed = await slash('close', openerStaff, thread.id, { reason: 'Sorted' });
    expect(finalText(closed)).toBe('Closed ticket #1.');
    expect(getTicket(db, ids.guild, ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: ids.opener,
    });
  });

  it('leaves a member who is not staff with the staff-only refusal', async () => {
    const { thread } = await threadTicket();
    quarantine(ids.outsider);
    expect(privateText(await slash('claim', outsider, thread.id))).toBe(staffOnly);
    expect(privateText(await slash('close', outsider, thread.id))).toBe(closeRefusal);
  });
});

describe('/ticket outside an open ticket', () => {
  it('is refused privately in a channel that is no ticket, or a closed one', async () => {
    const { ticket, thread } = await threadTicket();

    for (const subcommand of ['claim', 'close']) {
      expect(privateText(await slash(subcommand, admin, ids.panelChannel))).toBe(notInTicket);
    }

    await closeTicket(db, world.asGuild, ticket, { closedBy: ids.staff, reason: null }, Date.now());
    const late = await slash('rename', staff, thread.id, { name: 'again' });
    expect(privateText(late)).toBe(notInTicket);
    expect(thread.setName).not.toHaveBeenCalled();
  });
});

describe('/tickets', () => {
  /** `/tickets panel create` in the panel channel. */
  const createPanel = (who: Presser) =>
    tickets('panel', 'create', who, { channel: world.panelChannel, title: 'Help' });

  it('is refused without Manage Server, whatever ticket role the member has', async () => {
    const command = await createPanel(staff);

    expect(privateText(command)).toBe(ticketsNeedManageServer);
    expect(command.deferReply).not.toHaveBeenCalled();
    expect(ticketPanelList(db, ids.guild)).toEqual([]);
  });

  it('checks Manage Server again on the member as Discord has them now', async () => {
    // The interaction says Manage Server; the member fetched now no longer has it.
    const command = await createPanel({ userId: ids.outsider, permissions: allBits });

    expect(world.guild.members.fetch).toHaveBeenCalledWith({ user: ids.outsider, force: true });
    expect(finalText(command)).toBe(ticketsNeedManageServer);
    expect(ticketPanelList(db, ids.guild)).toEqual([]);
    expect(world.panelChannel.send).not.toHaveBeenCalled();
  });

  it('refuses changes to a member anti-nuke quarantined, but still shows the panels', async () => {
    beginQuarantine(db, { guildId: ids.guild, userId: ids.admin, roleIds: [], now: 1 });
    const refusal = quarantineRefusal(db, ids.guild, ids.admin);
    expect(refusal).toBeDefined();

    const create = await createPanel(admin);
    expect(privateText(create)).toBe(refusal);
    expect(create.deferReply).not.toHaveBeenCalled();
    expect(ticketPanelList(db, ids.guild)).toEqual([]);

    const list = await tickets('panel', 'list', admin);
    expect(finalText(list)).toContain('No ticket panels yet');
  });

  it('lets a Manage Server member who is not quarantined make a panel', async () => {
    const command = await createPanel(admin);

    expect(finalText(command)).toContain(`Posted the panel **Help** in <#${ids.panelChannel}>.`);
    expect(ticketPanelList(db, ids.guild)).toMatchObject([
      { channelId: ids.panelChannel, title: 'Help' },
    ]);
    expect(world.panelChannel.send).toHaveBeenCalledOnce();
  });

  /** Presses Confirm (the first button) or Cancel on a prompt; returns what the prompt became. */
  async function press(
    prompt: { editReply: { mock: { calls: unknown[][] } } },
    choice: 'confirm' | 'cancel' = 'confirm',
    who: Presser = admin,
  ) {
    const customId = cardButtons(prompt.editReply.mock.calls[0]?.[0])[choice === 'confirm' ? 0 : 1];
    if (!customId) throw new Error(`no prompt: ${finalText(prompt)}`);
    const button = {
      ...ticketButton(client, world, customId, who),
      update: vi.fn(async (_payload: unknown) => undefined),
      deferUpdate: vi.fn(async () => undefined),
    };
    client.emit('interactionCreate', button as never);
    const calls = () => [
      ...button.update.mock.calls,
      ...button.editReply.mock.calls,
      ...button.reply.mock.calls,
    ];
    await vi.waitFor(() => expect(calls()).toHaveLength(1));
    return cardText(calls()[0]?.[0]);
  }

  it('asks before deleting a panel, naming what goes with it', async () => {
    const { panel, category } = seedPanel(db, { questions: [{}, {}] });
    const prompt = await tickets('panel', 'delete', admin, { panel: panel.id });

    const text = finalText(prompt);
    expect(text).toContain(`**Delete the panel Support in <#${ids.panelChannel}>?**`);
    expect(text).toContain(
      'Its 1 ticket type (**General help**) goes with it, with its staff roles and 2 questions.',
    );
    expect(text).toContain('Tickets already open stay open');
    expect(getTicketPanel(db, ids.guild, panel.id)).toBeDefined();

    expect(await press(prompt, 'confirm', { userId: ids.staff, permissions: allBits })).toBe(
      confirmNotYours,
    );
    expect(getTicketPanel(db, ids.guild, panel.id)).toBeDefined();

    expect(await press(prompt)).toBe(
      `Deleted the panel **Support** in <#${ids.panelChannel}> with its ticket types. Tickets already open stay open until someone closes them.`,
    );
    expect(getTicketPanel(db, ids.guild, panel.id)).toBeUndefined();
    expect(getTicketCategory(db, ids.guild, category.id)).toBeUndefined();
    expect(await press(prompt)).toBe(confirmExpired);
  });

  it('keeps the panel on Cancel, and for a member quarantined or demoted before Confirm', async () => {
    const { panel } = seedPanel(db);
    const cancelled = await tickets('panel', 'delete', admin, { panel: panel.id });
    expect(await press(cancelled, 'cancel')).toBe(confirmCancelled);
    expect(await press(cancelled)).toBe(confirmExpired);

    const demoted = await tickets('panel', 'delete', admin, { panel: panel.id });
    const member = world.members.get(ids.admin);
    if (!member) throw new Error('no admin');
    const before = member.permissions;
    member.permissions = new PermissionsBitField(memberBits) as never;
    expect(await press(demoted)).toBe(ticketsNeedManageServer);
    member.permissions = before;

    const quarantined = await tickets('panel', 'delete', admin, { panel: panel.id });
    beginQuarantine(db, { guildId: ids.guild, userId: ids.admin, roleIds: [], now: 1 });
    expect(await press(quarantined)).toBe(quarantineRefusal(db, ids.guild, ids.admin));

    expect(getTicketPanel(db, ids.guild, panel.id)).toBeDefined();
  });

  it('asks before removing a ticket type, then removes it with its questions', async () => {
    const { panel, category } = seedPanel(db, { questions: [{}] });
    const prompt = await tickets('category', 'remove', admin, { category: category.id });

    const text = finalText(prompt);
    expect(text).toContain('**Remove the ticket type General help from the panel Support?**');
    expect(text).toContain('Its 1 question, 1 staff role, welcome text and other settings go');
    expect(getTicketCategory(db, ids.guild, category.id)).toBeDefined();

    expect(await press(prompt)).toContain(
      'Removed the ticket type **General help** with its questions.',
    );
    expect(getTicketCategory(db, ids.guild, category.id)).toBeUndefined();
    expect(ticketQuestionList(db, ids.guild, category.id)).toEqual([]);
    expect(getTicketPanel(db, ids.guild, panel.id)).toBeDefined();
  });

  it('answers a panel or ticket type that is gone without a prompt', async () => {
    const gonePanel = await tickets('panel', 'delete', admin, { panel: 99 });
    expect(finalText(gonePanel)).toContain("That ticket panel doesn't exist");
    expect(cardButtons(gonePanel.editReply.mock.calls[0]?.[0])).toEqual([]);
    const goneType = await tickets('category', 'remove', admin, { category: 99 });
    expect(finalText(goneType)).toContain("That ticket type doesn't exist");
  });
});
