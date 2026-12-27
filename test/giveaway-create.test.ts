import { ChannelType, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import { giveaways } from '../src/db/schema.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import { setJoinGate } from '../src/features/gate/store.js';
import {
  giveaway,
  giveawayAgeHint,
  giveawayBonusHint,
  giveawayClaimHint,
  giveawayCoinsHint,
  giveawayDescriptionHint,
  giveawayDurationHint,
  giveawayRoleListHint,
  giveawayStartInHint,
} from '../src/features/giveaways/config.js';
import { giveawayCreateCommand } from '../src/features/giveaways/create.js';
import { setGiveawaySettings } from '../src/features/giveaways/settings.js';
import { giveawayRules, type NewGiveaway, queueGiveaway } from '../src/features/giveaways/store.js';
import { logMod } from '../src/features/logs/send.js';
import { addRolePanelRole } from '../src/features/role-panels/store.js';
import { testDatabase } from './support/db.js';
import {
  answerOf,
  botBits,
  type GiveawayInteractionOptions,
  giveawayInteraction,
  ids,
  mention,
  role,
  staffBits,
  user,
} from './support/giveaway-command.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => true),
  logConfig: vi.fn(async () => true),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));

const now = 1_750_000_000_000;
const hour = 3_600_000;
const day = 24 * hour;

let db: Db;
beforeEach(() => {
  db = testDatabase();
  vi.mocked(logMod).mockClear();
});
afterEach(() => closeDatabase(db));

const rows = () => db.select().from(giveaways).all();
const modEvents = () => vi.mocked(logMod).mock.calls.map(([, event]) => event);

type Options = Omit<GiveawayInteractionOptions, 'subcommand'> & { subcommand?: string };

async function create({ subcommand = 'create', options, ...rest }: Options = {}) {
  const input = giveawayInteraction({
    subcommand,
    options: {
      prize: 'Nitro 1 month',
      ...(subcommand === 'create' ? { duration: '12 hours' } : {}),
      ...options,
    },
    ...rest,
  });
  await giveawayCreateCommand(input as never, db, subcommand === 'drop' ? 'drop' : 'classic', now);
  return input;
}

describe('/giveaway create', () => {
  it('queues a giveaway with every option and its role rules, then logs it once', async () => {
    const input = await create({
      guildPermissions:
        staffBits | PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageRoles,
      options: {
        prize: '  Nitro   1 month ',
        duration: '2 days',
        winners: 3,
        channel: { id: ids.otherChannel },
        description: 'For  the\n\n\n\nregulars',
        'required-roles': `${mention(ids.booster)} ${mention(ids.patron)}`,
        'role-match': 'all',
        'bypass-roles': mention(ids.staff),
        'blocked-roles': `${mention(ids.muted)}, ${mention(ids.integration)}`,
        bonus: `${mention(ids.booster)}=2 ${mention(ids.patron)}=5`,
        'min-account-age': '7d',
        'min-server-time': '1d 12h',
        'boosters-only': true,
        coins: 500,
        ping: role(ids.booster),
        'winner-role': role(ids.prize, { position: 2 }),
        sponsor: user(ids.other),
        'start-in': '2h',
      },
    });

    expect(input.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const start = Math.floor((now + 2 * hour) / 1000);
    expect(answerOf(input)).toEqual({
      text: `Giveaway #1 scheduled for <t:${start}:F> (<t:${start}:R>) in <#${ids.otherChannel}>.`,
      ephemeral: true,
    });
    const [row] = rows();
    expect(row).toMatchObject({
      id: 1,
      guildId: ids.guild,
      channelId: ids.otherChannel,
      creationId: input.id,
      hostId: ids.host,
      prize: 'Nitro 1 month',
      description: 'For the\n\nregulars',
      kind: 'classic',
      status: 'scheduled',
      durationMs: 2 * day,
      winnerCount: 3,
      startsAt: now + 2 * hour,
      nextSyncAt: now + 2 * hour,
      sponsorId: ids.other,
      pingRoleId: ids.booster,
      winnerRoleId: ids.prize,
      coinPrize: 500,
      minAccountAgeMs: 7 * day,
      minMemberAgeMs: 36 * hour,
      boostersOnly: true,
      requireAllRoles: true,
      claimWithinMs: null,
      repeatEveryMs: null,
    });
    expect(giveawayRules(db, ids.guild, 1)).toEqual({
      requiredRoleIds: [ids.booster, ids.patron],
      blockedRoleIds: [ids.muted, ids.integration],
      bypassRoleIds: [ids.staff],
      bonus: [
        { roleId: ids.booster, bonus: 2 },
        { roleId: ids.patron, bonus: 5 },
      ],
    });
    expect(modEvents()).toEqual([
      {
        type: 'giveaway_created',
        actorId: ids.host,
        giveawayId: 1,
        prize: 'Nitro 1 month',
        channelId: ids.otherChannel,
        kind: 'classic',
        winnerCount: 3,
        endsAt: now + 2 * hour + 2 * day,
        startsAt: now + 2 * hour,
        coinPrize: 500,
        repeatEveryMs: null,
        sponsorId: ids.other,
      },
    ]);
  });

  it('repeats a giveaway without coins, and logs the repeat', async () => {
    await create({ options: { prize: 'Nitro', duration: '1 day', repeat: 'weekly' } });
    expect(rows()).toMatchObject([{ repeatEveryMs: 7 * day, coinPrize: null }]);
    expect(modEvents()).toMatchObject([{ type: 'giveaway_created', repeatEveryMs: 7 * day }]);
  });

  it('posts a plain giveaway right away in the current channel', async () => {
    const input = await create();
    expect(answerOf(input).text).toBe(
      `Giveaway #1 queued: it will open in <#${ids.channel}> in a moment.`,
    );
    expect(rows()).toMatchObject([
      {
        channelId: ids.channel,
        status: 'publishing',
        startsAt: null,
        nextSyncAt: now,
        winnerCount: 1,
        durationMs: 12 * hour,
        pingRoleId: null,
        requireAllRoles: false,
        boostersOnly: false,
      },
    ]);
    expect(giveawayRules(db, ids.guild, 1)).toEqual({
      requiredRoleIds: [],
      blockedRoleIds: [],
      bypassRoleIds: [],
      bonus: [],
    });
  });

  it('takes the loyalty bonus from the option, else from the server default, never on a drop', async () => {
    const plain = { prize: 'Nitro', duration: '1 day' };
    await create({ id: '9001', options: plain });
    await create({ id: '9002', options: { ...plain, loyalty: true } });
    setGiveawaySettings(db, ids.guild, { loyalty: true }, now);
    await create({ id: '9003', options: plain });
    await create({ id: '9004', options: { ...plain, loyalty: false } });
    await create({ id: '9005', subcommand: 'drop', options: { prize: 'Nitro' } });
    expect(rows().map((row) => row.loyalty)).toEqual([false, true, true, false, false]);
  });

  it('queues one giveaway for a retried interaction and logs it once', async () => {
    const first = await create();
    const retry = await create();
    expect(answerOf(first).text).toContain('Giveaway #1 queued');
    expect(answerOf(retry).text).toContain('Giveaway #1 queued');
    expect(rows()).toHaveLength(1);
    expect(modEvents()).toHaveLength(1);
  });

  it('stops at the live giveaway limit, a retry of a queued one excepted', async () => {
    for (let index = 0; index < giveaway.maxLivePerServer; index++) {
      const details: NewGiveaway = {
        creationId: String(index),
        guildId: ids.guild,
        channelId: ids.channel,
        hostId: ids.host,
        prize: `Prize ${index}`,
        durationMs: hour,
      };
      queueGiveaway(db, details, now);
    }
    const full = await create();
    expect(answerOf(full)).toMatchObject({
      text: expect.stringContaining(
        `already has ${giveaway.maxLivePerServer} giveaways scheduled or running`,
      ),
      ephemeral: true,
    });
    const retried = await create({ id: '0' });
    expect(answerOf(retried).text).toContain('Giveaway #1 queued');
    expect(rows()).toHaveLength(giveaway.maxLivePerServer);
    expect(modEvents()).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['a blank prize', { prize: '   ' }, 'Enter a prize of 1 to 100 characters.'],
    ['a duration out of range', { duration: '0 days' }, giveawayDurationHint],
    ['a duration with no unit', { duration: '12' }, giveawayDurationHint],
    ['a blank description', { description: ' \n ' }, giveawayDescriptionHint],
    ['role names typed as text', { 'required-roles': 'Booster' }, giveawayRoleListHint],
    [
      'a deleted role',
      { 'bypass-roles': mention('599999999999999999') },
      `\`bypass-roles\`: <@&599999999999999999> isn't a role of this server.`,
    ],
    [
      '@everyone as a role',
      { 'blocked-roles': mention(ids.guild) },
      "`blocked-roles` can't include @everyone.",
    ],
    [
      'role-match without required roles',
      { 'role-match': 'all' },
      '`role-match` only applies with `required-roles`.',
    ],
    [
      'a role both required and blocked',
      { 'required-roles': mention(ids.booster), 'blocked-roles': mention(ids.booster) },
      `<@&${ids.booster}> is both blocked and a required role.`,
    ],
    [
      'a bonus for a blocked role',
      { bonus: `${mention(ids.muted)}=2`, 'blocked-roles': mention(ids.muted) },
      'is both blocked and a bonus role',
    ],
    ['a bonus out of range', { bonus: `${mention(ids.booster)}=11` }, giveawayBonusHint],
    [
      'a bonus for a deleted role',
      { bonus: `${mention('599999999999999999')}=2` },
      "isn't a role of this server",
    ],
    ['a minimum account age too short', { 'min-account-age': '5m' }, giveawayAgeHint],
    ['a minimum server time too long', { 'min-server-time': '400d' }, giveawayAgeHint],
    ['a claim window too short', { 'claim-within': '1m' }, giveawayClaimHint],
    ['a start too soon', { 'start-in': '10s' }, giveawayStartInHint],
    [
      'a repeat shorter than the giveaway',
      { duration: '2 days', repeat: 'daily' },
      'A daily giveaway must run for less than 1 day',
    ],
    [
      'a ping of @everyone',
      { ping: role(ids.guild, { position: 0 }) },
      'Giveaways never ping @everyone.',
    ],
    [
      'an unmentionable ping role from a host without Mention Everyone',
      { ping: role(ids.hidden, { mentionable: false }) },
      `Not everyone can mention <@&${ids.hidden}>, so pinging it needs Mention Everyone in <#${ids.channel}>.`,
    ],
    ['a bot sponsor', { sponsor: user(ids.bot, true) }, "A bot can't sponsor a giveaway."],
    ['the host as sponsor', { sponsor: user(ids.host) }, 'You already host it'],
    [
      'a coin prize without Manage Server',
      { coins: 10 },
      'Coin prizes need the Manage Server permission',
    ],
  ])('refuses %s privately and queues nothing', async (_name, options, expected) => {
    const input = await create({ options });
    expect(answerOf(input)).toMatchObject({ ephemeral: true });
    expect(answerOf(input).text).toContain(expected);
    expect(input.deferReply).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
    expect(logMod).not.toHaveBeenCalled();
  });

  it('caps coin prizes per winner and in all, and refuses a claim window with them', async () => {
    const coinStaff = staffBits | PermissionFlagsBits.ManageGuild;
    for (const [options, expected] of [
      [{ coins: 1_000_000, winners: 6 }, giveawayCoinsHint],
      [{ coins: 10, 'claim-within': '1h' }, 'Coin prizes are paid automatically at the draw'],
      [{ coins: 10, duration: '1 day', repeat: 'weekly' }, "Coin giveaways can't repeat"],
    ] as const) {
      const input = await create({ guildPermissions: coinStaff, options });
      expect(answerOf(input).text).toContain(expected);
    }
    expect(rows()).toEqual([]);
    const paid = await create({
      guildPermissions: coinStaff,
      options: { coins: 1_000_000, winners: 5 },
    });
    expect(answerOf(paid).text).toContain('queued');
    expect(rows()).toMatchObject([{ coinPrize: 1_000_000, winnerCount: 5 }]);
  });

  it.each<[string, Record<string, unknown>, Partial<GiveawayInteractionOptions>, string]>([
    ['@everyone', { 'winner-role': role(ids.guild, { position: 0 }) }, {}, 'not @everyone'],
    [
      'without Manage Roles',
      { 'winner-role': role(ids.prize, { position: 2 }) },
      { guildPermissions: staffBits },
      'needs the Manage Roles permission',
    ],
    [
      'a managed role',
      { 'winner-role': role(ids.integration, { managed: true }) },
      {},
      'managed by an integration',
    ],
    [
      'a role above the bot',
      { 'winner-role': role(ids.high, { position: 20 }) },
      { memberHighest: 30 },
      'at or above my highest role',
    ],
    [
      'a role above the host',
      { 'winner-role': role(ids.prize, { position: 5 }) },
      { memberHighest: 5 },
      'is at or above your highest role',
    ],
    [
      'a moderator role',
      {
        'winner-role': role(ids.admin, {
          permissions: new PermissionsBitField(PermissionFlagsBits.BanMembers),
        }),
      },
      {},
      "has moderator permissions, so it can't be a giveaway prize",
    ],
    [
      'a role when the bot lacks Manage Roles',
      { 'winner-role': role(ids.prize, { position: 2 }) },
      { botGuildPermissions: 0n },
      'I need the Manage Roles permission',
    ],
  ])('refuses a winner role that is %s', async (_name, options, rest, expected) => {
    const input = await create({
      guildPermissions: staffBits | PermissionFlagsBits.ManageRoles,
      ...rest,
      options,
    });
    expect(answerOf(input).text).toContain(expected);
    expect(rows()).toEqual([]);
  });

  it("refuses the join gate's verification role as the winner role", async () => {
    setJoinGate(db, ids.guild, { channelId: '7', roleId: ids.prize, messageId: '8' }, now);
    const input = await create({
      guildPermissions: staffBits | PermissionFlagsBits.ManageRoles,
      options: { 'winner-role': role(ids.prize, { position: 2 }) },
    });
    expect(answerOf(input).text).toContain("join gate's verification role");
    expect(rows()).toEqual([]);
  });

  it('refuses a role members give themselves on a role panel as the winner role', async () => {
    addRolePanelRole(db, {
      guildId: ids.guild,
      panelId: 1,
      roleId: ids.prize,
      label: 'Prize',
      emoji: null,
    });
    const input = await create({
      guildPermissions: staffBits | PermissionFlagsBits.ManageRoles,
      options: { 'winner-role': role(ids.prize, { position: 2 }) },
    });
    expect(answerOf(input).text).toContain("so it can't be a giveaway winner role");
    expect(rows()).toEqual([]);
  });

  it('pings an unmentionable role only when the host and the bot can mention everyone there', async () => {
    const hidden = { ping: role(ids.hidden, { mentionable: false }) };
    const mentions = staffBits | PermissionFlagsBits.MentionEveryone;
    const botMentions = { [ids.channel]: botBits | PermissionFlagsBits.MentionEveryone };
    // Mention Everyone at the server level, denied in the channel.
    const deniedHere = await create({
      id: '900000000000000002',
      guildPermissions: mentions,
      channelPermissions: { [ids.channel]: staffBits },
      botChannelPermissions: botMentions,
      options: hidden,
    });
    expect(answerOf(deniedHere).text).toContain('needs Mention Everyone in');
    const botCannot = await create({
      id: '900000000000000003',
      channelPermissions: { [ids.channel]: mentions },
      options: hidden,
    });
    expect(answerOf(botCannot).text).toContain(
      `I can't ping <@&${ids.hidden}>: it can't be mentioned`,
    );
    expect(rows()).toEqual([]);

    const both = await create({
      channelPermissions: { [ids.channel]: mentions },
      botChannelPermissions: botMentions,
      options: hidden,
    });
    expect(answerOf(both).text).toContain('queued');
    const mentionable = await create({
      id: '900000000000000004',
      options: { ping: role(ids.patron) },
    });
    expect(answerOf(mentionable).text).toContain('queued');
    expect(rows()).toMatchObject([{ pingRoleId: ids.hidden }, { pingRoleId: ids.patron }]);
  });

  it("pings the server's default ping role, and skips it with a note when it can't", async () => {
    setGiveawaySettings(db, ids.guild, { pingRoleId: ids.booster }, now);
    await create();
    setGiveawaySettings(db, ids.guild, { pingRoleId: ids.hidden }, now);
    const skipped = await create({ id: '900000000000000002' });
    setGiveawaySettings(db, ids.guild, { pingRoleId: '599999999999999999' }, now);
    const gone = await create({ id: '900000000000000003' });
    const picked = await create({ id: '900000000000000004', options: { ping: role(ids.patron) } });

    expect(rows().map((row) => row.pingRoleId)).toEqual([ids.booster, null, null, ids.patron]);
    expect(answerOf(skipped).text).toContain(
      `-# Not pinging <@&${ids.hidden}>, the giveaway ping role: it can't be mentioned`,
    );
    expect(answerOf(gone).text).toContain('role no longer exists');
    expect(answerOf(picked).text).not.toContain('Not pinging');
  });
});

describe('/giveaway drop', () => {
  it('defaults to one winner for a day and ignores what only classic giveaways read', async () => {
    const input = await create({ subcommand: 'drop', options: { 'claim-within': 'nonsense' } });
    expect(answerOf(input).text).toBe(
      `Drop #1 queued: it will open in <#${ids.channel}> in a moment.`,
    );
    expect(rows()).toMatchObject([
      {
        kind: 'drop',
        winnerCount: 1,
        durationMs: giveaway.dropDurationMs,
        status: 'publishing',
        claimWithinMs: null,
        repeatEveryMs: null,
      },
    ]);
    expect(modEvents()).toMatchObject([{ type: 'giveaway_created', kind: 'drop', winnerCount: 1 }]);
  });

  it('takes winners, a duration and requirements', async () => {
    await create({
      subcommand: 'drop',
      options: {
        winners: 5,
        duration: '2h',
        'required-roles': mention(ids.booster),
        'min-account-age': '30d',
      },
    });
    expect(rows()).toMatchObject([
      { kind: 'drop', winnerCount: 5, durationMs: 2 * hour, minAccountAgeMs: 30 * day },
    ]);
    expect(giveawayRules(db, ids.guild, 1).requiredRoleIds).toEqual([ids.booster]);
  });
});

describe('who can create, and where', () => {
  it.each<[string, Partial<GiveawayInteractionOptions>, string | null]>([
    ['a member without staff permissions', { guildPermissions: 0n }, 'Only server staff'],
    [
      'staff without Manage Messages in the channel',
      { channelPermissions: { [ids.channel]: PermissionFlagsBits.ViewChannel } },
      `You need View Channel and Manage Messages in <#${ids.channel}>`,
    ],
    [
      'staff who cannot view the channel',
      { channelPermissions: { [ids.channel]: PermissionFlagsBits.ManageMessages } },
      `You need View Channel and Manage Messages in <#${ids.channel}>`,
    ],
    [
      'a giveaway manager who can view and send there',
      {
        guildPermissions: 0n,
        memberRoles: [ids.manager],
        channelPermissions: {
          [ids.channel]: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages,
        },
      },
      null,
    ],
    [
      'a giveaway manager who cannot send there',
      {
        guildPermissions: 0n,
        memberRoles: [ids.manager],
        channelPermissions: { [ids.channel]: PermissionFlagsBits.ViewChannel },
      },
      `You need View Channel and Send Messages in <#${ids.channel}>`,
    ],
    ['an administrator', { guildPermissions: PermissionFlagsBits.Administrator }, null],
  ])('%s', async (_name, rest, refusal) => {
    setGiveawaySettings(db, ids.guild, { managerRoleId: ids.manager }, now);
    const input = await create(rest);
    if (refusal) {
      expect(answerOf(input).text).toContain(refusal);
      expect(rows()).toEqual([]);
    } else {
      expect(answerOf(input).text).toContain('Giveaway #1 queued');
    }
  });

  it('names the manager role to members who have neither', async () => {
    setGiveawaySettings(db, ids.guild, { managerRoleId: ids.manager }, now);
    const input = await create({ guildPermissions: 0n });
    expect(answerOf(input).text).toBe(
      `Only server staff with Manage Messages at the server level or the <@&${ids.manager}> role can manage giveaways.`,
    );
  });

  it('checks the member and the bot in the picked channel, not the current one', async () => {
    const memberDenied = await create({
      channelPermissions: { [ids.otherChannel]: 0n },
      options: { channel: { id: ids.otherChannel } },
    });
    expect(answerOf(memberDenied).text).toContain(
      `You need View Channel and Manage Messages in <#${ids.otherChannel}>`,
    );
    const botDenied = await create({
      botChannelPermissions: { [ids.otherChannel]: PermissionFlagsBits.ViewChannel },
      options: { channel: { id: ids.otherChannel } },
    });
    expect(answerOf(botDenied).text).toBe(
      `I need View Channel, Send Messages and Read Message History in <#${ids.otherChannel}>.`,
    );
    const elsewhere = await create({
      channelPermissions: { [ids.channel]: 0n },
      botChannelPermissions: { [ids.channel]: 0n },
      options: { channel: { id: ids.otherChannel } },
    });
    expect(answerOf(elsewhere).text).toContain(`open in <#${ids.otherChannel}>`);
    expect(rows()).toMatchObject([{ channelId: ids.otherChannel }]);
  });

  it('only posts in text and announcement channels', async () => {
    const voice = await create({ options: { channel: { id: ids.voice } } });
    expect(answerOf(voice).text).toBe(
      'Pick a text or announcement channel to post the giveaway in.',
    );
    const thread = await create({
      channels: [{ id: ids.channel, type: ChannelType.PublicThread }],
    });
    expect(answerOf(thread).text).toContain('Run this in a text or announcement channel');
    const announcement = await create({
      channels: [{ id: ids.channel, type: ChannelType.GuildAnnouncement }],
    });
    expect(answerOf(announcement).text).toContain('queued');
  });

  it('refuses an anti-nuke quarantined host', async () => {
    beginQuarantine(db, { guildId: ids.guild, userId: ids.host, roleIds: [], now: 1 });
    const input = await create();
    expect(answerOf(input).text).toContain('Anti-nuke quarantined you');
    expect(rows()).toEqual([]);
  });
});
