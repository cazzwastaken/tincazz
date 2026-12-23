import { PermissionFlagsBits } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  assignProblem,
  type Caller,
  type RoleAction,
  roleActionProblem,
} from '../src/features/roles/index.js';
import type { BotFacts, RoleFacts } from '../src/features/settings/autorole.js';
import { memberRoleForbiddenPermissions } from '../src/features/settings/config.js';

const role: RoleFacts = { id: '5', guildId: '2', position: 3, managed: false, permissions: 0n };
const bot: BotFacts = { highest: 10, canManageRoles: true };
const caller: Caller = { highest: 8, isOwner: false, permissions: 0n };
const owner: Caller = { highest: 0, isOwner: true, permissions: 0n };
const admin: Caller = { ...caller, permissions: PermissionFlagsBits.Administrator };

const actions: RoleAction[] = ['always', 'add', 'remove', 'add-all', 'remove-all'];
const everyoneActions: RoleAction[] = ['always', 'add-all', 'remove-all'];

const everyoneText =
  "That role has moderator permissions, so it can't be given to or taken from everyone.";
const subsetText = "That role grants moderator permissions you don't have.";
const alwaysText =
  'That role is an always-role. Remove it with `/settings alwaysrole remove` first.';
const hierarchyText = 'That role is at or above your highest role.';

function problem(
  action: RoleAction,
  overrides: {
    role?: Partial<RoleFacts>;
    bot?: Partial<BotFacts>;
    caller?: Caller;
    isAlwaysRole?: boolean;
    targetIsBot?: boolean;
  } = {},
) {
  const { targetIsBot } = overrides;
  return roleActionProblem({
    action,
    role: { ...role, ...overrides.role },
    bot: { ...bot, ...overrides.bot },
    caller: overrides.caller ?? caller,
    isAlwaysRole: overrides.isAlwaysRole ?? false,
    ...(targetIsBot === undefined ? {} : { targetIsBot }),
  });
}

describe('assignProblem', () => {
  it('accepts a plain low role', () => {
    expect(assignProblem(role, bot)).toBeUndefined();
  });

  it('refuses @everyone', () => {
    expect(assignProblem({ ...role, id: '2' }, bot)).toBe("`@everyone` can't be assigned.");
  });

  it('refuses a managed role', () => {
    expect(assignProblem({ ...role, managed: true }, bot)).toBe(
      'That role is managed by an integration.',
    );
  });

  it('requires Manage Roles', () => {
    expect(assignProblem(role, { ...bot, canManageRoles: false })).toBe(
      'I need the Manage Roles permission.',
    );
  });

  it('refuses a role at or above the bot', () => {
    expect(assignProblem({ ...role, position: 10 }, bot)).toBe(
      'That role is at or above my highest role.',
    );
  });
});

describe('roleActionProblem', () => {
  it.each(actions)('allows %s of a plain low role', (action) => {
    expect(problem(action)).toBeUndefined();
  });

  it.each(actions)('applies the bot checks first to %s', (action) => {
    expect(problem(action, { role: { id: '2', position: 9 }, isAlwaysRole: true })).toBe(
      "`@everyone` can't be assigned.",
    );
  });

  it.each(actions)('refuses %s of a role at or above the caller', (action) => {
    expect(problem(action, { role: { position: 8 } })).toBe(hierarchyText);
  });

  it('lets the owner bypass the caller hierarchy but not the bot hierarchy', () => {
    expect(problem('add', { role: { position: 8 }, caller: owner })).toBeUndefined();
    expect(problem('add', { role: { position: 10 }, caller: owner })).toBe(
      'That role is at or above my highest role.',
    );
  });

  it.each(everyoneActions)('refuses %s of a moderator role, whoever asks', (action) => {
    const dangerous = { permissions: PermissionFlagsBits.BanMembers };
    expect(problem(action, { role: dangerous, caller: owner })).toBe(everyoneText);
    expect(problem(action, { role: dangerous, caller: admin })).toBe(everyoneText);
  });

  it.each(['add', 'remove'] as const)('limits %s to permissions the caller has', (action) => {
    const ban = { permissions: PermissionFlagsBits.BanMembers };
    const banner = { ...caller, permissions: PermissionFlagsBits.BanMembers };
    expect(problem(action, { role: ban })).toBe(subsetText);
    expect(problem(action, { role: ban, caller: banner })).toBeUndefined();
    const administrator = { permissions: PermissionFlagsBits.Administrator };
    expect(problem(action, { role: administrator, caller: banner })).toBe(subsetText);
    const both = {
      permissions: PermissionFlagsBits.BanMembers | PermissionFlagsBits.KickMembers,
    };
    expect(problem(action, { role: both, caller: banner })).toBe(subsetText);
  });

  it.each(['add', 'remove'] as const)('lets the owner and administrators %s', (action) => {
    const dangerous = { permissions: memberRoleForbiddenPermissions };
    expect(problem(action, { role: dangerous, caller: owner })).toBeUndefined();
    expect(problem(action, { role: dangerous, caller: admin })).toBeUndefined();
  });

  it('refuses a caller without Manage Nicknames a role that grants it', () => {
    const nicknames = { permissions: PermissionFlagsBits.ManageNicknames };
    expect(problem('add', { role: nicknames })).toBe(subsetText);
    expect(problem('add-all', { role: nicknames, caller: admin })).toBe(everyoneText);
    const holder = { ...caller, permissions: PermissionFlagsBits.ManageNicknames };
    expect(problem('add', { role: nicknames, caller: holder })).toBeUndefined();
  });

  it('ignores permissions that are not dangerous', () => {
    const plain = { permissions: PermissionFlagsBits.SendMessages };
    for (const action of actions) expect(problem(action, { role: plain })).toBeUndefined();
  });

  it('refuses remove-all of an always-role', () => {
    expect(problem('remove-all', { isAlwaysRole: true })).toBe(alwaysText);
  });

  it('refuses remove of an always-role unless the target is a bot', () => {
    expect(problem('remove', { isAlwaysRole: true })).toBe(alwaysText);
    expect(problem('remove', { isAlwaysRole: true, targetIsBot: false })).toBe(alwaysText);
    expect(problem('remove', { isAlwaysRole: true, targetIsBot: true })).toBeUndefined();
  });

  it.each(['always', 'add', 'add-all'] as const)('allows %s of an always-role', (action) => {
    expect(problem(action, { isAlwaysRole: true })).toBeUndefined();
  });

  it('never lets a dangerous role be given to or taken from everyone', async () => {
    const flags = Object.values(PermissionFlagsBits).filter(
      (flag) => (flag & memberRoleForbiddenPermissions) !== 0n,
    );
    await fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: (1n << 53n) - 1n }),
        fc.constantFrom(...flags),
        fc.constantFrom(...everyoneActions),
        fc.constantFrom(caller, owner, admin, {
          ...caller,
          permissions: memberRoleForbiddenPermissions,
        }),
        fc.boolean(),
        (noise, flag, action, who, isAlwaysRole) => {
          const permissions = noise | flag;
          expect(problem(action, { role: { permissions }, caller: who, isAlwaysRole })).toBe(
            everyoneText,
          );
        },
      ),
    );
  });
});
