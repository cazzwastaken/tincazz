import type { SapphireClient } from '@sapphire/framework';
import {
  ApplicationIntegrationType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '../src/client.js';
import {
  everywhere,
  serverOnly,
  utilityCommands as utilities,
} from '../src/features/install/index.js';
import { testEnv } from './support/env.js';

interface Built {
  piece: string;
  data: { name: string; integration_types?: number[]; contexts?: number[] | null };
  menu: boolean;
}

let client: SapphireClient;
const built: Built[] = [];

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();

  for (const command of client.stores.get('commands').values()) {
    const register =
      <B extends { toJSON(): Built['data'] }>(create: () => B, menu: boolean) =>
      (build: (builder: B) => unknown) => {
        const builder = create();
        build(builder);
        built.push({ piece: command.name, data: builder.toJSON(), menu });
      };
    command.registerApplicationCommands?.({
      registerChatInputCommand: register(() => new SlashCommandBuilder(), false),
      registerContextMenuCommand: register(() => new ContextMenuCommandBuilder(), true),
    } as never);
  }
});

describe('install types and contexts', () => {
  it('defines user-app and server-only availability', () => {
    expect(everywhere).toEqual({
      integrationTypes: [
        ApplicationIntegrationType.GuildInstall,
        ApplicationIntegrationType.UserInstall,
      ],
      contexts: [
        InteractionContextType.Guild,
        InteractionContextType.BotDM,
        InteractionContextType.PrivateChannel,
      ],
    });
    expect(serverOnly).toEqual({
      integrationTypes: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    });
  });

  it('inspects every command, every utility and every context menu', () => {
    const pieces = [...client.stores.get('commands').keys()];
    expect(new Set(built.map((entry) => entry.piece))).toEqual(new Set(pieces));
    expect(pieces).toEqual(expect.arrayContaining([...utilities]));
    expect(
      built
        .filter((entry) => entry.menu)
        .map((entry) => entry.data.name)
        .sort(),
    ).toEqual([
      'Avatar',
      'Balance',
      'Bubble message',
      'Caption message',
      'Coinflip challenge',
      'Convert to GIF',
      'Greentext message',
      'Mod history',
      'Pet',
      'Quote message',
      'Remind me',
      'Ship',
      'Stats',
    ]);
  });

  it('stays within Discord limit of 15 message and 15 user context menus', () => {
    const menus = built.filter((entry) => entry.menu) as unknown as { data: { type: number } }[];
    // 2 is a user menu, 3 a message menu.
    expect(menus.filter((m) => m.data.type === 3).length).toBeLessThanOrEqual(15);
    expect(menus.filter((m) => m.data.type === 2).length).toBeLessThanOrEqual(15);
  });

  it('hides the Mod history menu like /history, from members without Manage Messages', () => {
    expect(built.find((entry) => entry.data.name === 'Mod history')?.data).toMatchObject({
      integration_types: serverOnly.integrationTypes,
      contexts: serverOnly.contexts,
      default_member_permissions: String(PermissionFlagsBits.ManageMessages),
    });
  });

  it('registers /role as a server command for Manage Roles', () => {
    expect(utilities).not.toContain('role');
    expect(built.find((entry) => entry.data.name === 'role')?.data).toMatchObject({
      integration_types: serverOnly.integrationTypes,
      contexts: serverOnly.contexts,
      default_member_permissions: String(PermissionFlagsBits.ManageRoles),
    });
  });

  it('sets both on every command, allowing only utilities as a user app', () => {
    const actual = built.map(({ data }) => ({
      name: data.name,
      integrationTypes: data.integration_types,
      contexts: data.contexts,
    }));
    const expected = built.map(({ piece, data }) => ({
      name: data.name,
      ...(utilities.includes(piece) ? everywhere : serverOnly),
    }));
    expect(actual).toEqual(expected);
  });
});
