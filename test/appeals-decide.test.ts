import { container } from '@sapphire/framework';
import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  REST,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import {
  type AppealId,
  acceptAppeal,
  appealHistory,
  attachAppealCard,
  claimAppeal,
  decideAppeal,
  denyAppeal,
  denyAppealButton,
  encodeAppealId,
  getAppeal,
  markAppealsLifted,
  retryAppealCard,
  setAppealsChannel,
} from '../src/features/appeals/index.js';
import type { ModEvent } from '../src/features/logs/events.js';
import { logMod } from '../src/features/logs/send.js';
import { recordCaseEdit } from '../src/features/moderation/case-edits.js';
import {
  auditReason,
  caseByInteraction,
  finishCase,
  listCases,
  reserveCase,
} from '../src/features/moderation/cases.js';
import { moderationRequest } from '../src/features/moderation/rest.js';
import { getTempBan, setTempBan } from '../src/features/moderation/temp-bans.js';
import { testDatabase } from './support/db.js';
import { deferred } from './support/deferred.js';
import { testEnv } from './support/env.js';
import { makeUser } from './support/interaction.js';
import { apiError, makeModWorld, member, modIds } from './support/moderation.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => undefined),
  logConfig: vi.fn(async () => true),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));

const { guildId, actorId, targetId, botId } = modIds;
const otherStaffId: string = '100000000000000007';
const appealsId = '100000000000000010';

let client: ReturnType<typeof createClient>;
let world: ReturnType<typeof makeModWorld>;
let userSend: ReturnType<typeof vi.fn>;
let cardEdit: ReturnType<typeof vi.fn>;
let anyoneCanRead: boolean;
let appealedReason: string;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  vi.mocked(logMod).mockClear();
  world = makeModWorld();
  // A second moderator with Ban Members, below the bot.
  world.members.set(otherStaffId, {
    ...world.actor,
    id: otherStaffId,
    user: makeUser(otherStaffId),
  });
  // Banned, so no longer a member; until a test says otherwise.
  world.members.delete(targetId);
  const everyone = { id: guildId };
  const fetchRoles = vi.fn(async () => new Map([[guildId, everyone]]));
  Object.assign(world.guild.members, { fetchMe: vi.fn(async () => world.bot) });
  const fetchCardChannel = vi.fn(async (_id: string, options?: { force?: boolean }) =>
    options?.force
      ? {
          ...cachedCardChannel(),
          permissionsFor: (who: unknown) =>
            new PermissionsBitField(
              who === world.bot || who === world.guild.members.me
                ? PermissionsBitField.All
                : who === everyone && anyoneCanRead
                  ? PermissionFlagsBits.ViewChannel
                  : 0n,
            ),
        }
      : cachedCardChannel(),
  );
  Object.assign(world.guild, {
    channels: { fetch: fetchCardChannel },
    roles: { everyone: { id: guildId }, fetch: fetchRoles },
  });
  userSend = vi.fn(async () => ({}));
  cardEdit = vi.fn(async () => ({}));
  anyoneCanRead = false;
  setAppealsChannel(container.db, guildId, appealsId, 1);
  const { entry } = reserveCase(container.db, {
    guildId,
    actorId,
    interactionId: 'ban-1',
    targetId,
    action: 'ban',
    reason: 'Spam',
    createdAt: 1,
  });
  finishCase(container.db, guildId, entry.id, 'applied');
  appealedReason = auditReason(entry);
  world.fetchBan.mockImplementation(async () => ({ reason: appealedReason }));
  const pending = claimAppeal(container.db, {
    guildId,
    caseId: 1,
    userId: targetId,
    channelId: appealsId,
    text: 'Please let me back in, sorry.',
    now: 2,
  });
  if (!pending || !attachAppealCard(container.db, pending, 'card-1'))
    throw new Error('Could not set up appeal');
});

afterEach(() => closeDatabase(container.db));

const json = (value: unknown) => JSON.stringify(value);
const modEvents = () => vi.mocked(logMod).mock.calls.map(([, event]) => event as ModEvent);

/** The cached channel still looks private after its permissions change. */
function cachedCardChannel() {
  return {
    id: appealsId,
    guildId,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    isDMBased: () => false,
    permissionsFor: (who: unknown) =>
      new PermissionsBitField(who === world.guild.members.me ? PermissionsBitField.All : 0n),
    messages: { edit: cardEdit },
  };
}

/** A press on the appeal card (or its Deny form) by a staff member. */
function staffInteraction(
  customId: string,
  userId: string = actorId,
  bits = PermissionFlagsBits.BanMembers,
) {
  const interaction = {
    id: `press-${Math.random()}`,
    customId,
    guildId,
    guild: world.guild,
    channelId: appealsId,
    message: { id: 'card-1', author: makeUser(botId, true) },
    user: makeUser(userId),
    memberPermissions: new PermissionsBitField(bits),
    deferred: false,
    replied: false,
    client: {
      user: makeUser(botId, true),
      users: { fetch: vi.fn(async () => ({ send: userSend })) },
      channels: { fetch: vi.fn(async () => cachedCardChannel()) },
    },
    deferUpdate: vi.fn(async () => {
      interaction.deferred = true;
    }),
    deferReply: vi.fn(async (_options: unknown) => {
      interaction.deferred = true;
    }),
    reply: vi.fn(async (_options: unknown) => ({})),
    followUp: vi.fn(async (_options: unknown) => ({})),
    editReply: vi.fn(async (_options: unknown) => ({})),
    showModal: vi.fn(async (_modal: unknown) => ({})),
    fields: { getTextInputValue: () => 'Not convincing <@&1>' },
  };
  return interaction;
}

async function press(
  name: 'appeal-decision' | 'appeal-deny-form',
  kind: 'accept' | 'deny' | 'deny-form',
  userId: string = actorId,
  bits = PermissionFlagsBits.BanMembers,
) {
  const interaction = staffInteraction(encodeAppealId({ kind, guildId, caseId: 1 }), userId, bits);
  const handler = client.stores.get('interaction-handlers').get(name);
  const parsed = await handler?.parse(interaction as never);
  if (!parsed?.isSome()) throw new Error(`${name} did not take the press`);
  // Run through this test's own module graph, where the log sender is mocked: Sapphire loads
  // the handler pieces through Node's import, outside Vitest's mocks.
  const id = parsed.unwrap() as AppealId;
  const db = container.db;
  if (kind === 'accept') await acceptAppeal(interaction as never, db, id);
  else if (kind === 'deny') await denyAppealButton(interaction as never, db, id);
  else await denyAppeal(interaction as never, db, id, interaction.fields.getTextInputValue());
  return interaction;
}

const accept = (userId: string = actorId, bits = PermissionFlagsBits.BanMembers) =>
  press('appeal-decision', 'accept', userId, bits);
const denyForm = (userId: string = actorId) => press('appeal-deny-form', 'deny-form', userId);
const staffReply = (interaction: ReturnType<typeof staffInteraction>) =>
  json(interaction.followUp.mock.calls.at(-1) ?? interaction.reply.mock.calls.at(-1));

describe('Deny and History', () => {
  it('puts the denial reason in the mod log', async () => {
    await denyForm();
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('denied');
    expect(modEvents()).toEqual([
      expect.objectContaining({
        type: 'appeal_decided',
        decision: 'denied',
        reason: 'Not convincing <@&1>',
      }),
    ]);
  });

  it('closes the appeal instead of denying it when the ban was already lifted', async () => {
    world.fetchBan.mockRejectedValue(apiError(RESTJSONErrorCodes.UnknownBan, 404));
    const pressed = await denyForm();
    expect(json(pressed.editReply.mock.calls[0])).toContain('Nothing to deny');
    expect(getAppeal(container.db, guildId, 1)).toMatchObject({
      status: 'accepted',
      decidedBy: null,
      unbanCaseId: null,
    });
    expect(userSend).not.toHaveBeenCalled();
    expect(modEvents()).toEqual([]);
    expect(json(cardEdit.mock.calls.at(-1))).toContain('Closed');
    expect(json((await denyForm(otherStaffId)).editReply.mock.calls[0])).toContain(
      'That appeal is closed: the ban was lifted.',
    );
  });

  it('shows the banned user’s history privately to staff', async () => {
    const id = { kind: 'history', guildId, caseId: 1, userId: targetId } as const;
    const interaction = staffInteraction(encodeAppealId(id));
    const handler = client.stores.get('interaction-handlers').get('appeal-history');
    expect((await handler?.parse(interaction as never))?.isSome()).toBe(true);
    await appealHistory(interaction as never, container.db, id);
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(json(interaction.editReply.mock.calls[0])).toContain('#1');
    world.actor.permissions = new PermissionsBitField(0n);
    const refused = staffInteraction(encodeAppealId(id));
    await appealHistory(refused as never, container.db, id);
    expect(json(refused.editReply.mock.calls[0])).not.toContain('#1');
  });
});

describe('Accept', () => {
  it('unbans once through a reserved case, tells the user and updates the card', async () => {
    setTempBan(container.db, {
      guildId,
      userId: targetId,
      caseId: 1,
      expiresAt: 10 ** 13,
      banReason: null,
    });
    world.unban.mockImplementationOnce(async () => {
      expect(getAppeal(container.db, guildId, 1)).toMatchObject({
        status: 'accepted',
        unbanCaseId: 2,
      });
      expect(caseByInteraction(container.db, guildId, 'appeal:1')?.status).toBe('pending');
    });
    const pressed = await accept();
    expect(pressed.deferUpdate).toHaveBeenCalledOnce();
    expect(world.unban).toHaveBeenCalledOnce();
    expect(world.unban.mock.calls[0]?.[1]).toContain('Tincazz case #2');
    const unban = caseByInteraction(container.db, guildId, 'appeal:1');
    expect(unban).toMatchObject({
      id: 2,
      action: 'unban',
      actorId,
      targetId,
      status: 'applied',
      relatedCaseId: 1,
    });
    expect(getTempBan(container.db, guildId, targetId)).toBeUndefined();
    expect(getAppeal(container.db, guildId, 1)).toMatchObject({
      status: 'accepted',
      decidedBy: actorId,
      unbanCaseId: 2,
      userNotified: true,
    });
    expect(json(userSend.mock.calls[0])).toContain('Your appeal was accepted');
    const card = json(cardEdit.mock.calls.at(-1));
    expect(card).toContain('Accepted by <@');
    expect(card).toContain('Unbanned in case #2');
    expect(card).not.toContain('ap:a:');
    // One mod log line: the unban's case card, naming the appeal.
    expect(modEvents()).toEqual([
      expect.objectContaining({ type: 'case', detail: { kind: 'appeal', banCaseId: 1 } }),
    ]);
    expect(staffReply(pressed)).toContain('Unbanned');
    expect(pressed.followUp.mock.calls[0]?.[0]).toMatchObject({
      flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    });
  });

  it('never unbans twice: a second press finds it decided', async () => {
    await accept();
    const again = await accept(otherStaffId);
    expect(staffReply(again)).toContain('already accepted by <@');
    expect(staffReply(again)).toContain('Unbanned in case #2');
    expect(cardEdit).toHaveBeenCalledTimes(2);
    expect(userSend).toHaveBeenCalledOnce();
    expect(logMod).toHaveBeenCalledOnce();
    expect(world.unban).toHaveBeenCalledOnce();
    expect(listCases(container.db, guildId, targetId)).toHaveLength(2);
  });

  it('lets only one of Accept and Deny win when they race', async () => {
    const [accepted, denied] = await Promise.all([accept(), denyForm(otherStaffId)]);
    const status = getAppeal(container.db, guildId, 1)?.status;
    expect(['accepted', 'denied']).toContain(status);
    expect(world.unban.mock.calls.length).toBe(status === 'accepted' ? 1 : 0);
    const loser =
      status === 'accepted' ? json(denied.editReply.mock.calls[0]) : staffReply(accepted);
    expect(loser).toContain('already');
  });

  it('needs Ban Members, checked on a fresh member, and refuses quarantined staff', async () => {
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    const noBan = await accept();
    expect(staffReply(noBan)).toContain('Ban Members');
    expect(noBan.editReply).not.toHaveBeenCalled();
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.BanMembers);
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
    expect(staffReply(await accept())).toContain('quarantine');
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('open');
    expect(world.unban).not.toHaveBeenCalled();
    expect(cardEdit).not.toHaveBeenCalled();
  });

  it("still matches Discord's ban after its reason was edited, and shows staff the new one", async () => {
    recordCaseEdit(container.db, {
      guildId,
      caseId: 1,
      actorId,
      reason: 'Ban evasion',
      createdAt: 3,
    });
    await accept();
    expect(world.unban).toHaveBeenCalledOnce();
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('accepted');
    const card = json(cardEdit.mock.calls.at(-1));
    expect(card).toContain('**Ban reason:** Ban evasion');
    expect(card).toContain('Edited by staff since the ban');
    // The user is only ever told what the ban DM said.
    expect(json(userSend.mock.calls)).not.toContain('Ban evasion');
  });

  it('leaves the appeal open when the bot cannot unban', async () => {
    world.bot.permissions = new PermissionsBitField(0n);
    expect(staffReply(await accept())).toContain('Ban Members');
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('open');
    expect(world.unban).not.toHaveBeenCalled();
  });

  it('accepts a ban already lifted without undoing anything, with one log line', async () => {
    world.fetchBan.mockRejectedValue(apiError(RESTJSONErrorCodes.UnknownBan, 404));
    const pressed = await accept();
    expect(world.unban).not.toHaveBeenCalled();
    expect(getAppeal(container.db, guildId, 1)).toMatchObject({
      status: 'accepted',
      unbanCaseId: null,
    });
    expect(staffReply(pressed)).toContain('already lifted');
    expect(staffReply(await accept(otherStaffId))).toContain('already lifted');
    expect(userSend).toHaveBeenCalledOnce();
    expect(modEvents()).toEqual([
      expect.objectContaining({ type: 'appeal_decided', decision: 'accepted', banCaseId: 1 }),
    ]);
  });

  it('accepts an externally lifted ban after the user rejoins without needing an unban write', async () => {
    world.members.set(targetId, member(targetId, 12));
    world.bot.permissions = new PermissionsBitField(0n);
    world.fetchBan.mockRejectedValue(apiError(RESTJSONErrorCodes.UnknownBan, 404));

    expect(staffReply(await accept())).toContain('already lifted');
    expect(getAppeal(container.db, guildId, 1)).toMatchObject({
      status: 'accepted',
      unbanCaseId: null,
      userNotified: true,
    });
    expect(world.unban).not.toHaveBeenCalled();
  });

  it('accepts a confirmed old lift without inspecting or removing a newer ban', async () => {
    for (const [action, id] of [
      ['unban', 'u'],
      ['ban', 'b'],
    ] as const) {
      const { entry } = reserveCase(container.db, {
        guildId,
        actorId,
        interactionId: id,
        targetId,
        action,
        reason: 'x',
        createdAt: 3,
      });
      finishCase(container.db, guildId, entry.id, 'applied');
    }
    world.bot.permissions = new PermissionsBitField(0n);
    expect(staffReply(await accept())).toContain('already lifted');
    expect(world.unban).not.toHaveBeenCalled();
    expect(world.fetchBan).not.toHaveBeenCalled();
    expect(json(userSend.mock.calls)).not.toContain('no longer banned');
  });

  it('adopts a delivered card when its receipt was lost, even after appeals turn off', async () => {
    const saved = getAppeal(container.db, guildId, 1);
    if (!saved) throw new Error('Missing test appeal');
    const pending = retryAppealCard(container.db, saved, appealsId, 20);
    if (!pending?.publishToken) throw new Error('No pending publication');
    setAppealsChannel(container.db, guildId, undefined, 21);
    const id = { kind: 'accept' as const, guildId, caseId: 1, publishToken: pending.publishToken };
    const source = staffInteraction(encodeAppealId(id));
    source.message.id = 'delivered';
    source.message.author = makeUser(otherStaffId);
    await acceptAppeal(source as never, container.db, id);
    expect(getAppeal(container.db, guildId, 1)?.messageId).toBeNull();
    source.message.author = makeUser(botId, true);
    const stale = { ...id, publishToken: saved.publishToken ?? undefined };
    await acceptAppeal(source as never, container.db, stale);
    expect(getAppeal(container.db, guildId, 1)?.messageId).toBeNull();
    await acceptAppeal(source as never, container.db, id);
    expect(getAppeal(container.db, guildId, 1)).toMatchObject({
      messageId: 'delivered',
      status: 'accepted',
    });
    expect(world.unban).toHaveBeenCalledOnce();
  });

  it('binds a delivered card to an appeal its lift closed, and shows it closed', async () => {
    const saved = getAppeal(container.db, guildId, 1);
    if (!saved) throw new Error('Missing test appeal');
    const pending = retryAppealCard(container.db, saved, appealsId, 20);
    if (!pending?.publishToken) throw new Error('No pending publication');
    expect(markAppealsLifted(container.db, guildId, targetId, { now: 21 })).toHaveLength(1);
    const id = { kind: 'accept' as const, guildId, caseId: 1, publishToken: pending.publishToken };
    const source = staffInteraction(encodeAppealId(id));
    source.message.id = 'delivered';
    await acceptAppeal(source as never, container.db, id);
    expect(getAppeal(container.db, guildId, 1)).toMatchObject({
      messageId: 'delivered',
      status: 'accepted',
      decidedBy: null,
    });
    expect(staffReply(source)).toContain('That appeal is closed');
    expect(cardEdit.mock.calls.at(-1)?.[0]).toBe('delivered');
    expect(json(cardEdit.mock.calls.at(-1))).toContain('Closed');
    expect(world.unban).not.toHaveBeenCalled();
  });

  it('leaves a replacement Discord ban in place even without a later Tincazz case', async () => {
    world.fetchBan.mockResolvedValueOnce({ reason: 'Another moderator replaced it' });
    expect(staffReply(await accept())).toContain("doesn't match the original ban");
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('open');
    expect(world.unban).not.toHaveBeenCalled();
    expect(userSend).not.toHaveBeenCalled();
  });

  it('leaves a replacement ban in place when it arrives during the unban checks', async () => {
    world.fetchBan
      .mockResolvedValueOnce({ reason: appealedReason })
      .mockResolvedValueOnce({ reason: 'Ban replaced during member checks' });
    expect(staffReply(await accept())).toContain("doesn't match the original ban");
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('open');
    expect(world.unban).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'rechecks that staff are still in the guild after the last ban lookup (already lifted: %s)',
    async (lifted) => {
      const leaveDuringRead = async () => {
        world.members.delete(actorId);
        if (lifted) throw apiError(RESTJSONErrorCodes.UnknownBan, 404);
        return { reason: appealedReason };
      };
      if (!lifted) world.fetchBan.mockResolvedValueOnce({ reason: appealedReason });
      world.fetchBan.mockImplementationOnce(leaveDuringRead);

      expect(staffReply(await accept())).toContain("couldn't check your server permissions");
      expect(getAppeal(container.db, guildId, 1)?.status).toBe('open');
      expect(caseByInteraction(container.db, guildId, 'appeal:1')).toBeUndefined();
      expect(world.unban).not.toHaveBeenCalled();
      expect(userSend).not.toHaveBeenCalled();
    },
  );

  it.each(['actor left', 'ban changed', 'rate limited'] as const)(
    'records no unban when the queued request is unsafe (%s)',
    async (change) => {
      const bans = new Map([[targetId, { reason: appealedReason }]]);
      Object.assign(world.guild, { available: true });
      Object.assign(world.guild.bans, { cache: bans });
      Object.assign(world.guild.members, { cache: world.members });
      const transport = vi.fn(async () => new Response(null, { status: 429 }));
      const rest = new REST({ makeRequest: moderationRequest(transport) }).setToken('test');
      world.unban.mockImplementationOnce(async (id, reason) => {
        if (change === 'actor left') world.members.delete(actorId);
        if (change === 'ban changed') bans.set(targetId, { reason: 'A replacement ban' });
        await rest.delete(Routes.guildBan(guildId, id), { reason });
      });

      const pressed = await accept();
      expect(transport).toHaveBeenCalledTimes(change === 'rate limited' ? 1 : 0);
      expect(caseByInteraction(container.db, guildId, 'appeal:1')?.status).toBe('failed');
      expect(staffReply(pressed)).not.toContain('Unbanned');
      expect(userSend).not.toHaveBeenCalled();
    },
  );

  it('refuses if anti-nuke quarantines the moderator while Discord checks the ban', async () => {
    world.fetchBan.mockImplementationOnce(async () => {
      beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
      return { reason: 'unchanged' };
    });
    expect(staffReply(await accept())).toContain('quarantine');
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('open');
    expect(world.unban).not.toHaveBeenCalled();
  });

  it('cannot decide the replacement card from a press on the original during the ban lookup', async () => {
    const old = getAppeal(container.db, guildId, 1);
    if (!old) throw new Error('Missing test appeal');
    world.fetchBan.mockResolvedValueOnce({ reason: appealedReason });
    world.fetchBan.mockImplementationOnce(async () => {
      const pending = retryAppealCard(container.db, old, appealsId, 3);
      if (!pending || !attachAppealCard(container.db, pending, 'replacement'))
        throw new Error('Could not replace appeal card');
      return { reason: appealedReason };
    });
    expect(staffReply(await accept())).toContain("doesn't exist anymore");
    expect(getAppeal(container.db, guildId, 1)).toMatchObject({
      messageId: 'replacement',
      status: 'open',
    });
    expect(world.unban).not.toHaveBeenCalled();
  });

  it('leaves the appeal open if the acceptance and reservation cannot be saved together', async () => {
    container.db.$client.exec(`
      CREATE TRIGGER refuse_decision BEFORE UPDATE ON moderation_appeals
      BEGIN SELECT RAISE(ABORT, 'test rejects decision'); END;
    `);
    expect(staffReply(await accept())).toContain("couldn't record the case");
    expect(caseByInteraction(container.db, guildId, 'appeal:1')).toBeUndefined();
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('open');
    expect(world.unban).not.toHaveBeenCalled();
  });

  it('does not let a staff member decide from a different card', async () => {
    const source = staffInteraction(encodeAppealId({ kind: 'accept', guildId, caseId: 1 }));
    source.message.id = 'orphan';
    await acceptAppeal(source as never, container.db, { kind: 'accept', guildId, caseId: 1 });
    expect(staffReply(source)).toContain("doesn't exist anymore");
    expect(world.unban).not.toHaveBeenCalled();
  });

  it('logs a refusal without claiming the appeal unbanned the user', async () => {
    world.unban.mockRejectedValueOnce(apiError(RESTJSONErrorCodes.MissingPermissions, 403));
    await accept();
    expect(userSend).not.toHaveBeenCalled();
    expect(modEvents()).toEqual([
      expect.objectContaining({
        type: 'case',
        detail: { kind: 'appeal', banCaseId: 1 },
        entry: expect.objectContaining({ status: 'failed' }),
      }),
    ]);
  });

  it('does not tell the user about an unban Discord did not confirm, and says so on the card', async () => {
    world.unban.mockRejectedValue(new Error('socket hang up'));
    const pressed = await accept();
    expect(world.unban).toHaveBeenCalledOnce();
    expect(caseByInteraction(container.db, guildId, 'appeal:1')?.status).toBe('unknown');
    expect(userSend).not.toHaveBeenCalled();
    expect(json(cardEdit.mock.calls.at(-1))).toContain("didn't confirm the unban");
    expect(staffReply(pressed)).toContain('unconfirmed');
    await accept();
    expect(world.unban).toHaveBeenCalledOnce();
  });
});

describe('pressing a stale appeal card', () => {
  it.each([
    ['pending', 'No result is recorded for the unban'],
    ['unknown', "Discord didn't confirm the unban"],
    ['failed', 'Discord refused the unban'],
  ] as const)('shows the stored %s unban without replaying it', async (status, outcome) => {
    const db = container.db;
    const { entry: unban } = reserveCase(db, {
      guildId,
      actorId,
      interactionId: 'appeal:1',
      targetId,
      action: 'unban',
      reason: 'Appeal accepted',
      relatedCaseId: 1,
      createdAt: 3,
    });
    decideAppeal(db, guildId, 1, {
      status: 'accepted',
      actorId,
      unbanCaseId: unban.id,
      now: 3,
    });
    if (status !== 'pending') finishCase(db, guildId, unban.id, status);

    const accepted = await accept(otherStaffId);
    const denied = await press('appeal-decision', 'deny', otherStaffId);
    const form = await denyForm(otherStaffId);
    expect(denied.showModal).not.toHaveBeenCalled();
    for (const reply of [
      staffReply(accepted),
      staffReply(denied),
      json(form.editReply.mock.calls[0]),
    ]) {
      expect(reply).toContain('already accepted');
      expect(reply).toContain(outcome);
      if (status !== 'failed') expect(reply).toContain('audit log');
    }
    const card = json(cardEdit.mock.calls.at(-1));
    expect(card).toContain('Accepted by');
    expect(card).toContain(outcome);
    for (const kind of ['a', 'd']) {
      if (status === 'pending') expect(card).toContain(`ap:${kind}:`);
      else expect(card).not.toContain(`ap:${kind}:`);
    }
    expect(world.fetchBan).not.toHaveBeenCalled();
    expect(world.unban).not.toHaveBeenCalled();
    expect(userSend).not.toHaveBeenCalled();
    expect(logMod).not.toHaveBeenCalled();
  });

  it('leaves controls usable if the final edit fails after a pending refresh', async () => {
    const post = deferred<undefined>();
    world.unban.mockReturnValueOnce(post.promise);
    const accepted = accept();
    await vi.waitFor(() => expect(world.unban).toHaveBeenCalledOnce());

    const pending = await accept(otherStaffId);
    expect(staffReply(pending)).toContain('No result is recorded for the unban');
    expect(json(cardEdit.mock.calls.at(-1))).toContain('ap:a:');
    expect(userSend).not.toHaveBeenCalled();

    cardEdit.mockRejectedValueOnce(new Error('Could not edit final card'));
    post.resolve(undefined);
    await accepted;
    expect(caseByInteraction(container.db, guildId, 'appeal:1')?.status).toBe('applied');

    expect(staffReply(await accept(otherStaffId))).toContain('Unbanned in case #2');
    const recovered = json(cardEdit.mock.calls.at(-1));
    expect(recovered).toContain('Unbanned in case #2');
    expect(recovered).not.toContain('ap:a:');
    expect(world.unban).toHaveBeenCalledOnce();
  });

  it('does not show the decision or edit the card for staff who lost Ban Members', async () => {
    decideAppeal(container.db, guildId, 1, { status: 'denied', actorId, now: 3 });
    world.actor.permissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
    const denied = await press('appeal-decision', 'deny');
    expect(denied.showModal).not.toHaveBeenCalled();
    expect(staffReply(denied)).toContain('Ban Members');
    expect(staffReply(denied)).not.toContain('already denied');
    expect(cardEdit).not.toHaveBeenCalled();
  });
});

describe('Deny', () => {
  it('opens the reason form for staff with Ban Members only', async () => {
    const opened = await press('appeal-decision', 'deny');
    expect(json(opened.showModal.mock.calls[0])).toContain(
      encodeAppealId({ kind: 'deny-form', guildId, caseId: 1 }),
    );
    const refused = await press('appeal-decision', 'deny', otherStaffId, 0n);
    expect(refused.showModal).not.toHaveBeenCalled();
    expect(staffReply(refused)).toContain('Ban Members');
  });

  it('denies with the reason, tells the user and logs one line', async () => {
    const pressed = await denyForm();
    expect(pressed.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(getAppeal(container.db, guildId, 1)).toMatchObject({
      status: 'denied',
      decidedBy: actorId,
      decisionReason: 'Not convincing <@&1>',
      userNotified: true,
    });
    const dm = json(userSend.mock.calls[0]);
    expect(dm).toContain('was denied');
    expect(dm).toContain('Not convincing \\\\<@&1>');
    expect(json(cardEdit.mock.calls.at(-1))).toContain('Denied by <@');
    expect(world.unban).not.toHaveBeenCalled();
    expect(modEvents()).toEqual([
      expect.objectContaining({ type: 'appeal_decided', decision: 'denied', notified: true }),
    ]);
    expect(json(pressed.editReply.mock.calls[0])).toContain('Denied the appeal of case #1');
  });

  it('does not publish a denial reason after the appeals channel becomes public', async () => {
    // Only the fresh channel and role reads reflect this change.
    anyoneCanRead = true;
    await denyForm();
    expect(cardEdit).not.toHaveBeenCalled();
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('denied');
    const stale = await press('appeal-decision', 'deny', otherStaffId);
    expect(staffReply(stale)).toContain('already denied');
    expect(staffReply(stale)).not.toContain('Not convincing');
    expect(stale.showModal).not.toHaveBeenCalled();
    expect(cardEdit).not.toHaveBeenCalled();
    expect(userSend).toHaveBeenCalledOnce();
    expect(logMod).toHaveBeenCalledOnce();
  });

  it("says when the user couldn't be told", async () => {
    userSend.mockRejectedValue(apiError(RESTJSONErrorCodes.CannotSendMessagesToThisUser, 403));
    const pressed = await denyForm();
    expect(getAppeal(container.db, guildId, 1)?.userNotified).toBe(false);
    expect(json(cardEdit.mock.calls.at(-1))).toContain("couldn't DM the user");
    expect(json(pressed.editReply.mock.calls[0])).toContain("couldn't DM them");
  });

  it('refuses quarantined staff at the form too', async () => {
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
    const pressed = await denyForm();
    expect(json(pressed.editReply.mock.calls[0])).toContain('quarantine');
    expect(getAppeal(container.db, guildId, 1)?.status).toBe('open');
  });
});

it('ignores appeal buttons that name another server', async () => {
  const interaction = staffInteraction(
    encodeAppealId({ kind: 'accept', guildId: '100000000000000099', caseId: 1 }),
  );
  const handler = client.stores.get('interaction-handlers').get('appeal-decision');
  expect((await handler?.parse(interaction as never))?.isNone()).toBe(true);
});
