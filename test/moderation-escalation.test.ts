import { EventEmitter, once } from 'node:events';
import { container } from '@sapphire/framework';
import Database from 'better-sqlite3';
import { MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { userText } from '../src/features/moderation/case-views.js';
import { countActiveWarnings, getCase, listCases } from '../src/features/moderation/cases.js';
import {
  type EscalationRule,
  setEscalationRule,
} from '../src/features/moderation/escalation-rules.js';
import { logRecoveredCases, recoverPendingCases } from '../src/features/moderation/recovery.js';
import { getTempBan } from '../src/features/moderation/temp-bans.js';
import { setLogChannel, setModerationDmDefaults } from '../src/features/settings/store.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';
import { apiError, makeModWorld, member, moderationCommand, modIds } from './support/moderation.js';

const { guildId, actorId, targetId, botId } = modIds;
const absentId = '100000000000000006';
const secondStaffId = '100000000000000007';
const logChannelId = '100000000000000008';
const day = 86_400_000;
const { BanMembers, KickMembers, ManageMessages, ModerateMembers } = PermissionFlagsBits;

let client: ReturnType<typeof createClient>;
let world: ReturnType<typeof makeModWorld>;
let nextInteraction = 0;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  world = makeModWorld();
  logSend = vi.fn(async (_message: unknown) => undefined);
  client.channels.cache.set(logChannelId, { isSendable: () => true, send: logSend } as never);
  setLogChannel(container.db, guildId, 'mod', logChannelId, 1);
});

afterEach(() => {
  client.channels.cache.delete(logChannelId);
  closeDatabase(container.db);
});

let logSend: ReturnType<typeof vi.fn<(message: unknown) => Promise<undefined>>>;

/** The mod log cards posted so far, as JSON, once `count` of them have arrived. */
async function modCards(count: number): Promise<string[]> {
  await vi.waitFor(() => expect(logSend).toHaveBeenCalledTimes(count));
  return logSend.mock.calls.map(([message]) => JSON.stringify(message));
}

function rule(warnings: number, action: EscalationRule['action'], durationMs: number | null) {
  setEscalationRule(container.db, guildId, { warnings, action, durationMs }, 1);
}

async function run(
  action: string,
  options: Record<string, unknown>,
  { interactionId = String(++nextInteraction), caller = actorId } = {},
): Promise<string> {
  const interaction = {
    ...makeChatInput(client, {
      commandName: action,
      userId: caller,
      guild: world.guild,
      guildId,
      options,
    }),
    id: interactionId,
    client: { user: makeUser(botId, true) },
  };
  await moderationCommand(client, action).chatInputRun(interaction as never);
  expect(interaction.deferReply).toHaveBeenCalledExactlyOnceWith({ flags: MessageFlags.Ephemeral });
  return cardText(interaction.editReply.mock.calls[0]?.[0]);
}

const user = makeUser(targetId);
const warn = (reason = 'Spam', extras: Record<string, unknown> = {}, opts = {}) =>
  run('warn', { user, reason, ...extras }, opts);
const cases = () => listCases(container.db, guildId, targetId).reverse();
const dms = () => world.target.send.mock.calls.map(([message]) => cardText(message));

describe('warning escalation', () => {
  it('counts every active warning, past the history page size', () => {
    for (let i = 0; i < 12; i++) {
      container.db.$client
        .prepare(
          `INSERT INTO moderation_cases (guild_id, id, interaction_id, actor_id, target_id, action, reason, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'warn', 'x', 'applied', 1)`,
        )
        .run(guildId, i + 1, `w${i}`, actorId, targetId);
    }
    expect(countActiveWarnings(container.db, guildId, targetId)).toBe(12);
  });

  it('fires when a new warning makes the active count exactly N, linked to the warning', async () => {
    rule(3, 'timeout', day);
    await warn('one', { notify: false });
    await warn('two', { notify: false });
    expect(world.target.disableCommunicationUntil).not.toHaveBeenCalled();

    const reply = await warn('three', {}, { interactionId: 'third' });
    expect(reply).toContain(`Case #3: Warned ${userText(targetId)}.`);
    expect(reply).toContain('3 active warnings');
    expect(reply).toContain('the escalation rule applied');
    expect(reply).toContain(`Case #4: Timed out ${userText(targetId)}.`);
    expect(reply).toContain('DM sent.');
    expect(world.target.disableCommunicationUntil).toHaveBeenCalledOnce();
    const escalation = getCase(container.db, guildId, 4);
    expect(escalation).toMatchObject({
      action: 'timeout',
      status: 'applied',
      relatedCaseId: 3,
      interactionId: 'escalate:third',
      actorId,
    });
    expect(escalation?.expiresAt).toBe((escalation?.createdAt ?? 0) + day);

    expect(await run('case', { id: 3 })).toContain('**Escalated to:** case #4 (applied)');
    const shown = await run('case', { id: 4 });
    expect(shown).toContain('**Related case:** #3');
    expect(shown).toContain('**Automatic:** triggered by a warning escalation rule');

    // A fourth warning passes the count: nothing more happens.
    await warn('four', { notify: false });
    expect(world.target.disableCommunicationUntil).toHaveBeenCalledOnce();
    expect(cases().map((c) => c.action)).toEqual(['warn', 'warn', 'warn', 'timeout', 'warn']);
  });

  it('fires again when a revoked warning brings the count back to N', async () => {
    rule(2, 'timeout', day);
    await warn('one', { notify: false });
    await warn('two', { notify: false });
    expect(world.target.disableCommunicationUntil).toHaveBeenCalledOnce();
    await run('revoke-warning', { case: 1 });
    await warn('three', { notify: false });
    expect(world.target.disableCommunicationUntil).toHaveBeenCalledTimes(2);
    expect(
      cases()
        .filter((c) => c.action === 'timeout')
        .map((c) => c.relatedCaseId),
    ).toEqual([2, 5]);
  });

  it('fires at a count past the history page size', async () => {
    rule(12, 'kick', null);
    for (let i = 0; i < 11; i++) await warn(`w${i}`, { notify: false });
    expect(world.target.kick).not.toHaveBeenCalled();
    expect(await warn('last', { notify: false })).toContain('Kicked');
    expect(world.target.kick).toHaveBeenCalledOnce();
  });

  it('sends one DM that covers both cases, before a kick', async () => {
    rule(2, 'kick', null);
    await warn('first', { notify: false });
    const reply = await warn('Flooding');
    expect(reply).toContain('Case #3: Kicked');
    expect(world.target.send).toHaveBeenCalledOnce();
    expect(world.target.send.mock.invocationCallOrder[0]).toBeLessThan(
      world.target.kick.mock.invocationCallOrder[0] ?? 0,
    );
    const [dm] = dms();
    expect(dm).toContain('staff warning in **Test Server**');
    expect(dm).toContain('2 active warnings');
    expect(dm).toContain('kicked');
    expect(dm).toContain('**Reason:** Flooding');
    expect(dm).toContain('Tincazz cases #2 and #3');
    expect(reply.match(/DM sent/g)).toHaveLength(1);
  });

  it('keeps the warning but refuses a kick if its moderator loses permission during the DM', async () => {
    rule(2, 'kick', null);
    await warn('first', { notify: false });
    world.target.send.mockImplementationOnce(async () => {
      world.members.set(actorId, member(actorId, 8, ManageMessages));
      return undefined;
    });
    const receipt = await warn('Flooding');
    expect(receipt).toContain('Case #2: Warned');
    expect(receipt).toContain('You need **Kick Members**');
    expect(receipt).toContain('Case #3 (**failed**)');
    expect(world.target.kick).not.toHaveBeenCalled();
    expect(world.target.send).toHaveBeenCalledOnce();
    expect(cases().map(({ action, status }) => [action, status])).toEqual([
      ['warn', 'applied'],
      ['warn', 'applied'],
      ['kick', 'failed'],
    ]);
  });

  it('sends one DM with the timeout end, after the timeout, and the warning reason only', async () => {
    rule(2, 'timeout', day);
    await warn('first', { notify: false });
    await warn('Flooding', { 'include-reason': false });
    expect(world.target.send).toHaveBeenCalledOnce();
    expect(world.target.send.mock.invocationCallOrder[0]).toBeGreaterThan(
      world.target.disableCommunicationUntil.mock.invocationCallOrder[0] ?? 0,
    );
    const [dm] = dms();
    expect(dm).toMatch(/timed out until <t:\d+:f>/);
    expect(dm).not.toContain('Flooding');
    expect(dm).not.toContain('Automatic');
  });

  it('respects the DM defaults: no DM at all when they are off', async () => {
    setModerationDmDefaults(container.db, guildId, { notify: false }, 1);
    rule(2, 'ban', null);
    await warn();
    await warn();
    expect(world.target.ban).toHaveBeenCalledOnce();
    expect(world.target.send).not.toHaveBeenCalled();
  });

  it('records a timed ban through the timed ban path', async () => {
    rule(2, 'ban', 7 * day);
    await warn('a', { notify: false });
    const reply = await warn('b', { notify: false });
    expect(reply).toContain('Banned');
    expect(reply).toContain('until <t:');
    const ban = cases().find((c) => c.action === 'ban');
    expect(getTempBan(container.db, guildId, targetId)).toMatchObject({
      caseId: ban?.id,
      expiresAt: ban?.expiresAt,
    });
    expect(world.target.ban).toHaveBeenCalledOnce();
  });

  it('logs the escalation case as automatic and linked to the warning', async () => {
    rule(2, 'timeout', day);
    await warn('a', { notify: false });
    await warn('b', { notify: false });
    const cards = await modCards(3);
    expect(cards[0]).toContain('Case #1 · Warning');
    expect(cards[1]).toContain('Case #2 · Warning');
    const card = cards[2] ?? '';
    expect(card).toContain('Case #3 · Timeout');
    expect(card).toContain(`**Moderator:** automatic, after a warning by <@${actorId}>`);
    expect(card).toContain('**Related case:** #2');
    expect(card).toContain('2 active warnings reached a warning escalation rule');
  });

  it('can apply at the first warning', async () => {
    rule(1, 'kick', null);
    expect(await warn('first')).toContain('Kicked');
    expect(world.target.send).toHaveBeenCalledOnce();
    expect(dms()[0]).toContain('1 active warning,');
  });

  describe('skips, and the warning stands', () => {
    async function skipped(expectReply: string, expectLog: string) {
      const reply = await warn('second');
      expect(reply).toContain(`Case #2: Warned ${userText(targetId)}.`);
      expect(reply).toContain('Escalation skipped');
      expect(reply).toContain(expectReply);
      expect(cases().map((c) => c.action)).toEqual(['warn', 'warn']);
      // The plain warning DM still goes out.
      expect(dms()).toHaveLength(1);
      expect(dms()[0]).toContain('staff warning');
      expect(dms()[0]).not.toContain('active warnings');
      const card = (await modCards(3))[2] ?? '';
      expect(card).toContain('Escalation skipped');
      expect(card).toContain('**Warning:** case #2, making 2 active warnings');
      expect(card).toContain(expectLog);
      expect(card).toContain('The warning stands.');
      return card;
    }

    it('when the warning moderator lacks the permission', async () => {
      rule(2, 'kick', null);
      await warn('first', { notify: false });
      const actor = member(actorId, 8, ManageMessages | ModerateMembers | BanMembers);
      world.members.set(actorId, actor);
      const card = await skipped(
        'you need **Kick Members**',
        'the moderator who warned lacks **Kick Members**',
      );
      expect(card).toContain('`/kick`');
      expect(world.target.kick).not.toHaveBeenCalled();
    });

    it('when the bot lacks the permission', async () => {
      rule(2, 'ban', null);
      await warn('first', { notify: false });
      world.members.set(botId, member(botId, 10, KickMembers | ModerateMembers));
      await skipped('I need **Ban Members**', 'I need **Ban Members**');
      expect(world.target.ban).not.toHaveBeenCalled();
    });

    it('when Discord forbids timing out an administrator', async () => {
      rule(2, 'timeout', day);
      await warn('first', { notify: false });
      world.members.set(targetId, member(targetId, 2, PermissionFlagsBits.Administrator));
      world.target = world.members.get(targetId) as typeof world.target;
      await skipped('Administrator', 'members with Administrator');
    });

    it('when the member is already timed out for longer', async () => {
      rule(2, 'timeout', day);
      await warn('first', { notify: false });
      world.target.communicationDisabledUntilTimestamp = Date.now() + 2 * day;
      await skipped(
        'they are already timed out until a later time',
        'they are already timed out until a later time',
      );
      expect(world.target.disableCommunicationUntil).not.toHaveBeenCalled();
    });

    it('refuses a timeout when staff gave a longer one after the rule was checked', async () => {
      rule(2, 'timeout', day);
      await warn('first', { notify: false });
      const longer = Date.now() + 2 * day;
      // The server is read again just before the timeout is sent, once its case is saved.
      world.guild.fetch.mockImplementation(async () => {
        if (cases().some(({ action }) => action === 'timeout')) {
          world.target.communicationDisabledUntilTimestamp = longer;
        }
        return undefined;
      });
      const reply = await warn('second', { notify: false });
      expect(reply).toContain('already timed out until a later time');
      expect(world.target.disableCommunicationUntil).not.toHaveBeenCalled();
      expect(world.target.communicationDisabledUntilTimestamp).toBe(longer);
      expect(cases().map(({ action, status }) => [action, status])).toEqual([
        ['warn', 'applied'],
        ['warn', 'applied'],
        ['timeout', 'failed'],
      ]);
    });

    it('when the user is already banned, or the ban list cannot be read', async () => {
      rule(2, 'ban', null);
      world.members.delete(targetId);
      const byId = { 'user-id': targetId, notify: false };
      await run('warn', { ...byId, reason: 'a' });
      world.fetchBan.mockResolvedValueOnce({ reason: 'Earlier' });
      const reply = await run('warn', { ...byId, reason: 'b' });
      expect(reply).toContain('Escalation skipped');
      expect(reply).toContain('already banned');
      expect(world.banById).not.toHaveBeenCalled();
      await run('revoke-warning', { case: 2 });
      world.fetchBan.mockRejectedValueOnce(new Error('Connection reset'));
      expect(await run('warn', { ...byId, reason: 'c' })).toContain(
        "couldn't check whether they are already banned",
      );
      expect(world.banById).not.toHaveBeenCalled();
      const cards = await modCards(6);
      expect(cards.filter((card) => card.includes('Escalation skipped'))).toHaveLength(2);
    });
  });

  it('bans a user who left, but cannot time out or kick them', async () => {
    world.members.delete(targetId);
    const byId = { 'user-id': absentId, notify: false };
    rule(2, 'ban', null);
    await run('warn', { ...byId, reason: 'a' });
    expect(await run('warn', { ...byId, reason: 'b' })).toContain('Banned');
    expect(world.banById).toHaveBeenCalledOnce();

    for (const action of ['timeout', 'kick'] as const) {
      container.db.$client.exec(
        'DELETE FROM moderation_cases; DELETE FROM moderation_escalation_rules',
      );
      rule(2, action, action === 'timeout' ? day : null);
      await run('warn', { ...byId, reason: 'a' });
      const reply = await run('warn', { ...byId, reason: 'b' });
      expect(reply).toContain('Escalation skipped');
      expect(reply).toContain('not in this server');
    }
  });

  it('keeps the warning DM when a timeout escalation fails, and logs the refusal', async () => {
    rule(2, 'timeout', day);
    await warn('first', { notify: false });
    world.target.disableCommunicationUntil.mockRejectedValueOnce(
      apiError(RESTJSONErrorCodes.MissingPermissions, 403),
    );
    const reply = await warn('second');
    expect(reply).toContain('Case #3 (**failed**)');
    expect(reply).toContain('the escalation rule was triggered');
    expect(reply).not.toContain('the escalation rule applied');
    expect(dms()).toHaveLength(1);
    expect(dms()[0]).toContain('staff warning');
    expect(dms()[0]).not.toContain('timed out');
    const card = (await modCards(3))[2] ?? '';
    expect(card).toContain('Case #3 · Timeout');
    expect(card).toContain('**Moderator:** automatic');
    expect(card).toContain('Refused');
    expect(card).toContain('The warning stands.');
    expect(card).not.toContain('unban');
    // The warning does not claim an escalation that Discord refused.
    expect(await run('case', { id: 2 })).toContain('**Escalated to:** case #3 (failed)');
    const linked = await run('case', { id: 3 });
    expect(linked).toContain('**Status:** failed');
    expect(linked).toContain('triggered by a warning escalation rule');
    expect(linked).not.toContain('applied by');
  });

  it('reports an unconfirmed escalation without claiming the timeout was applied', async () => {
    rule(2, 'timeout', day);
    await warn('first', { notify: false });
    world.target.disableCommunicationUntil.mockRejectedValueOnce(new Error('Connection reset'));
    const reply = await warn('second', { notify: false });
    expect(reply).toContain('the escalation rule was triggered');
    expect(reply).toContain('Case #3 (**unconfirmed**)');
    expect(reply).not.toContain('the escalation rule applied');
    const linked = await run('case', { id: 3 });
    expect(linked).toContain('**Status:** unconfirmed');
    expect(linked).toContain('triggered by a warning escalation rule');
    expect(linked).toContain('Check its audit log');
    await modCards(3);
  });

  it('does not claim an escalation applied if its case could not be reserved', async () => {
    rule(2, 'timeout', day);
    await warn('first', { notify: false });
    container.db.$client.exec(`
      CREATE TRIGGER refuse_escalation BEFORE INSERT ON moderation_cases
      WHEN NEW.action = 'timeout'
      BEGIN SELECT RAISE(ABORT, 'test rejects escalation'); END;
    `);
    const reply = await warn('second', { notify: false });
    expect(reply).toContain('Case #2: Warned');
    expect(reply).toContain("I couldn't record the case");
    expect(reply).not.toContain('the escalation rule applied');
    expect(cases().map((c) => c.action)).toEqual(['warn', 'warn']);
    expect(world.target.disableCommunicationUntil).not.toHaveBeenCalled();
    await modCards(2);
  });

  it('keeps the warning reply and DM when the escalation throws, and logs IDs only', async () => {
    rule(2, 'timeout', day);
    await warn('first', { notify: false });
    const error = vi.fn();
    const logger = container.logger;
    container.logger = { ...logger, error } as never;
    // A database error from inside the escalation, carrying private text in its message.
    world.bot.permissions.has = () => {
      throw new Database.SqliteError('database is locked near "Secret reason"', 'SQLITE_BUSY');
    };
    try {
      const reply = await warn('Secret reason');
      expect(reply).toContain(`Case #2: Warned ${userText(targetId)}.`);
      expect(reply).toContain("I couldn't apply the escalation rule.");
      expect(reply).toContain('DM sent.');
      expect(dms()).toHaveLength(1);
      expect(dms()[0]).toContain('staff warning');
      expect(world.target.disableCommunicationUntil).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledOnce();
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged).toContain(guildId);
      expect(logged).toContain('#2');
      expect(error.mock.calls[0]).toHaveLength(1);
      expect(logged).not.toContain('Secret');
    } finally {
      container.logger = logger;
    }
  });

  it('never fires twice for a replayed warning', async () => {
    rule(2, 'kick', null);
    await warn('a', { notify: false });
    await warn('b', { notify: false }, { interactionId: 'again' });
    expect(await warn('b', { notify: false }, { interactionId: 'again' })).toContain(
      'already has case #2',
    );
    expect(world.target.kick).toHaveBeenCalledOnce();
    expect(cases()).toHaveLength(3);
  });

  it('serialises two moderators warning at once: one is refused, one escalation', async () => {
    rule(2, 'timeout', day);
    world.members.set(
      secondStaffId,
      member(secondStaffId, 8, ManageMessages | KickMembers | BanMembers | ModerateMembers),
    );
    await warn('a', { notify: false });
    const discord = new EventEmitter();
    const called = once(discord, 'called');
    const accepted = once(discord, 'accepted');
    world.target.disableCommunicationUntil.mockImplementationOnce(async () => {
      discord.emit('called');
      await accepted;
      return undefined;
    });
    const first = warn('b', { notify: false });
    try {
      await Promise.race([called, first]);
      expect(await warn('c', { notify: false }, { caller: secondStaffId })).toContain(
        'still running',
      );
    } finally {
      discord.emit('accepted');
      await first;
    }
    expect(world.target.disableCommunicationUntil).toHaveBeenCalledOnce();
    expect(cases().map((c) => c.action)).toEqual(['warn', 'warn', 'timeout']);
    // The next warning makes 3: no rule, nothing more.
    await warn('c', { notify: false }, { caller: secondStaffId });
    expect(world.target.disableCommunicationUntil).toHaveBeenCalledOnce();
  });

  it('marks a recovered escalation case as automatic', async () => {
    rule(2, 'kick', null);
    await warn('a', { notify: false });
    world.target.kick.mockImplementationOnce(async () => {
      throw new Error('stop');
    });
    container.db.$client.exec(`
      CREATE TRIGGER keep_pending BEFORE UPDATE ON moderation_cases
      BEGIN SELECT RAISE(ABORT, 'simulated'); END;
    `);
    await warn('b', { notify: false });
    container.db.$client.exec('DROP TRIGGER keep_pending');
    // The warnings and the unsaved kick have been logged by now.
    await modCards(3);
    await logRecoveredCases(recoverPendingCases(container.db), 0);
    const card = (await modCards(4))[3] ?? '';
    expect(card).toContain('Case #3 · Kick');
    expect(card).toContain('**Moderator:** automatic, after a warning by');
    expect(card).toContain('triggered by a warning escalation rule');
    expect(card).toContain('Unconfirmed');
  });
});
