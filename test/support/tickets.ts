import { container } from '@sapphire/framework';
import {
  ChannelType,
  Collection,
  DiscordAPIError,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { expect, vi } from 'vitest';
import type { createClient } from '../../src/client.js';
import type { Db } from '../../src/db/index.js';
import { setLogChannel } from '../../src/features/settings/store.js';
import { ticketPanels } from '../../src/features/tickets/index.js';
import {
  addTicketCategory,
  addTicketQuestion,
  type CategoryInput,
  createTicketPanel,
  type PanelInput,
  type QuestionInput,
  type TicketCategory,
  type TicketPanel,
} from '../../src/features/tickets/store.js';
import { cardText } from './card.js';

type Client = ReturnType<typeof createClient>;

/** The snowflakes of a ticket test server (custom IDs only accept real-looking ones). */
export const ids = {
  guild: '200000000000000001',
  panelChannel: '300000000000000001',
  otherChannel: '300000000000000002',
  transcripts: '300000000000000003',
  parent: '300000000000000004',
  configLog: '300000000000000005',
  staffRole: '400000000000000001',
  otherRole: '400000000000000002',
  bot: '500000000000000000',
  opener: '500000000000000001',
  staff: '500000000000000002',
  staffBot: '500000000000000003',
  outsider: '500000000000000004',
  admin: '500000000000000005',
} as const;

/** What a member can do in an ordinary public text channel. */
export const memberBits =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.SendMessagesInThreads |
  PermissionFlagsBits.ReadMessageHistory |
  PermissionFlagsBits.AttachFiles |
  PermissionFlagsBits.EmbedLinks;

export const allBits = PermissionsBitField.All;

export function discordError(code: RESTJSONErrorCodes, status = 403) {
  return new DiscordAPIError({ code, message: 'Test refusal' }, code, status, 'POST', '/test', {});
}

/** A message as `collectTranscript` and the cards read it. */
export interface StubMessage {
  id: string;
  createdTimestamp: number;
  author: { id: string; username: string; bot: boolean };
  content: string;
  attachments: Collection<string, { name: string; url: string }>;
  embeds: { title: string | null; description: string | null }[];
  stickers: Collection<string, { name: string }>;
  components: { toJSON(): unknown }[];
}

/** What the bot sends or edits. */
export interface Payload {
  components?: { toJSON(): unknown }[];
  content?: string;
  allowedMentions?: unknown;
  files?: { attachment: unknown; name: string | null }[];
}

/** Who a channel's `permissionsFor` answers for: @everyone, the bot and any other member. */
export interface ChannelPermissions {
  everyone: bigint;
  me: bigint;
  members: bigint;
}

let nextSnowflake = 700000000000000000n;
/** A fresh snowflake, later ones larger, as Discord's are. */
export const snowflake = () => String(nextSnowflake++);

/** Discord's `after` paging: the next `limit` messages after `after`, newest first. */
export function historyPage(
  history: readonly StubMessage[],
  { limit, after }: { limit: number; after: string },
) {
  const newer = history
    .filter((message) => BigInt(message.id) > BigInt(after))
    .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
    .slice(0, limit)
    .reverse();
  return new Collection(newer.map((message) => [message.id, message]));
}

export function stubMessage(
  author: StubMessage['author'],
  content: string,
  extra: Partial<Omit<StubMessage, 'author' | 'content'>> = {},
): StubMessage {
  return {
    id: snowflake(),
    createdTimestamp: Date.UTC(2026, 0, 2, 3, 4, 5),
    author,
    content,
    attachments: new Collection(),
    embeds: [],
    stickers: new Collection(),
    components: [],
    ...extra,
  };
}

const botAuthor = { id: ids.bot, username: 'Tincazz', bot: true };

/** A sent message, from the bot, its cards kept for the transcript. */
function sent(history: StubMessage[], payload: Payload) {
  const message = stubMessage(botAuthor, payload.content ?? '', {
    components: payload.components ?? [],
  });
  history.push(message);
  return { id: message.id };
}

/** The text a sent file holds. */
export function fileText(payload: Payload | undefined): string | undefined {
  const file = payload?.files?.[0]?.attachment;
  return Buffer.isBuffer(file) ? file.toString('utf8') : undefined;
}

let registered: string[] = [];

/**
 * A server with tickets' moving parts stubbed: channels, threads, roles, members and DMs. With a
 * client, its channels are in the client's cache too (panels and logs are found there).
 */
export function ticketWorld(client?: Client) {
  for (const id of registered) client?.channels.cache.delete(id);
  registered = [];
  const members = new Collection<string, StubMember>();
  const roles = new Collection<string, StubRole>();
  const channels = new Collection<string, { id: string }>();
  const users = new Collection<string, { id: string; username: string; bot: boolean }>();
  /** DMs sent, by user. */
  const dms = new Map<string, Payload[]>();
  /** Users whose DMs are closed. */
  const closedDms = new Set<string>();
  /** Threads and channels the bot opened. */
  const opened: ReturnType<typeof thread>[] = [];
  const created: ReturnType<typeof textChannel>[] = [];

  const guild = {
    id: ids.guild,
    name: 'Ticket Test Server',
    available: true,
    ownerId: ids.admin,
    client: {
      users: {
        cache: users,
        fetch: vi.fn(async (id: string) => {
          const user = users.get(id);
          if (!user) throw discordError(RESTJSONErrorCodes.UnknownUser, 404);
          return {
            ...user,
            send: vi.fn(async (payload: Payload) => {
              if (closedDms.has(id)) {
                throw discordError(RESTJSONErrorCodes.CannotSendMessagesToThisUser);
              }
              dms.set(id, [...(dms.get(id) ?? []), payload]);
              return {};
            }),
          };
        }),
      },
    },
    members: {
      me: undefined as unknown as StubMember,
      cache: members,
      fetchMe: vi.fn(async () => guild.members.me),
      fetch: vi.fn(async (query: string | { user: string }) => {
        const found = members.get(typeof query === 'string' ? query : query.user);
        if (!found) throw discordError(RESTJSONErrorCodes.UnknownMember, 404);
        return found;
      }),
    },
    roles: {
      cache: roles,
      everyone: undefined as unknown as StubRole,
      fetch: vi.fn(async () => new Collection(roles)),
    },
    channels: {
      cache: channels,
      fetch: vi.fn(async (id: string) => {
        const found = channels.get(id);
        if (!found) throw discordError(RESTJSONErrorCodes.UnknownChannel, 404);
        return found;
      }),
      create: vi.fn(async (options: { name: string; parent?: string }) => {
        const channel = textChannel(snowflake(), { name: options.name });
        channel.createOptions = options;
        channel.parentId = options.parent ?? null;
        created.push(channel);
        return channel;
      }),
    },
  };

  function addRole(id: string, options: { mentionable?: boolean; managed?: boolean } = {}) {
    const role: StubRole = {
      id,
      guild,
      name: `role-${id.slice(-2)}`,
      position: 1,
      mentionable: options.mentionable ?? true,
      managed: options.managed ?? false,
      get members() {
        return members.filter((member) => member.roles.cache.has(id));
      },
    };
    roles.set(id, role);
    return role;
  }

  function join(
    id: string,
    options: { roles?: string[]; permissions?: bigint; bot?: boolean; username?: string } = {},
  ) {
    const user = {
      id,
      bot: options.bot ?? false,
      username: options.username ?? `user-${id.slice(-2)}`,
    };
    users.set(id, user);
    const member: StubMember = {
      id,
      user,
      guild,
      permissions: new PermissionsBitField(options.permissions ?? 0n),
      roles: {
        cache: new Collection((options.roles ?? []).map((roleId) => [roleId, { id: roleId }])),
        highest: { position: 1 },
      },
    };
    members.set(id, member);
    return member;
  }

  function permissionsOf(view: ChannelPermissions, subject: { id: string }) {
    if (subject.id === guild.id) return new PermissionsBitField(view.everyone);
    if (subject.id === ids.bot) return new PermissionsBitField(view.me);
    return new PermissionsBitField(view.members);
  }

  function register<T extends { id: string }>(channel: T): T {
    channels.set(channel.id, channel);
    client?.channels.cache.set(channel.id, channel as never);
    registered.push(channel.id);
    return channel;
  }

  function textChannel(
    id: string,
    options: { name?: string; type?: ChannelType; permissions?: Partial<ChannelPermissions> } = {},
  ) {
    const history: StubMessage[] = [];
    const view: ChannelPermissions = {
      everyone: memberBits,
      me: allBits,
      members: memberBits,
      ...options.permissions,
    };
    const channel = {
      id,
      name: options.name ?? `channel-${id.slice(-2)}`,
      type: options.type ?? ChannelType.GuildText,
      guildId: guild.id,
      guild,
      parentId: null as string | null,
      history,
      view,
      createOptions: undefined as unknown,
      permissionsFor: (subject: { id: string }) => permissionsOf(view, subject),
      isSendable: () => true,
      isThread: () => false,
      isTextBased: () => true,
      send: vi.fn(async (payload: Payload) => sent(history, payload)),
      messages: {
        fetch: vi.fn(async (query: { limit: number; after: string }) =>
          historyPage(history, query),
        ),
        edit: vi.fn(async (messageId: string, _payload: Payload) => ({ id: messageId })),
        delete: vi.fn(async (_messageId: string) => undefined),
      },
      threads: {
        create: vi.fn(async (createOptions: { name: string }) => {
          const opening = thread(channel, createOptions);
          opened.push(opening);
          return opening;
        }),
      },
      delete: vi.fn(async (_reason?: string) => {
        channels.delete(id);
      }),
      setName: vi.fn(async (name: string) => ({ name })),
      permissionOverwrites: {
        edit: vi.fn(async (..._args: unknown[]) => undefined),
        delete: vi.fn(async (..._args: unknown[]) => undefined),
      },
    };
    return register(channel);
  }

  /** A private thread: edits are refused while it is archived, and a message unarchives it. */
  function thread(parent: { id: string }, createOptions: unknown) {
    const id = snowflake();
    const history: StubMessage[] = [];
    /** Edits Discord accepted. */
    const edits: { messageId: string; payload: Payload }[] = [];
    const self = {
      id,
      name: (createOptions as { name?: string }).name ?? 'thread',
      type: ChannelType.PrivateThread,
      guildId: guild.id,
      guild,
      parent,
      parentId: parent.id,
      archived: false,
      locked: false,
      history,
      edits,
      createOptions,
      isThread: () => true,
      isSendable: () => true,
      isTextBased: () => true,
      members: {
        add: vi.fn(async (userId: string) => userId),
        remove: vi.fn(async (_userId: string) => undefined),
      },
      send: vi.fn(async (payload: Payload) => {
        self.archived = false;
        return sent(history, payload);
      }),
      messages: {
        fetch: vi.fn(async (query: { limit: number; after: string }) =>
          historyPage(history, query),
        ),
        edit: vi.fn(async (messageId: string, payload: Payload) => {
          if (self.archived) {
            throw discordError(RESTJSONErrorCodes.InvalidActionOnArchivedThread, 400);
          }
          edits.push({ messageId, payload });
          return { id: messageId };
        }),
      },
      edit: vi.fn(async (data: { locked?: boolean; archived?: boolean; reason?: string }) => {
        if (data.locked !== undefined) self.locked = data.locked;
        if (data.archived !== undefined) self.archived = data.archived;
        return self;
      }),
      setArchived: vi.fn(async (archived = true, _reason?: string) => {
        self.archived = archived;
        return self;
      }),
      delete: vi.fn(async (_reason?: string) => {
        channels.delete(id);
      }),
      setName: vi.fn(async (name: string) => ({ name })),
    };
    return register(self);
  }

  // The server: @everyone, the bot, a staff role with a member and a bot, and other members.
  guild.roles.everyone = addRole(guild.id);
  guild.members.me = join(ids.bot, { bot: true, permissions: allBits, username: 'Tincazz' });
  addRole(ids.staffRole);
  addRole(ids.otherRole);
  join(ids.opener, { username: 'Opener Person', permissions: memberBits });
  join(ids.staff, { roles: [ids.staffRole], username: 'staffer', permissions: memberBits });
  join(ids.staffBot, { roles: [ids.staffRole], bot: true, username: 'helperbot' });
  join(ids.outsider, { username: 'outsider', permissions: memberBits });
  join(ids.admin, { username: 'admin', permissions: allBits });
  const panelChannel = textChannel(ids.panelChannel, { name: 'support' });
  const transcripts = textChannel(ids.transcripts, {
    name: 'transcripts',
    permissions: { everyone: 0n, members: 0n },
  });
  const parent = register({
    id: ids.parent,
    name: 'Tickets',
    type: ChannelType.GuildCategory,
    guildId: guild.id,
    guild,
    permissionsFor: (subject: { id: string }) =>
      permissionsOf({ everyone: memberBits, me: allBits, members: memberBits }, subject),
    isSendable: () => false,
    isThread: () => false,
  });

  return {
    guild,
    /** The guild as the code under test takes it. */
    asGuild: guild as never,
    members,
    roles,
    channels,
    users,
    dms,
    closedDms,
    opened,
    created,
    panelChannel,
    transcripts,
    parent,
    addRole,
    join,
    textChannel,
    thread,
  };
}

interface StubRole {
  id: string;
  guild: { id: string };
  name: string;
  position: number;
  mentionable: boolean;
  managed: boolean;
  readonly members: Collection<string, StubMember>;
}

interface StubMember {
  id: string;
  user: { id: string; bot: boolean; username: string };
  guild: { id: string };
  permissions: PermissionsBitField;
  roles: { cache: Collection<string, { id: string }>; highest: { position: number } };
}

export type TicketWorld = ReturnType<typeof ticketWorld>;
export type TextStub = ReturnType<TicketWorld['textChannel']>;
export type Thread = ReturnType<TicketWorld['thread']>;

/** A member's message in a ticket's history. */
export function say(
  world: TicketWorld,
  channel: { history: StubMessage[] },
  userId: string,
  content: string,
  extra: Partial<Omit<StubMessage, 'author' | 'content'>> = {},
): StubMessage {
  const user = world.users.get(userId);
  const message = stubMessage(
    { id: userId, username: user?.username ?? 'someone', bot: user?.bot ?? false },
    content,
    extra,
  );
  channel.history.push(message);
  return message;
}

export const categoryDefaults: CategoryInput = {
  label: 'General help',
  emoji: '🎫',
  description: null,
  mode: 'thread',
  parentId: null,
  welcome: null,
  pingStaff: true,
};

/** A panel in the panel channel with one ticket type staffed by the staff role. */
export function seedPanel(
  db: Db,
  options: {
    panel?: Partial<PanelInput>;
    category?: Partial<CategoryInput>;
    questions?: Partial<QuestionInput>[];
    staffRoleId?: string;
  } = {},
): { panel: TicketPanel; category: TicketCategory } {
  const panel = createTicketPanel(
    db,
    ids.guild,
    ids.admin,
    {
      channelId: ids.panelChannel,
      title: 'Support',
      description: '',
      style: 'buttons',
      ...options.panel,
    },
    1,
  );
  if (panel === 'full') throw new Error('panel limit');
  const category = addTicketCategory(
    db,
    ids.guild,
    panel.id,
    { ...categoryDefaults, ...options.category },
    options.staffRoleId ?? ids.staffRole,
    1,
  );
  if (category === 'full') throw new Error('category limit');
  for (const [index, question] of (options.questions ?? []).entries()) {
    addTicketQuestion(db, ids.guild, category.id, {
      label: `Question ${index + 1}`,
      placeholder: null,
      style: 'paragraph',
      required: true,
      ...question,
    });
  }
  return { panel, category };
}

/** The config log channel; `text()` is everything logged to it. */
export function configLog(client: Client, db: Db) {
  const send = vi.fn(async (_payload: unknown) => ({}));
  client.channels.cache.set(ids.configLog, {
    id: ids.configLog,
    isSendable: () => true,
    send,
  } as never);
  setLogChannel(db, ids.guild, 'config', ids.configLog, 1);
  return { send, text: () => JSON.stringify(send.mock.calls) };
}

/** Fresh shared state for a ticket test: database, logger, activity map and panel syncs. */
export function resetTickets(db: Db) {
  container.db = db;
  container.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
  container.ticketActivity?.clear();
  ticketPanels.reset();
}

export interface Presser {
  userId: string;
  /** The role IDs Discord sends with the interaction's member. */
  roles?: string[];
  /** The member's permissions in the channel (`memberPermissions`). */
  permissions?: bigint;
  /** The interaction ID, which a ticket keeps as its creation ID. */
  id?: string;
  channelId?: string;
}

function presser(
  world: TicketWorld,
  { userId, roles = [], permissions = memberBits, id, channelId }: Presser,
) {
  return {
    id: id ?? snowflake(),
    guildId: ids.guild,
    guild: world.guild,
    channelId: channelId ?? ids.panelChannel,
    user: { id: userId, username: world.users.get(userId)?.username ?? 'someone', bot: false },
    member: { roles },
    memberPermissions: new PermissionsBitField(permissions),
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    isRepliable: () => true,
    reply: vi.fn(async (_payload: unknown) => undefined),
    deferReply: vi.fn(async (_payload?: unknown) => undefined),
    editReply: vi.fn(async (_payload: unknown) => undefined),
    showModal: vi.fn(async (_modal: unknown) => undefined),
  };
}

const notCommand = {
  isChatInputCommand: () => false,
  isContextMenuCommand: () => false,
  isAutocomplete: () => false,
  isAnySelectMenu: () => false,
  isStringSelectMenu: () => false,
  isChannelSelectMenu: () => false,
};

/** A button press on a ticket panel or a ticket's first message. */
export function ticketButton(client: Client, world: TicketWorld, customId: string, who: Presser) {
  return {
    ...presser(world, who),
    ...notCommand,
    client,
    customId,
    isModalSubmit: () => false,
    isMessageComponent: () => true,
    isButton: () => true,
    message: { id: 'm1' },
  };
}

/** A submitted form; a field left out throws, as in discord.js. */
export function ticketModal(
  client: Client,
  world: TicketWorld,
  customId: string,
  values: Record<string, string>,
  who: Presser,
) {
  return {
    ...presser(world, who),
    ...notCommand,
    client,
    customId,
    isModalSubmit: () => true,
    isMessageComponent: () => false,
    isButton: () => false,
    fields: {
      getTextInputValue: (inputId: string) => {
        const value = values[inputId];
        if (value === undefined) throw new Error(`unknown field ${inputId}`);
        return value;
      },
    },
  };
}

/** A slash command used in the ticket server. */
export function ticketCommand(
  client: Client,
  world: TicketWorld,
  command: {
    commandName: string;
    subcommand: string;
    subcommandGroup?: string;
    options?: Record<string, unknown>;
  },
  who: Presser,
) {
  const options = command.options ?? {};
  const option = (name: string) => options[name] ?? null;
  return {
    ...presser(world, who),
    ...notCommand,
    client,
    commandName: command.commandName,
    commandId: '1',
    isChatInputCommand: () => true,
    isModalSubmit: () => false,
    isMessageComponent: () => false,
    isButton: () => false,
    options: {
      getSubcommand: () => command.subcommand,
      getSubcommandGroup: () => command.subcommandGroup ?? null,
      getString: option,
      getInteger: option,
      getBoolean: option,
      getUser: option,
      getChannel: option,
      getRole: option,
      getMember: option,
    },
  };
}

interface Answerable {
  reply: { mock: { calls: unknown[][] } };
  editReply: { mock: { calls: unknown[][] } };
  showModal: { mock: { calls: unknown[][] } };
}

/** Emits an interaction and waits until it was answered: a reply, an edited reply or a form. */
export async function interact<T extends Answerable>(client: Client, interaction: T): Promise<T> {
  client.emit(Events.InteractionCreate, interaction as never);
  await vi.waitFor(
    () => {
      const answered =
        interaction.reply.mock.calls.length +
        interaction.editReply.mock.calls.length +
        interaction.showModal.mock.calls.length;
      if (answered === 0) throw new Error('not answered yet');
    },
    { timeout: 5000 },
  );
  return interaction;
}

/** The first answer an interaction got: its reply, or its edited deferred reply. */
export function answer(interaction: Answerable): unknown {
  return interaction.reply.mock.calls[0]?.[0] ?? interaction.editReply.mock.calls[0]?.[0];
}

/** The text of an interaction's immediate reply, which must be private. */
export function privateText(interaction: Pick<Answerable, 'reply'>): string {
  const reply = interaction.reply.mock.calls[0]?.[0] as { flags?: number } | undefined;
  expect((reply?.flags ?? 0) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
  return cardText(reply);
}
