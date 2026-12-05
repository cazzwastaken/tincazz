import { container } from '@sapphire/framework';
import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import type { ModCommand } from '../src/commands/admin/mod.js';
import { closeDatabase, openDatabase } from '../src/db/index.js';
import {
  appealLimits,
  appealReplies,
  claimAppeal,
  encodeAppealId,
  getAppeal,
  setAppealsChannel,
} from '../src/features/appeals/index.js';
import { auditReason, getCase } from '../src/features/moderation/cases.js';
import { setEscalationRule } from '../src/features/moderation/escalation-rules.js';
import { setModerationDmDefaults } from '../src/features/settings/store.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';
import { apiError, makeModWorld, modIds } from './support/moderation.js';

const { guildId, actorId, targetId, botId } = modIds;
const appealsId = '100000000000000010';
const day = 86_400_000;

let client: ReturnType<typeof createClient>;
let command: ModCommand;
let world: ReturnType<typeof makeModWorld>;
let nextInteraction = 0;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
  command = client.stores.get('commands').get('mod') as ModCommand;
});

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  world = makeModWorld();
});

afterEach(() => {
  client.guilds.cache.delete(guildId);
  closeDatabase(container.db);
});

async function mod(action: string, options: Record<string, unknown>) {
  const interaction = {
    ...makeChatInput(client, {
      commandName: 'mod',
      subcommand: action,
      userId: actorId,
      guild: world.guild,
      guildId,
      options,
    }),
    id: String(++nextInteraction),
    client: { user: makeUser(botId, true) },
  };
  await command.chatInputRun(interaction as never);
  return interaction.editReply.mock.calls[0]?.[0].content as string;
}

const user = makeUser(targetId);
const dms = () => world.target.send.mock.calls.map(([message]) => JSON.stringify(message));
const appealButton = (caseId: number) => encodeAppealId({ kind: 'open', guildId, caseId });

describe('ban DMs with appeals on', () => {
  beforeEach(() => {
    setModerationDmDefaults(container.db, guildId, { notify: false }, 1);
  });

  it('carry an Appeal button, and are sent even when the server default is off', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    expect(await mod('ban', { user, reason: 'Spam' })).toContain('DM sent.');
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).toContain(appealButton(1));
    expect(dms()[0]).toContain('Appeal');
  });

  it('carry the button on a timed ban too', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    await mod('ban', { user, reason: 'Spam', duration: '7d' });
    expect(dms()[0]).toContain(appealButton(1));
  });

  it('are not sent when staff pass notify:false', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    await mod('ban', { user, reason: 'Spam', notify: false });
    expect(dms()).toEqual([]);
  });

  it('follow the server default and have no button while appeals are off', async () => {
    await mod('ban', { user, reason: 'Spam' });
    expect(dms()).toEqual([]);
    setModerationDmDefaults(container.db, guildId, { notify: true }, 1);
    world = makeModWorld();
    await mod('ban', { user, reason: 'Spam' });
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).not.toContain('ap:o:');
  });

  it('never add the button to other actions', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    setModerationDmDefaults(container.db, guildId, { notify: true }, 1);
    await mod('kick', { user, reason: 'Spam' });
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).not.toContain('ap:o:');
  });

  it('come with an escalation ban, for the ban case, unless the warning said notify:false', async () => {
    setAppealsChannel(container.db, guildId, appealsId, 1);
    setEscalationRule(container.db, guildId, { warnings: 1, action: 'ban', durationMs: day }, 1);
    await mod('warn', { user, reason: 'Spam' });
    expect(getCase(container.db, guildId, 2)).toMatchObject({ action: 'ban' });
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).toContain(appealButton(2));
    expect(dms()[0]).toContain('cases #1 and #2');

    container.db = openDatabase(':memory:');
    world = makeModWorld();
    setModerationDmDefaults(container.db, guildId, { notify: false }, 1);
    setAppealsChannel(container.db, guildId, appealsId, 1);
    setEscalationRule(container.db, guildId, { warnings: 1, action: 'ban', durationMs: null }, 1);
    await mod('warn', { user, reason: 'Spam', notify: false });
    expect(getCase(container.db, guildId, 2)).toMatchObject({ action: 'ban' });
    expect(dms()).toEqual([]);
  });
});

/** The server as the DM handlers see it, with a staff-only appeals channel. */
function appealsWorld({ everyoneCanView = false } = {}) {
  const everyone = { id: guildId };
  const send = vi.fn(async (_message: unknown) => ({ id: 'card-1' }));
  const channel = {
    id: appealsId,
    type: ChannelType.GuildText,
    permissionsFor: (who: unknown) =>
      who === everyone
        ? new PermissionsBitField(everyoneCanView ? PermissionFlagsBits.ViewChannel : 0n)
        : new PermissionsBitField(PermissionsBitField.All),
    send,
  };
  Object.assign(world.guild, {
    channels: { cache: new Map([[appealsId, channel]]) },
    roles: { everyone },
  });
  // Banned unless a test says otherwise.
  const entry = getCase(container.db, guildId, 1);
  world.fetchBan.mockImplementation(async () => ({ reason: entry ? auditReason(entry) : null }));
  client.guilds.cache.set(guildId, world.guild as never);
  setAppealsChannel(container.db, guildId, appealsId, 1);
  return { channel, send };
}

const text = 'I am sorry, I will not spam again. Please let me back in.';

async function banned() {
  setAppealsChannel(container.db, guildId, appealsId, 1);
  await mod('ban', { user, reason: 'Spam <@1> **bold**' });
  return 1;
}

/** Presses a DM handler as `userId`, in a DM unless `inGuild`. */
async function press(
  name: 'appeal-open' | 'appeal-form',
  customId: string,
  userId: string = targetId,
) {
  const handler = client.stores.get('interaction-handlers').get(name);
  const interaction = {
    customId,
    guildId: null,
    guild: null,
    user: makeUser(userId),
    reply: vi.fn(async (_options: unknown) => ({})),
    deferReply: vi.fn(async (_options: unknown) => ({})),
    editReply: vi.fn(async (_options: unknown) => ({})),
    showModal: vi.fn(async (_modal: unknown) => ({})),
    fields: { getTextInputValue: () => text },
  };
  const parsed = await handler?.parse(interaction as never);
  if (!parsed?.isSome()) throw new Error(`${name} did not take ${customId}`);
  await handler?.run(interaction as never, parsed.unwrap());
  return interaction;
}

const json = (value: unknown) => JSON.stringify(value);

describe('the Appeal button', () => {
  it('opens the form for the banned user only', async () => {
    const caseId = await banned();
    appealsWorld();
    const id = encodeAppealId({ kind: 'open', guildId, caseId });
    const opened = await press('appeal-open', id);
    expect(opened.showModal).toHaveBeenCalledOnce();
    expect(json(opened.showModal.mock.calls[0])).toContain(
      encodeAppealId({ kind: 'form', guildId, caseId }),
    );
    const stranger = await press('appeal-open', id, actorId);
    expect(stranger.showModal).not.toHaveBeenCalled();
    expect(json(stranger.reply.mock.calls[0])).toContain(appealReplies.notYours);
  });

  it('refuses once appeals are off, the bot left, or the user already appealed', async () => {
    const caseId = await banned();
    const id = encodeAppealId({ kind: 'open', guildId, caseId });
    expect(json((await press('appeal-open', id)).reply.mock.calls[0])).toContain(
      appealReplies.serverGone,
    );
    appealsWorld();
    claimAppeal(container.db, { guildId, caseId, userId: targetId, text, now: Date.now() }, 1);
    expect(json((await press('appeal-open', id)).reply.mock.calls[0])).toContain(
      appealReplies.already,
    );
    setAppealsChannel(container.db, guildId, undefined, 1);
    expect(json((await press('appeal-open', id)).reply.mock.calls[0])).toContain(appealReplies.off);
  });
});

describe('the appeal form', () => {
  it('posts the appeal for staff, safely, with Accept and Deny, once', async () => {
    const caseId = await banned();
    const { send } = appealsWorld();
    const id = encodeAppealId({ kind: 'form', guildId, caseId });
    const sent = await press('appeal-form', id);
    expect(sent.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(json(sent.editReply.mock.calls[0])).toContain(appealReplies.sent);
    expect(send).toHaveBeenCalledOnce();
    const card = json(send.mock.calls[0]);
    expect(card).toContain('Ban appeal · case #1');
    expect(card).toContain('Please let me back in');
    // The ban reason is staff text: no mention or Markdown renders.
    expect(card).toContain('‹@1>');
    expect(card).toContain('\\\\*\\\\*bold\\\\*\\\\*');
    expect(card).toContain('"allowedMentions":{"parse":[]}');
    expect(card).toContain(encodeAppealId({ kind: 'accept', guildId, caseId }));
    expect(card).toContain(encodeAppealId({ kind: 'deny', guildId, caseId }));
    expect(getAppeal(container.db, guildId, caseId)).toMatchObject({
      status: 'open',
      messageId: 'card-1',
      channelId: appealsId,
    });
    const again = await press('appeal-form', id);
    expect(json(again.editReply.mock.calls[0])).toContain(appealReplies.already);
    expect(send).toHaveBeenCalledOnce();
  });

  it('checks the ban over REST and refuses a lifted or unreadable one', async () => {
    const caseId = await banned();
    appealsWorld();
    const id = encodeAppealId({ kind: 'form', guildId, caseId });
    world.fetchBan.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.UnknownBan, 404));
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.notBanned,
    );
    world.fetchBan.mockRejectedValueOnce(new Error('timeout'));
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.banUnknown,
    );
    world.fetchBan.mockResolvedValueOnce({ reason: 'Replaced directly in Discord' });
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.banReplaced,
    );
    expect(getAppeal(container.db, guildId, caseId)).toBeUndefined();
  });

  it('never posts into a channel everyone can read, and keeps nothing when posting fails', async () => {
    const caseId = await banned();
    const id = encodeAppealId({ kind: 'form', guildId, caseId });
    const open = appealsWorld({ everyoneCanView: true });
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.postFailed,
    );
    expect(open.send).not.toHaveBeenCalled();
    const { send } = appealsWorld();
    send.mockRejectedValueOnce(new Error('Missing Access'));
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.postFailed,
    );
    expect(getAppeal(container.db, guildId, caseId)).toBeUndefined();
    // The user can try again.
    expect(json((await press('appeal-form', id)).editReply.mock.calls[0])).toContain(
      appealReplies.sent,
    );
  });

  it('refuses an appeal too short to read', async () => {
    const caseId = await banned();
    appealsWorld();
    const handler = client.stores.get('interaction-handlers').get('appeal-form');
    const interaction = {
      customId: encodeAppealId({ kind: 'form', guildId, caseId }),
      guildId: null,
      guild: null,
      user: makeUser(targetId),
      deferReply: vi.fn(async () => ({})),
      editReply: vi.fn(async (_options: unknown) => ({})),
      fields: { getTextInputValue: () => ` ${'​'.repeat(50)} pls ` },
    };
    const parsed = await handler?.parse(interaction as never);
    await handler?.run(interaction as never, parsed?.unwrap());
    expect(json(interaction.editReply.mock.calls[0])).toContain(`${appealLimits.textMin}`);
    expect(getAppeal(container.db, guildId, caseId)).toBeUndefined();
  });
});
