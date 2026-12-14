import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { honeypotReachGaps } from '../src/features/honeypot/index.js';

const everyone = {} as never;
const channel = (bits: bigint) => ({ permissionsFor: () => new PermissionsBitField(bits) });

describe('honeypotReachGaps', () => {
  it('is empty when @everyone can view, post and attach files', () => {
    const bits =
      PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.SendMessages |
      PermissionFlagsBits.AttachFiles;
    expect(honeypotReachGaps(channel(bits), everyone)).toEqual([]);
    expect(honeypotReachGaps(channel(PermissionFlagsBits.Administrator), everyone)).toEqual([]);
  });

  it('names each missing permission, attach files included', () => {
    expect(
      honeypotReachGaps(
        channel(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages),
        everyone,
      ),
    ).toEqual(['Attach Files']);
    expect(honeypotReachGaps(channel(0n), everyone)).toEqual([
      'View Channel',
      'Send Messages',
      'Attach Files',
    ]);
    expect(honeypotReachGaps({ permissionsFor: () => null }, everyone)).toHaveLength(3);
  });
});
