import { container } from '@sapphire/framework';
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assignJackpotRole } from '../src/features/gamba/index.js';

function member(permissions: bigint | undefined) {
  const roles = new Map<string, unknown>();
  if (permissions !== undefined) {
    roles.set('7', {
      id: '7',
      guild: { id: '2' },
      position: 1,
      managed: false,
      permissions: new PermissionsBitField(permissions),
    });
  }
  return {
    roles: { add: vi.fn(async () => undefined) },
    guild: { roles: { cache: roles } },
  };
}

beforeEach(() => {
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
});

describe('assignJackpotRole', () => {
  it('gives a plain role', async () => {
    const winner = member(PermissionFlagsBits.SendMessages);
    expect(await assignJackpotRole(winner as never, '1', '7')).toBe(true);
    expect(winner.roles.add).toHaveBeenCalledWith('7', 'gamba jackpot');
  });

  it('refuses a role that gained a moderator permission since it was set', async () => {
    const winner = member(PermissionFlagsBits.BanMembers);
    expect(await assignJackpotRole(winner as never, '1', '7')).toBe(false);
    expect(winner.roles.add).not.toHaveBeenCalled();
  });

  it('refuses a role that no longer exists', async () => {
    const winner = member(undefined);
    expect(await assignJackpotRole(winner as never, '1', '7')).toBe(false);
    expect(winner.roles.add).not.toHaveBeenCalled();
  });
});
