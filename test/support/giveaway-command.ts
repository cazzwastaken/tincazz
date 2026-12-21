import { ChannelType, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { vi } from 'vitest';
import { cardText } from './card.js';

/** Snowflake-sized IDs: role list options only read `<@&id>` with 17 to 20 digits. */
export const ids = {
  guild: '200000000000000000',
  host: '300000000000000001',
  other: '300000000000000002',
  bot: '300000000000000099',
  channel: '400000000000000001',
  otherChannel: '400000000000000002',
  voice: '400000000000000003',
  booster: '500000000000000001',
  patron: '500000000000000002',
  muted: '500000000000000003',
  staff: '500000000000000004',
  manager: '500000000000000005',
  hidden: '500000000000000006',
  integration: '500000000000000007',
  high: '500000000000000008',
  admin: '500000000000000009',
  prize: '500000000000000010',
} as const;

/** What server staff have: Manage Messages, and View Channel so every channel is theirs. */
export const staffBits = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageMessages;
export const botBits =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.ReadMessageHistory;

export interface RoleStub {
  id: string;
  position: number;
  managed: boolean;
  mentionable: boolean;
  permissions: PermissionsBitField;
}

export function role(id: string, overrides: Partial<Omit<RoleStub, 'id'>> = {}): RoleStub {
  return {
    id,
    position: 1,
    managed: false,
    mentionable: true,
    permissions: new PermissionsBitField(0n),
    ...overrides,
  };
}

/** The guild's roles: @everyone and a few plain ones, plus the special ones tests pick. */
export function defaultRoles(): RoleStub[] {
  return [
    role(ids.guild, { position: 0 }),
    role(ids.booster),
    role(ids.patron),
    role(ids.muted),
    role(ids.staff),
    role(ids.manager),
    role(ids.prize, { position: 2 }),
    role(ids.hidden, { mentionable: false }),
    role(ids.integration, { managed: true }),
    role(ids.high, { position: 20 }),
    role(ids.admin, { permissions: new PermissionsBitField(PermissionFlagsBits.BanMembers) }),
  ];
}

export interface GiveawayInteractionOptions {
  subcommand: string;
  options?: Record<string, unknown>;
  userId?: string;
  /** The interaction ID: the creation ID of a giveaway it queues. */
  id?: string;
  /** The member's permissions at the server level. */
  guildPermissions?: bigint;
  /** The member's permissions per channel; the server-level ones elsewhere. */
  channelPermissions?: Record<string, bigint>;
  /** The bot's permissions per channel; `botBits` elsewhere. */
  botChannelPermissions?: Record<string, bigint>;
  /** The bot's server-level permissions. */
  botGuildPermissions?: bigint;
  memberRoles?: string[];
  memberHighest?: number;
  ownerId?: string;
  roles?: RoleStub[];
  /** Channels in the guild cache (the current one and another text channel by default). */
  channels?: { id: string; type: ChannelType }[];
  /** Set for an autocomplete interaction: the focused option and what was typed. */
  focused?: { name: string; value: string };
  /** For a dispatch through the client. */
  client?: unknown;
}

/**
 * A `/giveaway` interaction in a cached guild, with per-channel permissions for the member and
 * the bot, for the feature functions directly or through the client.
 */
export function giveawayInteraction({
  subcommand,
  options = {},
  userId = ids.host,
  id = '900000000000000001',
  guildPermissions = staffBits,
  channelPermissions = {},
  botChannelPermissions = {},
  botGuildPermissions = PermissionFlagsBits.ManageRoles,
  memberRoles = [],
  memberHighest = 10,
  ownerId = '1',
  roles = defaultRoles(),
  channels = [
    { id: ids.channel, type: ChannelType.GuildText },
    { id: ids.otherChannel, type: ChannelType.GuildText },
    { id: ids.voice, type: ChannelType.GuildVoice },
  ],
  focused,
  client,
}: GiveawayInteractionOptions) {
  const me = {
    id: ids.bot,
    roles: { highest: { position: 10 } },
    permissions: new PermissionsBitField(botGuildPermissions),
  };
  const member = {
    id: userId,
    permissions: new PermissionsBitField(guildPermissions),
    roles: { cache: new Set(memberRoles), highest: { position: memberHighest } },
  };
  const memberIn = (channelId: string) =>
    new PermissionsBitField(channelPermissions[channelId] ?? guildPermissions);
  const botIn = (channelId: string) =>
    new PermissionsBitField(botChannelPermissions[channelId] ?? botBits);
  const channelCache = new Map(
    channels.map((channel) => [
      channel.id,
      {
        ...channel,
        permissionsFor: (who: unknown) =>
          who === me ? botIn(channel.id) : who === member ? memberIn(channel.id) : null,
      },
    ]),
  );
  const guild = {
    id: ids.guild,
    ownerId,
    channels: { cache: channelCache },
    roles: { cache: new Map(roles.map((entry) => [entry.id, entry])) },
    members: { me },
  };
  const value = <T>(name: string) => (options[name] as T | undefined) ?? null;
  return {
    id,
    client: client ?? {},
    commandName: 'giveaway',
    commandId: '1',
    createdTimestamp: 1000,
    guildId: ids.guild,
    channelId: ids.channel,
    channel: channelCache.get(ids.channel) ?? null,
    guild,
    member,
    user: { id: userId, bot: false },
    memberPermissions: memberIn(ids.channel),
    appPermissions: botIn(ids.channel),
    replied: false,
    deferred: false,
    isChatInputCommand: () => focused === undefined,
    isAutocomplete: () => focused !== undefined,
    isContextMenuCommand: () => false,
    isMessageComponent: () => false,
    isModalSubmit: () => false,
    isRepliable: () => focused === undefined,
    inCachedGuild: () => true,
    options: {
      getSubcommand: () => subcommand,
      getSubcommandGroup: () => null,
      getString: (name: string) => value<string>(name),
      getInteger: (name: string) => value<number>(name),
      getBoolean: (name: string) => value<boolean>(name),
      getUser: (name: string) => value<{ id: string; bot: boolean }>(name),
      getRole: (name: string) => value<RoleStub>(name),
      getChannel: (name: string) => value<{ id: string }>(name),
      getFocused: (full?: boolean) => (full ? focused : focused?.value),
    },
    reply: vi.fn(async (_payload: unknown) => undefined),
    deferReply: vi.fn(async (_options: unknown) => undefined),
    editReply: vi.fn(async (_payload: unknown) => undefined),
    respond: vi.fn(async (_choices: unknown) => undefined),
  };
}

export type GiveawayInteraction = ReturnType<typeof giveawayInteraction>;

/**
 * The text and privacy of the one answer the interaction got: a reply, or an edited reply, which
 * is as private as the deferred reply it edits.
 */
export function answerOf(input: GiveawayInteraction) {
  const calls = [...input.reply.mock.calls, ...input.editReply.mock.calls];
  if (calls.length !== 1) throw new Error(`Expected one answer, got ${calls.length}`);
  const payload = calls[0]?.[0] as { flags?: number };
  const deferred = input.deferReply.mock.calls[0]?.[0] as { flags?: number } | undefined;
  const flags = input.reply.mock.calls.length > 0 ? payload.flags : deferred?.flags;
  return {
    text: cardText(payload),
    ephemeral: ((flags ?? 0) & MessageFlags.Ephemeral) !== 0,
  };
}

export const user = (id: string, bot = false) => ({ id, bot });
export const mention = (id: string) => `<@&${id}>`;
