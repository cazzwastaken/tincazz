import { container } from '@sapphire/framework';
import { PermissionFlagsBits, PermissionsBitField, SnowflakeUtil } from 'discord.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { closeDatabase } from '../src/db/index.js';
import { moderationCaseEdits } from '../src/db/schema.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import { appealLimits } from '../src/features/appeals/config.js';
import { claimAppeal, decideAppeal } from '../src/features/appeals/store.js';
import { caseEditLimits, recordCaseEdit } from '../src/features/moderation/case-edits.js';
import { showCase } from '../src/features/moderation/case-views.js';
import {
  auditReason,
  finishCase,
  getCase,
  type ModerationCase,
  recordDynoCases,
  reserveCase,
} from '../src/features/moderation/cases.js';
import { setLogChannel } from '../src/features/settings/store.js';
import { cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import { testEnv } from './support/env.js';
import { makeChatInput, makeUser } from './support/interaction.js';
import { makeModWorld, member, moderationCommand, modIds } from './support/moderation.js';

const { guildId, actorId, targetId, botId } = modIds;
const otherId = '100000000000000007';
const channelId = '100000000000000009';
const logId = '100000000000000010';
const {
  BanMembers,
  KickMembers,
  ManageChannels,
  ManageGuild,
  ManageMessages,
  ManageRoles,
  ViewChannel,
} = PermissionFlagsBits;

let client: ReturnType<typeof createClient>;
let world: ReturnType<typeof makeModWorld>;
let channels: Map<string, unknown>;
let interactions = 0;
/** The mod log channel. The command pieces run their own module copies, so mocks don't reach them. */
let log: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

beforeEach(() => {
  container.db = testDatabase();
  container.logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
  setLogChannel(container.db, guildId, 'mod', logId, 1);
  log = vi.fn(async () => ({}));
  client.channels.cache.set(logId, { id: logId, isSendable: () => true, send: log } as never);
  world = makeModWorld();
  channels = new Map();
  Object.assign(world.guild, { channels: { cache: channels, fetch: vi.fn(async () => null) } });
});

afterEach(() => closeDatabase(container.db));

function addCase(
  action: ModerationCase['action'] = 'ban',
  input: Partial<Pick<ModerationCase, 'actorId' | 'targetId' | 'reason'>> = {},
) {
  return reserveCase(container.db, {
    guildId,
    interactionId: `case-${++interactions}`,
    actorId,
    targetId,
    action,
    reason: 'Spam',
    createdAt: 1000,
    status: 'applied',
    ...input,
  }).entry;
}

async function edit(id: number, reason: string, caller: string = actorId) {
  const interaction = {
    ...makeChatInput(client, {
      commandName: 'edit-case',
      userId: caller,
      guild: world.guild,
      guildId,
      options: { case: id, reason },
    }),
    id: SnowflakeUtil.generate().toString(),
    client: { user: makeUser(botId, true) },
  };
  await moderationCommand(client, 'edit-case').chatInputRun(interaction as never);
  return cardText(interaction.editReply.mock.lastCall?.[0]);
}

async function prefixEdit(raw: string, caller: string = actorId) {
  const reply = vi.fn(async (body: unknown) => body);
  const command = moderationCommand(client, 'edit-case') as unknown as {
    messageRun: (message: never, args: never) => Promise<unknown>;
  };
  await command.messageRun(
    {
      id: `m${++interactions}`,
      content: `?edit-case ${raw}`,
      guild: world.guild,
      guildId,
      channelId: '3',
      author: makeUser(caller),
      member: world.members.get(caller) ?? null,
      client: { user: makeUser(botId, true) },
      reply,
    } as never,
    { commandContext: { commandPrefix: '?' } } as never,
  );
  return cardText(reply.mock.lastCall?.[0] as never);
}

const edits = () => container.db.select().from(moderationCaseEdits).all();
const shown = (id: number) =>
  cardText(showCase(container.db, getCase(container.db, guildId, id) as ModerationCase));
const logged = () => log.mock.calls.map(([body]) => cardText(body as never));
const allow = (id: string, ...bits: bigint[]) =>
  world.members.set(
    id,
    member(
      id,
      8,
      bits.reduce((sum, bit) => sum | bit, 0n),
    ),
  );

async function history() {
  const interaction = makeChatInput(client, {
    commandName: 'history',
    userId: actorId,
    guild: world.guild,
    guildId,
    options: { 'user-id': targetId },
  });
  await moderationCommand(client, 'history').chatInputRun(interaction as never);
  return cardText(interaction.editReply.mock.lastCall?.[0]);
}

describe('editing the reason of a case', () => {
  it('shows the new reason, who edited it and the original, and leaves the case row alone', async () => {
    const before = addCase();
    expect(await edit(1, '  Ban evasion  ')).toContain('Edited the reason of case #1');

    const text = shown(1);
    expect(text).toContain('**Reason (edited):** Ban evasion');
    expect(text).toContain('**Original reason:** Spam');
    expect(text).toMatch(new RegExp(`\\*\\*Edit 1:\\*\\* <@${actorId}> <t:\\d+:f>`, 'u'));
    const page = await history();
    expect(page).toContain('Ban evasion *(edited)*');
    expect(page).not.toContain('Spam');

    // Appeals and timed bans compare this with Discord's ban reason.
    const after = getCase(container.db, guildId, 1) as ModerationCase;
    expect(after).toEqual(before);
    expect(auditReason(after)).toBe(auditReason(before));
    expect(world.target.send).not.toHaveBeenCalled();

    expect(logged()).toHaveLength(1);
    const card = logged()[0];
    expect(card).toContain('**Before:** Spam');
    expect(card).toContain('**After:** Ban evasion');
    expect(card).toContain(`**Edited by:** <@${actorId}>`);
  });

  it('keeps both of two edits made at once, the later one shown', async () => {
    addCase();
    allow(otherId, BanMembers, ManageGuild);
    await Promise.all([edit(1, 'First wording'), edit(1, 'Second wording', otherId)]);
    expect(edits().map((row) => [row.edit, row.actorId, row.reason])).toEqual([
      [1, actorId, 'First wording'],
      [2, otherId, 'Second wording'],
    ]);
    const text = shown(1);
    expect(text).toContain('**Reason (edited):** Second wording');
    expect(text).toMatch(/\*\*Edit 1:.*First wording/u);
    expect(text).toContain('**Original reason:** Spam');
  });

  it('never puts a note in the reply, the history or the mod log, before or after', async () => {
    addCase('note', { reason: 'old secret' });
    const reply = await edit(1, 'new secret');
    expect(shown(1)).toContain('**Staff note (edited):** new secret');
    expect(shown(1)).toContain('**Original staff note:** old secret');
    const card = logged()[0] ?? '';
    for (const text of [reply, await history(), card]) expect(text).not.toContain('secret');
    expect(card).toContain('Note edited');
  });

  it('works as a prefix command, whose public answer names no reason', async () => {
    addCase();
    const reply = await prefixEdit('1 said "go away" twice');
    expect(reply).toContain('Edited the reason of case #1');
    expect(reply).not.toContain('go away');
    expect(edits()[0]?.reason).toBe('said "go away" twice');
    expect(await prefixEdit('ban evasion')).toContain('Give the number of the case to edit.');
    expect(await prefixEdit('1')).toContain('cannot be blank');
  });

  it('fits the card in a message with every reason as long as it can get', () => {
    addCase('ban', { reason: '_'.repeat(500) });
    for (let i = 0; i < caseEditLimits.perCase; i++) {
      recordCaseEdit(container.db, {
        guildId,
        caseId: 1,
        actorId: '18446744073709551615',
        reason: (i % 2 ? '*' : '`').repeat(500),
        createdAt: 1_800_000_000_000,
      });
    }
    const text = shown(1);
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).toContain('**Edit 10:**');
    expect(text).toContain(`**Original reason:** ${'\\_'.repeat(500)}`);

    // A denied appeal adds a reason of its own: only the end of the original is cut.
    const now = 1_800_000_000_000;
    claimAppeal(container.db, {
      guildId,
      caseId: 1,
      userId: targetId,
      channelId,
      text: 'Sorry',
      now,
    });
    decideAppeal(container.db, guildId, 1, {
      status: 'denied',
      actorId,
      reason: '_'.repeat(appealLimits.denyReasonMax),
      now,
    });
    const denied = shown(1);
    expect(denied.length).toBeLessThanOrEqual(4000);
    expect(denied).toContain('**Denial reason:**');
    expect(denied).toContain(`**Original reason:** ${'\\_'.repeat(200)}`);
    expect(denied).toContain('**Edit 10:**');
  });
});

describe('who may edit a case', () => {
  const refused = async (id: number, text: string, caller?: string) => {
    expect(await edit(id, 'Rewritten', caller)).toContain(text);
    expect(edits()).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  };

  it("refuses another moderator without Manage Server, and that alone isn't enough", async () => {
    addCase();
    allow(otherId, BanMembers);
    await refused(1, 'Only the moderator of case #1', otherId);
    allow(otherId, ManageMessages, ManageGuild);
    await refused(1, 'You need **Ban Members**', otherId);
    allow(otherId, BanMembers, ManageGuild);
    expect(await edit(1, 'Rewritten', otherId)).toContain('Edited');
  });

  it("refuses the case's own moderator once they lost the permission, cached or not", async () => {
    addCase();
    allow(actorId, KickMembers);
    await refused(1, 'You need **Ban Members**');
    // The cached member still has everything; the fresh one has nothing.
    const cached = member(actorId, 8, BanMembers);
    world.fetch.mockResolvedValueOnce(member(actorId, 8));
    world.members.set(actorId, cached);
    expect(await prefixEdit('1 Rewritten')).toContain('You need');
    expect(edits()).toEqual([]);
  });

  it('refuses ordinary members without asking Discord anything', async () => {
    addCase();
    allow(otherId);
    expect(await prefixEdit('1 Rewritten', otherId)).toContain('You need');
    expect(world.fetch).not.toHaveBeenCalled();
  });

  it('refuses quarantined and timed out staff', async () => {
    addCase();
    beginQuarantine(container.db, { guildId, userId: actorId, roleIds: [], now: 1 });
    await refused(1, 'quarantine');
    const muted = member(otherId, 8, BanMembers | ManageGuild);
    muted.communicationDisabledUntilTimestamp = Date.now() + 60_000;
    world.members.set(otherId, muted);
    await refused(1, 'timed out', otherId);
  });

  it('refuses a case about the editor, even with Manage Server', async () => {
    addCase('warn', { actorId: otherId, targetId: actorId });
    allow(actorId, ManageMessages, ManageGuild);
    await refused(1, "can't edit a case about yourself");
  });

  it('checks a channel case in its channel, and in the server once the channel is gone', async () => {
    addCase('slowmode', { targetId: channelId });
    allow(actorId, ManageChannels);
    const inChannel = (...bits: bigint[]) =>
      channels.set(channelId, { permissionsFor: () => new PermissionsBitField(bits) });
    const needs = 'You need **View Channel** and **Manage Channels** in';
    inChannel(ViewChannel, ManageRoles);
    await refused(1, needs);
    // discord.js keeps the other bits when View Channel is denied.
    inChannel(ManageChannels);
    await refused(1, needs);
    inChannel(ViewChannel, ManageChannels);
    expect(await edit(1, 'Spam wave')).toContain('Edited');
    channels.clear();
    expect(await edit(1, 'Raid')).toContain('Edited');
  });
});

describe('cases that cannot be edited', () => {
  it('refuses pending cases, a missing one, the same reason and a blank one', async () => {
    addCase();
    const pending = reserveCase(container.db, {
      guildId,
      interactionId: 'pending',
      actorId,
      targetId,
      action: 'ban',
      reason: 'Spam',
      createdAt: 1,
    }).entry;
    expect(await edit(pending.id, 'Other')).toContain('still in progress');
    expect(await edit(99, 'Other')).toContain('no case with that number');
    expect(await edit(1, ' Spam ')).toContain('already has that reason');
    expect(await edit(1, '   ')).toContain('cannot be blank');
    expect(edits()).toEqual([]);

    // Changing it back to the original is a real edit, repeating the current text is not.
    await edit(1, 'Other');
    expect(await edit(1, 'Other')).toContain('already has that reason');
    expect(await edit(1, 'Spam')).toContain('Edited');
    expect(edits()).toHaveLength(2);

    finishCase(container.db, guildId, pending.id, 'unknown');
    expect(await edit(pending.id, 'Other')).toContain('Edited');
  });

  it('refuses imported Dyno history, naming it only to staff who can read its channel', async () => {
    recordDynoCases(
      container.db,
      guildId,
      channelId,
      [{ messageId: '1', actorId, targetId, action: 'warn', reason: 'Old', createdAt: 1 }],
      false,
    );
    expect(await edit(1, 'New')).toContain('no case with that number');
    Object.assign(world.guild.members, { fetchMe: vi.fn(async () => world.bot) });
    Object.assign(world.guild, {
      channels: {
        cache: channels,
        fetch: vi.fn(async () => ({
          type: 0,
          guildId,
          permissionsFor: () => new PermissionsBitField(PermissionsBitField.All),
        })),
      },
    });
    expect(await edit(1, 'New')).toContain('imported from Dyno');
    expect(edits()).toEqual([]);
  });

  it('stops at the most edits a case can have', async () => {
    addCase();
    for (let i = 1; i <= caseEditLimits.perCase; i++) await edit(1, `Wording ${i}`);
    expect(await edit(1, 'One more')).toContain('already has 10 edits');
    expect(edits()).toHaveLength(caseEditLimits.perCase);
  });
});
