import { Events, PermissionFlagsBits, RESTJSONErrorCodes } from 'discord.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { Db } from '../src/db/index.js';
import { antinukeQuarantines } from '../src/db/schema.js';
import { setJoinGate } from '../src/features/gate/store.js';
import { pressRolePanel, rolePanelReplies } from '../src/features/role-panels/press.js';
import {
  deleteRolePanel,
  removeRolePanelRole,
  updateRolePanel,
} from '../src/features/role-panels/store.js';
import { addAlwaysRole } from '../src/features/roles/store.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { deferred } from './support/deferred.js';
import { apiError } from './support/discord-errors.js';
import { testEnv } from './support/env.js';
import {
  mayDispatch,
  postedRolePanel,
  pressButton,
  pressMenu,
  type RolePanelWorld,
  resetRolePanels,
  roleIds,
  rolePanelWorld,
} from './support/role-panels.js';
import { boughtRole, sellRole } from './support/shop-roles.js';
import { ids, interact } from './support/tickets.js';

const { red, blue, green } = roleIds;
const user = '500000000000000050';

let client: ReturnType<typeof createClient>;
let db: Db;
let world: RolePanelWorld;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  db = testDatabase();
  resetRolePanels(db);
  world = rolePanelWorld(client);
});

const quarantine = () =>
  db.insert(antinukeQuarantines).values({ guildId: ids.guild, userId: user, createdAt: 1 }).run();

/** A press through the feature itself, without an interaction. */
const press = (panel: { panelId: number; messageId: string }, roleId: string) =>
  pressRolePanel(world.guild as never, { userId: user, ...panel, roleId });

const refusal = () => apiError(RESTJSONErrorCodes.MissingPermissions, 403, 'PUT');

describe('pressing a role panel', () => {
  it('gives a role and takes it back, privately, from a button', async () => {
    const panel = await postedRolePanel(db);
    const picker = world.picker(user);

    const first = await interact(client, {
      ...pressButton(client, world, user, panel, red),
      showModal: vi.fn(),
    });
    expect(first.deferReply).toHaveBeenCalledWith({ flags: 64 });
    expect(cardText(first.editReply.mock.calls[0]?.[0])).toBe(`You now have <@&${red}>.`);
    expect(picker.held()).toEqual([red]);

    const second = await interact(client, {
      ...pressButton(client, world, user, panel, red),
      showModal: vi.fn(),
    });
    expect(cardText(second.editReply.mock.calls[0]?.[0])).toBe(`You no longer have <@&${red}>.`);
    expect(picker.held()).toEqual([]);
    // One role per request: a list would overwrite roles given elsewhere meanwhile.
    expect(picker.add).toHaveBeenCalledExactlyOnceWith(red, 'Role panel');
  });

  it('gives a role from the menu, then redraws it so the choice can be made again', async () => {
    const panel = await postedRolePanel(db, { style: 'menu' });
    const picker = world.picker(user);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const choice = pressMenu(client, world, user, panel, blue);
      client.emit(Events.InteractionCreate, choice as never);
      while (choice.editReply.mock.calls.length === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(picker.held()).toEqual([blue]);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(world.panelChannel.messages.edit).toHaveBeenCalledWith(
        panel.messageId,
        expect.anything(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a member hold any number of roles by default', async () => {
    const panel = await postedRolePanel(db);
    const picker = world.picker(user, { roles: [red] });
    expect(await press(panel, blue)).toEqual({ ok: true, text: rolePanelReplies.gave(blue) });
    expect(picker.held()).toEqual([red, blue]);
  });

  it('ignores a button or menu that names another server', async () => {
    const panel = await postedRolePanel(db);
    world.picker(user);
    const handlers = client.stores.get('interaction-handlers');
    for (const [name, press] of [
      ['role-panel-buttons', pressButton(client, world, user, panel, red)],
      ['role-panel-menu', pressMenu(client, world, user, panel, red)],
    ] as const) {
      const parse = (guildId: string) =>
        handlers.get(name)?.parse?.({ ...press, guildId, inGuild: () => true } as never);
      expect((await parse(ids.guild))?.isSome(), name).toBe(true);
      expect((await parse('200000000000000009'))?.isSome(), name).toBe(false);
    }
  });
});

describe('what a press checks again', () => {
  it.each<[string, () => void, string]>([
    [
      'gained a moderator permission after setup',
      () => world.grant(red, PermissionFlagsBits.ManageMessages),
      'moderator permissions',
    ],
    [
      'gained one only the strict list of the join gate has',
      () => world.grant(red, PermissionFlagsBits.PinMessages),
      'moderator permissions',
    ],
    [
      'gained one through a channel overwrite',
      () => world.overwrite(red, PermissionFlagsBits.ManageMessages),
      'Channel overwrites give',
    ],
    [
      'was moved above the bot',
      () => Object.assign(world.roles.get(red) ?? {}, { position: 11 }),
      'at or above my highest role',
    ],
    [
      'became an always-role by another way',
      () => addAlwaysRole(db, ids.guild, red, 1),
      'an always-role',
    ],
    ['the shop sells by now', () => sellRole(db, red), 'is sold in the role shop'],
    [
      'the shop still has to take back',
      () => boughtRole(db, red, '500000000000000051'),
      'for a limited time',
    ],
    ['was deleted', () => world.roles.delete(red), "isn't in this server anymore"],
  ])('refuses to give a role that %s', async (_name, change, why) => {
    const panel = await postedRolePanel(db);
    const picker = world.picker(user);
    change();
    const result = await press(panel, red);
    expect(result.ok).toBe(false);
    expect(result.text).toContain(why);
    expect(result.text).toContain("tell the server's staff");
    expect(picker.changes).toEqual([]);
  });

  it.each<[string, () => void]>([
    ['sold', () => sellRole(db, red)],
    ['bought for a time', () => boughtRole(db, red, user)],
    ['bought for good and no longer sold', () => boughtRole(db, red, user, null)],
  ])('takes no shop role off a member, %s, not even to swap it', async (_name, change) => {
    const panel = await postedRolePanel(db, { mode: 'one' });
    const picker = world.picker(user, { roles: [red] });
    change();
    for (const picked of [red, blue]) {
      const result = await press(panel, picked);
      expect(result.ok).toBe(false);
      expect(result.text).toContain('the role shop');
    }
    expect(picker.changes).toEqual([]);
    expect(picker.held()).toEqual([red]);
  });

  it('takes a role off a member when only someone else bought it for good', async () => {
    const panel = await postedRolePanel(db);
    const picker = world.picker(user, { roles: [red] });
    boughtRole(db, red, '500000000000000051', null);
    expect((await press(panel, red)).ok).toBe(true);
    expect(picker.held()).toEqual([]);
  });

  it('still lets a member give up a role that became dangerous', async () => {
    const panel = await postedRolePanel(db);
    const picker = world.picker(user, { roles: [red] });
    world.grant(red, PermissionFlagsBits.Administrator);
    expect(await press(panel, red)).toEqual({ ok: true, text: rolePanelReplies.took(red) });
    expect(picker.held()).toEqual([]);
  });

  it('gives nothing for a role taken off the panel while its button is still shown', async () => {
    const panel = await postedRolePanel(db);
    const picker = world.picker(user);
    removeRolePanelRole(db, ids.guild, red);
    expect(await press(panel, red)).toEqual({ ok: false, text: rolePanelReplies.notOffered });
    expect(picker.changes).toEqual([]);
  });

  it('gives nothing from an old copy of a panel, even when its number is used again', async () => {
    const old = await postedRolePanel(db);
    const picker = world.picker(user);
    deleteRolePanel(db, ids.guild, old.panelId);
    expect(await press(old, red)).toEqual({ ok: false, text: rolePanelReplies.panelGone });
    const again = await postedRolePanel(db);
    expect(again.panelId).toBe(old.panelId);
    expect(await press(old, red)).toEqual({
      ok: false,
      text: rolePanelReplies.oldCopy(ids.panelChannel),
    });
    expect(picker.changes).toEqual([]);
  });

  it('refuses a quarantined member both ways, so the roles held back stay right', async () => {
    const panel = await postedRolePanel(db);
    const picker = world.picker(user, { roles: [blue] });
    quarantine();
    for (const roleId of [red, blue]) {
      expect(await press(panel, roleId)).toEqual({
        ok: false,
        text: rolePanelReplies.quarantined,
      });
    }
    expect(picker.changes).toEqual([]);
  });

  it('waits for membership screening and the join gate', async () => {
    const panel = await postedRolePanel(db);
    const pending = world.picker(user, { pending: true });
    expect((await press(panel, red)).text).toBe(rolePanelReplies.screening);
    expect(pending.changes).toEqual([]);

    setJoinGate(
      db,
      ids.guild,
      { channelId: ids.otherChannel, roleId: roleIds.gate, messageId: 'm' },
      1,
    );
    const unverified = world.picker(user);
    expect((await press(panel, red)).text).toBe(rolePanelReplies.unverified(ids.otherChannel));
    expect(unverified.changes).toEqual([]);

    const verified = world.picker(user, { roles: [roleIds.gate] });
    expect((await press(panel, red)).ok).toBe(true);
    expect(verified.held()).toEqual([roleIds.gate, red].sort());
  });

  it('says so when the member cannot be read', async () => {
    const panel = await postedRolePanel(db);
    expect(await press(panel, red)).toEqual({ ok: false, text: rolePanelReplies.noMember });
  });

  it('stops a request that waited in the queue while things changed', async () => {
    const panel = await postedRolePanel(db);
    const picker = world.picker(user);
    const seen: (boolean | undefined)[] = [];
    picker.add.mockImplementation(async () => {
      seen.push(mayDispatch('add', user, red), mayDispatch('add', user, blue));
      quarantine();
      seen.push(mayDispatch('add', user, red));
      throw refusal();
    });
    const result = await press(panel, red);
    // Only this member's request for this role, and only while they may have it.
    expect(seen).toEqual([true, false, false]);
    expect(result).toEqual({ ok: false, text: rolePanelReplies.quarantined });
  });
});

describe('an "only one" panel', () => {
  const one = (roles = [red, blue, green]) => postedRolePanel(db, { mode: 'one', roles });

  it('swaps by taking the old role off before giving the new one', async () => {
    const panel = await one();
    const picker = world.picker(user, { roles: [red] });
    expect(await press(panel, blue)).toEqual({
      ok: true,
      text: `You now have <@&${blue}> instead of <@&${red}>.`,
    });
    expect(picker.changes).toEqual([`-${red}`, `+${blue}`]);
  });

  it('never leaves two roles, and says what is gone, when giving the new one fails', async () => {
    const panel = await one();
    const picker = world.picker(user, { roles: [red] });
    picker.add.mockRejectedValueOnce(refusal());
    const failed = await press(panel, blue);
    expect(failed.ok).toBe(false);
    expect(failed.text).toContain(`I already took <@&${red}> off you.`);
    expect(picker.held()).toEqual([]);
    // Picking again finishes the swap.
    expect((await press(panel, blue)).ok).toBe(true);
    expect(picker.held()).toEqual([blue]);
  });

  it('gives nothing when the old role could not be taken off', async () => {
    const panel = await one();
    const picker = world.picker(user, { roles: [red] });
    picker.remove.mockRejectedValueOnce(refusal());
    const result = await press(panel, blue);
    expect(result.ok).toBe(false);
    expect(picker.add).not.toHaveBeenCalled();
    expect(picker.held()).toEqual([red]);
  });

  it('gives nothing, and claims nothing, when Discord never answered the removal', async () => {
    const panel = await one();
    const picker = world.picker(user, { roles: [red] });
    picker.remove.mockRejectedValueOnce(new Error('socket hang up'));
    const result = await press(panel, blue);
    expect(result).toMatchObject({ ok: false });
    expect(result.text).toContain("Discord didn't confirm");
    expect(picker.add).not.toHaveBeenCalled();
  });

  it('keeps the old role when it is already known that the new one cannot be given', async () => {
    const panel = await one();
    const picker = world.picker(user, { roles: [red] });
    world.grant(blue, PermissionFlagsBits.BanMembers);
    expect((await press(panel, blue)).ok).toBe(false);
    expect(picker.changes).toEqual([]);
  });

  it('changes nothing when the old role can no longer be taken off', async () => {
    const panel = await one();
    const picker = world.picker(user, { roles: [red] });
    Object.assign(world.roles.get(red) ?? {}, { position: 11 });
    const result = await press(panel, blue);
    expect(result.text).toContain(`I can't take <@&${red}> off you`);
    expect(picker.changes).toEqual([]);
  });

  it('takes nothing off when one of several roles can not come off', async () => {
    const panel = await one();
    const picker = world.picker(user, { roles: [red, green] });
    Object.assign(world.roles.get(green) ?? {}, { position: 11 });
    expect((await press(panel, blue)).text).toContain(`I can't take <@&${green}> off you`);
    expect(picker.changes).toEqual([]);
  });

  it('gives up the role that is picked again', async () => {
    const panel = await one();
    const picker = world.picker(user, { roles: [red] });
    expect(await press(panel, red)).toEqual({ ok: true, text: rolePanelReplies.took(red) });
    expect(picker.held()).toEqual([]);
  });

  it('brings a member with several back to the one they pick after the mode changed', async () => {
    const panel = await postedRolePanel(db, { roles: [red, blue, green] });
    const picker = world.picker(user, { roles: [red, blue, green, ids.otherRole] });
    updateRolePanel(db, ids.guild, panel.panelId, { mode: 'one' }, 2);
    expect((await press(panel, blue)).text).toContain(`you keep <@&${blue}>`);
    expect(picker.held()).toEqual([ids.otherRole, blue].sort());
  });

  it('leaves the roles of other panels alone', async () => {
    const panel = await one([red, blue]);
    await postedRolePanel(db, { mode: 'one', roles: [green] });
    const picker = world.picker(user, { roles: [green] });
    await press(panel, red);
    expect(picker.held()).toEqual([red, green]);
  });

  it('serves one of two presses at once, so they never end with two roles', async () => {
    const panel = await one();
    const picker = world.picker(user);
    const gate = deferred();
    picker.add.mockImplementationOnce(async (roleId) => {
      await gate.promise;
      picker.member.roles.cache.set(roleId, { id: roleId });
    });
    const first = press(panel, red);
    await vi.waitFor(() => expect(picker.add).toHaveBeenCalledOnce());
    const second = await press(panel, blue);
    const double = await press(panel, red);
    gate.resolve();
    expect((await first).ok).toBe(true);
    expect(second).toEqual({ ok: false, text: rolePanelReplies.busy });
    expect(double).toEqual({ ok: false, text: rolePanelReplies.busy });
    expect(picker.held()).toEqual([red]);
    // Free again, also after a failure.
    picker.add.mockRejectedValueOnce(refusal());
    expect((await press(panel, blue)).ok).toBe(false);
    expect((await press(panel, blue)).ok).toBe(true);
    expect(picker.held()).toEqual([blue]);
  });

  it('does not make one member wait for another', async () => {
    const panel = await one();
    const slow = world.picker(user);
    const other = world.picker(ids.outsider);
    const gate = deferred();
    slow.add.mockImplementationOnce(() => gate.promise);
    const waiting = press(panel, red);
    await vi.waitFor(() => expect(slow.add).toHaveBeenCalled());
    await pressRolePanel(world.guild as never, { userId: ids.outsider, ...panel, roleId: blue });
    expect(other.held()).toEqual([blue]);
    gate.resolve();
    await waiting;
  });
});
