import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import { antinukeQuarantines } from '../src/db/schema.js';
import { beginQuarantine } from '../src/features/antinuke/store.js';
import { giveawayChoiceName, giveawayChoices } from '../src/features/giveaways/autocomplete.js';
import { giveaway, giveawayCoinsHint } from '../src/features/giveaways/config.js';
import {
  giveawayCancelCommand,
  giveawayCancelConfirm,
  giveawayEditCommand,
  giveawayEndCommand,
  giveawayEntrantsCommand,
  giveawayInfoCommand,
  giveawayListCommand,
  giveawayRemoveCommand,
  giveawayRerollCommand,
} from '../src/features/giveaways/manage.js';
import { type RerollResult, rerollGiveaway } from '../src/features/giveaways/reroll.js';
import { setGiveawaySettings } from '../src/features/giveaways/settings.js';
import {
  enterGiveaway,
  entryOf,
  type Giveaway,
  getGiveaway,
  markAnnounced,
  queueGiveaway,
  recordDraw,
  recordReroll,
  updateGiveaway,
} from '../src/features/giveaways/store.js';
import { logMod } from '../src/features/logs/send.js';
import {
  confirmButton,
  confirmCancelled,
  confirmExpired,
  confirmNotYours,
  confirmTtlMs,
  decodeConfirmId,
} from '../src/features/ui/confirm.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';
import {
  answerOf,
  type GiveawayInteractionOptions,
  giveawayInteraction,
  ids,
  staffBits,
  user,
} from './support/giveaway-command.js';
import { type GiveawayOptions, openGiveaway } from './support/giveaways.js';

vi.mock('../src/features/logs/send.js', () => ({
  logMod: vi.fn(async () => true),
  logConfig: vi.fn(async () => true),
  logEconomy: vi.fn(async () => undefined),
  sendLog: vi.fn(async () => true),
}));
vi.mock('../src/features/giveaways/reroll.js', () => ({ rerollGiveaway: vi.fn() }));

const now = 1_750_000_000_000;
const hour = 3_600_000;
const day = 24 * hour;
const gone = '400000000000000009';

let db: Db;
let posts = 0;
beforeEach(() => {
  db = testDatabase();
  posts = 0;
  vi.mocked(logMod).mockClear();
  vi.mocked(rerollGiveaway).mockReset();
});
afterEach(() => closeDatabase(db));

const modEvents = () => vi.mocked(logMod).mock.calls.map(([, event]) => event);
const current = (row: Giveaway) => getGiveaway(db, row.guildId, row.id);

function open(
  prize = 'Nitro 1 month',
  options: GiveawayOptions = {},
  channelId: string = ids.channel,
) {
  posts += 1;
  return openGiveaway(
    db,
    ids.guild,
    channelId,
    `70000000000000000${posts}`,
    prize,
    ids.other,
    now + hour,
    now - hour,
    options,
  );
}

function ended(prize = 'Nitro 1 month', winners = ['801', '802'], options: GiveawayOptions = {}) {
  const row = open(prize, options);
  const drawn = recordDraw(db, row, { winners, entryCount: 5, poolHash: 'abc' }, now);
  if (!drawn) throw new Error('Could not end test giveaway');
  markAnnounced(db, drawn, 1);
  return drawn;
}

function scheduled(prize = 'Raffle', options: GiveawayOptions = {}) {
  posts += 1;
  return queueGiveaway(
    db,
    {
      durationMs: hour,
      ...options,
      creationId: `s${posts}`,
      guildId: ids.guild,
      channelId: ids.channel,
      hostId: ids.other,
      prize,
      startsAt: now + day,
    },
    now,
  );
}

const commands = {
  end: giveawayEndCommand,
  cancel: giveawayCancelCommand,
  reroll: giveawayRerollCommand,
  edit: giveawayEditCommand,
  entrants: giveawayEntrantsCommand,
  remove: giveawayRemoveCommand,
  info: giveawayInfoCommand,
  list: giveawayListCommand,
} satisfies Record<string, (interaction: never, db: Db, now: number) => Promise<unknown>>;

async function run(
  subcommand: keyof typeof commands,
  options: Record<string, unknown> = {},
  rest: Partial<GiveawayInteractionOptions> = {},
) {
  const input = giveawayInteraction({ subcommand, options, ...rest });
  await commands[subcommand](input as never, db, now);
  return input;
}

describe('/giveaway end', () => {
  it('ends an open giveaway now and logs who ended it, without winners', async () => {
    const row = open();
    const input = await run('end', { id: '1' });
    expect(answerOf(input)).toEqual({
      text: 'Giveaway #1 ends now: its winners are drawn in a moment.',
      ephemeral: true,
    });
    expect(current(row)).toMatchObject({ status: 'open', endsAt: now, nextSyncAt: now });
    expect(modEvents()).toEqual([
      {
        type: 'giveaway_ended',
        actorId: ids.host,
        giveawayId: 1,
        prize: 'Nitro 1 month',
        channelId: ids.channel,
        winnerCount: 1,
        coinPrize: null,
      },
    ]);

    const again = await run('end', { id: '1' });
    expect(answerOf(again).text).toBe('Giveaway #1 is drawing its winners right now.');
    expect(modEvents()).toHaveLength(1);
  });

  it('refuses a giveaway that is not running', async () => {
    ended();
    scheduled();
    expect(answerOf(await run('end', { id: '1' })).text).toBe(
      'Giveaway #1 already ended. Use `/giveaway reroll` to draw new winners.',
    );
    expect(answerOf(await run('end', { id: '2' })).text).toBe(
      "Giveaway #2 hasn't started yet. Cancel it instead.",
    );
    expect(logMod).not.toHaveBeenCalled();
  });
});

describe('/giveaway cancel', () => {
  /** Presses a button of the cancel prompt `input` got; returns what the prompt became. */
  async function press(
    input: Awaited<ReturnType<typeof run>>,
    choice: 'confirm' | 'cancel' = 'confirm',
    rest: Partial<GiveawayInteractionOptions> = {},
    at = now,
  ) {
    const customId = cardButtons(input.reply.mock.calls[0]?.[0])[choice === 'confirm' ? 0 : 1];
    const id = decodeConfirmId(customId ?? '');
    if (!id) throw new Error(`no prompt: ${answerOf(input).text}`);
    const button = {
      ...giveawayInteraction({ subcommand: '', ...rest }),
      update: vi.fn(async (_payload: unknown) => undefined),
      deferUpdate: vi.fn(async () => undefined),
    };
    await confirmButton(button as never, id, [giveawayCancelConfirm] as never, db, at);
    const calls = [
      ...button.update.mock.calls,
      ...button.editReply.mock.calls,
      ...button.reply.mock.calls,
    ];
    expect(calls).toHaveLength(1);
    return cardText(calls[0]?.[0]);
  }

  /** Each command needs its own interaction ID: it is the prompt's token. */
  let prompts = 0;
  const cancel = (id: string, rest: Partial<GiveawayInteractionOptions> = {}) =>
    run('cancel', { id }, { id: String(910_000_000_000_000_000n + BigInt(prompts++)), ...rest });

  it('asks first, privately, with the prize and how many entered', async () => {
    const running = open('Nitro **1** month');
    enterGiveaway(db, running, '501', 1, now);
    enterGiveaway(db, running, '502', 1, now);
    scheduled('Weekly raffle', { repeatEveryMs: 7 * day });
    const input = await cancel('1');
    const prompt = answerOf(input);
    expect(prompt.ephemeral).toBe(true);
    expect(prompt.text).toContain('**Cancel giveaway #1?**');
    expect(prompt.text).toContain(`**Prize:** Nitro \\*\\*1\\*\\* month · in <#${ids.channel}>`);
    expect(prompt.text).toContain('**Entrants:** 2');
    expect(prompt.text).toContain("Nobody wins it, and a cancelled giveaway can't be reopened.");
    expect(prompt.text).not.toContain('repeat');
    expect(prompt.text).toContain(`<t:${Math.ceil((now + confirmTtlMs) / 1000)}:R>`);
    expect(current(running)?.status).toBe('open');
    expect(logMod).not.toHaveBeenCalled();

    const series = answerOf(await cancel('2')).text;
    expect(series).toContain("It hasn't started yet, so nobody has entered.");
    expect(series).toContain('It will not repeat either.');
  });

  it('cancels a running or scheduled giveaway on Confirm and logs it', async () => {
    const running = open();
    const series = scheduled('Weekly raffle', { repeatEveryMs: 7 * day });
    expect(await press(await cancel('1'))).toBe('Giveaway #1 cancelled.');
    expect(await press(await cancel('2'))).toBe('Giveaway #2 cancelled. It will not repeat.');
    expect(current(running)?.status).toBe('cancelled');
    expect(current(series)?.status).toBe('cancelled');
    expect(modEvents()).toEqual([
      {
        type: 'giveaway_cancelled',
        actorId: ids.host,
        giveawayId: 1,
        prize: 'Nitro 1 month',
        channelId: ids.channel,
      },
      {
        type: 'giveaway_cancelled',
        actorId: ids.host,
        giveawayId: 2,
        prize: 'Weekly raffle',
        channelId: ids.channel,
      },
    ]);
  });

  it('keeps the giveaway on the other button, on a second press and after the prompt expires', async () => {
    const row = open();
    const kept = await cancel('1');
    expect(await press(kept, 'cancel')).toBe(confirmCancelled);
    expect(await press(kept)).toBe(confirmExpired);
    const late = await cancel('1');
    expect(await press(late, 'confirm', {}, now + confirmTtlMs)).toBe(confirmExpired);
    expect(current(row)?.status).toBe('open');
    expect(logMod).not.toHaveBeenCalled();
  });

  it('only lets the member who ran the command confirm', async () => {
    const row = open();
    const input = await cancel('1');
    expect(await press(input, 'confirm', { userId: ids.other })).toBe(confirmNotYours);
    expect(current(row)?.status).toBe('open');
    expect(await press(input)).toBe('Giveaway #1 cancelled.');
  });

  it('checks the member again at Confirm: staff, quarantine, the channel and the status', async () => {
    const row = open();
    const noStaff = await press(await cancel('1'), 'confirm', {
      guildPermissions: PermissionFlagsBits.ViewChannel,
    });
    expect(noStaff).toContain('Only server staff');

    const hidden = await press(await cancel('1'), 'confirm', {
      channelPermissions: { [ids.channel]: PermissionFlagsBits.ViewChannel },
    });
    expect(hidden).toBe('There is no giveaway #1 you can manage in this server.');

    const quarantined = await cancel('1');
    beginQuarantine(db, { guildId: ids.guild, userId: ids.host, roleIds: [], now: 1 });
    expect(await press(quarantined)).toContain('Anti-nuke quarantined you');
    db.delete(antinukeQuarantines).run();
    expect(current(row)?.status).toBe('open');

    const drawn = await cancel('1');
    recordDraw(db, row, { winners: ['801'], entryCount: 1, poolHash: 'abc' }, now);
    expect(await press(drawn)).toBe("Giveaway #1 already ended, so it can't be cancelled.");
    expect(logMod).not.toHaveBeenCalled();
  });

  it('says why a finished giveaway cannot be cancelled, without a prompt', async () => {
    ended();
    open();
    await press(await cancel('2'));
    vi.mocked(logMod).mockClear();
    expect(answerOf(await cancel('1')).text).toBe(
      "Giveaway #1 already ended, so it can't be cancelled.",
    );
    expect(answerOf(await cancel('2')).text).toBe('Giveaway #2 was cancelled.');
    expect(logMod).not.toHaveBeenCalled();
  });
});

describe('/giveaway edit', () => {
  it('changes only the given fields and logs them', async () => {
    const row = open('Nitro 1 month', { description: 'Old' });
    const input = await run('edit', {
      id: '1',
      prize: 'Nitro  3 months',
      winners: 3,
      'ends-in': '2 hours',
      repeat: 'daily',
    });
    const end = Math.floor((now + 2 * hour) / 1000);
    expect(answerOf(input)).toEqual({
      text: `Giveaway #1 updated: prize, 3 winners, ends <t:${end}:R>, repeats daily.`,
      ephemeral: true,
    });
    expect(current(row)).toMatchObject({
      prize: 'Nitro 3 months',
      description: 'Old',
      winnerCount: 3,
      endsAt: now + 2 * hour,
      repeatEveryMs: day,
    });
    expect(modEvents()).toEqual([
      {
        type: 'giveaway_edited',
        actorId: ids.host,
        giveawayId: 1,
        prize: 'Nitro 3 months',
        channelId: ids.channel,
        fields: ['prize', 'winnerCount', 'endsAt', 'repeat'],
        previousPrize: 'Nitro 1 month',
        winnerCount: 3,
        endsAt: now + 2 * hour,
        repeatEveryMs: day,
      },
    ]);
  });

  it('turns a repeat off and sets a description', async () => {
    const row = open('Prize', { repeatEveryMs: day });
    const input = await run('edit', { id: '1', repeat: 'off', description: 'Be nice' });
    expect(answerOf(input).text).toBe('Giveaway #1 updated: description, no repeat.');
    expect(current(row)).toMatchObject({ repeatEveryMs: null, description: 'Be nice' });
    expect(modEvents()).toMatchObject([{ fields: ['description', 'repeat'] }]);
    expect(modEvents()[0]).not.toHaveProperty('previousPrize');
  });

  it("gives a scheduled giveaway's runs the new length, checked against its repeat", async () => {
    const row = scheduled('Raffle', { durationMs: 2 * day });
    const tooLong = await run('edit', { id: '1', repeat: 'daily' });
    expect(answerOf(tooLong).text).toContain('A daily giveaway must run for less than 1 day');
    const shorter = await run('edit', { id: '1', repeat: 'daily', 'ends-in': '12 hours' });
    expect(answerOf(shorter).text).toContain('Giveaway #1 updated');
    expect(current(row)).toMatchObject({
      status: 'scheduled',
      durationMs: 12 * hour,
      repeatEveryMs: day,
    });
  });

  it.each<[string, () => void, Record<string, unknown>, string]>([
    ['no change', () => open(), {}, 'Pick at least one thing to change'],
    ['a bad end', () => open(), { 'ends-in': 'soon' }, '`ends-in`: Use a duration'],
    ['a blank prize', () => open(), { prize: '  ' }, 'Enter a prize'],
    [
      "a drop's winners",
      () => open('Drop', { kind: 'drop' }),
      { winners: 2 },
      "A drop's number of winners is fixed",
    ],
    [
      'a repeating drop',
      () => open('Drop', { kind: 'drop' }),
      { repeat: 'weekly' },
      "can't repeat",
    ],
    [
      'a repeat on a coin giveaway',
      () => open('Coins', { coinPrize: 100 }),
      { repeat: 'weekly' },
      "Coin giveaways can't repeat",
    ],
    [
      'more winners for a coin giveaway, without Manage Server',
      () => open('Coins', { coinPrize: 100, winnerCount: 2 }),
      { winners: 3 },
      'Coin prizes need the Manage Server permission, as `/eco give` does.',
    ],
    ['an ended giveaway', () => ended(), { prize: 'New' }, "already ended, so it can't be edited"],
  ])('refuses %s', async (_name, setup, options, expected) => {
    setup();
    const before = getGiveaway(db, ids.guild, 1);
    const input = await run('edit', { id: '1', ...options });
    expect(answerOf(input).text).toContain(expected);
    expect(getGiveaway(db, ids.guild, 1)).toEqual(before);
    expect(logMod).not.toHaveBeenCalled();
  });
});

describe('/giveaway edit of a coin giveaway', () => {
  const coinStaff = staffBits | PermissionFlagsBits.ManageGuild;

  it('lets staff lower its winners, and only Manage Server raise them within the caps', async () => {
    const row = open('Coins', { coinPrize: giveaway.maxCoinPrize, winnerCount: 3 });
    const lower = await run('edit', { id: '1', winners: 2 });
    expect(answerOf(lower).text).toBe('Giveaway #1 updated: 2 winners.');
    const overCap = await run('edit', { id: '1', winners: 6 }, { guildPermissions: coinStaff });
    expect(answerOf(overCap).text).toBe(giveawayCoinsHint);
    const raise = await run('edit', { id: '1', winners: 5 }, { guildPermissions: coinStaff });
    expect(answerOf(raise).text).toBe('Giveaway #1 updated: 5 winners.');
    expect(current(row)?.winnerCount).toBe(5);
  });

  it('lets staff change its prize text and end, but never make it repeat', async () => {
    const row = open('Coins', { coinPrize: 100 });
    const text = await run('edit', { id: '1', prize: '100 coins', 'ends-in': '2h' });
    expect(answerOf(text).text).toContain('Giveaway #1 updated: prize, ends');
    const repeat = await run('edit', { id: '1', repeat: 'daily' }, { guildPermissions: coinStaff });
    expect(answerOf(repeat).text).toContain("Coin giveaways can't repeat");
    expect(current(row)).toMatchObject({ prize: '100 coins', repeatEveryMs: null });
  });
});

describe('/giveaway reroll', () => {
  it.each<[string, (row: Giveaway) => void, string]>([
    ['running', () => undefined, "Giveaway #1 hasn't ended yet."],
    [
      'cancelled',
      (row) => updateGiveaway(db, row, { status: 'cancelled' }),
      'Giveaway #1 was cancelled.',
    ],
    [
      'deleted',
      (row) => updateGiveaway(db, row, { status: 'deleted' }),
      "Giveaway #1's post was deleted, so it is over.",
    ],
  ])('explains a giveaway that has not ended because it is %s', async (_name, set, expected) => {
    const row = open();
    // The status the refusal names is the one at the reroll, not at the lookup.
    vi.mocked(rerollGiveaway).mockImplementationOnce(async () => {
      set(row);
      return { ok: false, reason: 'not-ended' };
    });
    const input = await run('reroll', { id: '1' });
    expect(answerOf(input).text).toContain(expected);
  });

  it("blames the channel for a busy reroll while the bot can't reach it", async () => {
    const row = ended();
    updateGiveaway(db, row, { accessFailures: 2 });
    vi.mocked(rerollGiveaway).mockResolvedValueOnce({ ok: false, reason: 'busy' });
    const input = await run('reroll', { id: '1' });
    expect(answerOf(input).text).toBe(
      `I can't reach <#${ids.channel}>: I need View Channel, Send Messages and Read Message History there. The reroll will work once that is fixed.`,
    );
    expect(logMod).not.toHaveBeenCalled();
  });

  it.each<[RerollResult & { ok: false }, string]>([
    [{ ok: false, reason: 'not-ended' }, "Giveaway #1 hasn't ended yet."],
    [{ ok: false, reason: 'coins' }, 'Coin prizes are paid at the draw and cannot be rerolled.'],
    [{ ok: false, reason: 'drop' }, 'cannot be rerolled'],
    [{ ok: false, reason: 'no-eligible' }, 'Nobody else can win giveaway #1'],
    [{ ok: false, reason: 'not-a-winner' }, "<@801> isn't a current winner of giveaway #1."],
    [{ ok: false, reason: 'busy' }, 'Try again in a moment.'],
  ])('explains a refused reroll (%o)', async (result, expected) => {
    ended();
    vi.mocked(rerollGiveaway).mockResolvedValueOnce(result);
    const input = await run('reroll', { id: '1', winner: user('801') });
    expect(input.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(answerOf(input)).toMatchObject({ ephemeral: true });
    expect(answerOf(input).text).toContain(expected);
    expect(logMod).not.toHaveBeenCalled();
  });

  it('redraws every winner and logs the new round', async () => {
    ended();
    vi.mocked(rerollGiveaway).mockImplementationOnce(async (_client, row) => {
      recordReroll(
        db,
        { ...row, round: 1 },
        { replaced: ['801', '802'], winners: ['803', '804'], poolHash: 'def' },
        now,
      );
      return { ok: true, replaced: ['801', '802'], winners: ['803', '804'] };
    });
    const input = await run('reroll', { id: '1' });
    expect(rerollGiveaway).toHaveBeenCalledWith(input.client, expect.objectContaining({ id: 1 }), {
      now,
      clock: Date.now,
    });
    expect(answerOf(input).text).toBe('Rerolled giveaway #1. New winners: <@803>, <@804>.');
    expect(modEvents()).toEqual([
      {
        type: 'giveaway_rerolled',
        actorId: ids.host,
        giveawayId: 1,
        prize: 'Nitro 1 month',
        channelId: ids.channel,
        replaced: ['801', '802'],
        winners: ['803', '804'],
        round: 2,
      },
    ]);
  });

  it('replaces one winner, and says when fewer could be drawn', async () => {
    ended();
    vi.mocked(rerollGiveaway).mockResolvedValueOnce({
      ok: true,
      replaced: ['801'],
      winners: ['805'],
    });
    const one = await run('reroll', { id: '1', winner: user('801') });
    expect(rerollGiveaway).toHaveBeenLastCalledWith(
      one.client,
      expect.objectContaining({ id: 1 }),
      { replace: '801', now, clock: Date.now },
    );
    expect(answerOf(one).text).toBe('<@805> replaces <@801> in giveaway #1.');

    vi.mocked(rerollGiveaway).mockResolvedValueOnce({
      ok: true,
      replaced: ['801', '802'],
      winners: ['806'],
    });
    const partial = await run('reroll', { id: '1' });
    expect(answerOf(partial).text).toContain(
      '-# Only 1 of 2 places could be redrawn: nobody else can win.',
    );
  });
});

describe('/giveaway remove', () => {
  const blockHint = '\n-# To keep them out of every giveaway, use `/settings giveaways block`.';

  it('takes an entrant out for good, refreshes the card and logs it once', async () => {
    const row = open();
    enterGiveaway(db, row, '801', 1, now);
    updateGiveaway(db, row, { nextSyncAt: now + day });
    const input = await run('remove', { id: '1', user: user('801') });
    expect(answerOf(input)).toEqual({
      text: `Removed <@801> from giveaway #1: they can't enter it again.${blockHint}`,
      ephemeral: true,
    });
    expect(entryOf(db, row, '801')).toBeUndefined();
    expect(current(row)?.nextSyncAt).toBeLessThan(now + day);
    expect(enterGiveaway(db, row, '801', 1, now + 1).kind).not.toBe('entered');
    expect(entryOf(db, row, '801')).toBeUndefined();

    const again = await run('remove', { id: '1', user: user('801') });
    expect(answerOf(again).text).toBe('<@801> is already kept out of giveaway #1.');
    expect(modEvents()).toEqual([
      {
        type: 'giveaway_entrant_removed',
        actorId: ids.host,
        giveawayId: 1,
        prize: 'Nitro 1 month',
        channelId: ids.channel,
        userId: '801',
        wasEntered: true,
      },
    ]);
  });

  it('keeps out someone who has not entered a running giveaway', async () => {
    const row = open();
    const barred = await run('remove', { id: '1', user: user('802') });
    expect(answerOf(barred).text).toBe(
      `<@802> hadn't entered giveaway #1, and now can't enter it.${blockHint}`,
    );
    expect(enterGiveaway(db, row, '802', 1, now).kind).not.toBe('entered');
    expect(modEvents()).toMatchObject([
      { type: 'giveaway_entrant_removed', giveawayId: 1, userId: '802', wasEntered: false },
    ]);
  });

  it('waits for a scheduled giveaway to open', async () => {
    scheduled('Later');
    const input = await run('remove', { id: '1', user: user('802') });
    expect(answerOf(input).text).toBe("Giveaway #1 hasn't opened yet: run this once it's running.");
    expect(logMod).not.toHaveBeenCalled();
  });

  it('leaves the entrants of an ended giveaway alone', async () => {
    const row = open();
    enterGiveaway(db, row, '801', 1, now);
    recordDraw(db, row, { winners: ['801'], entryCount: 1, poolHash: 'abc' }, now);
    const input = await run('remove', { id: '1', user: user('801') });
    expect(answerOf(input).text).toBe("Giveaway #1 is over, so its entrants can't change.");
    expect(entryOf(db, row, '801')).toBeDefined();
    expect(logMod).not.toHaveBeenCalled();
  });
});

describe('/giveaway entrants and info', () => {
  it('pages the entrants privately, with their entries', async () => {
    const row = open();
    for (let index = 1; index <= 12; index++) {
      enterGiveaway(db, row, `8${String(index).padStart(2, '0')}`, index === 11 ? 3 : 1, now);
    }
    const input = await run('entrants', { id: '1', page: 2 });
    const { text, ephemeral } = answerOf(input);
    expect(ephemeral).toBe(true);
    expect(text).toContain('<@811> · 3 entries');
    expect(text).toContain('<@812>');
    expect(text).not.toContain('<@801>');
    expect(text).toContain('Page 2 of 2');
  });

  it('shows the rules, status and winners privately', async () => {
    ended('Nitro *1* month', ['801']);
    const { text, ephemeral } = answerOf(await run('info', { id: '1' }));
    expect(ephemeral).toBe(true);
    expect(text).toContain('#1 · Nitro \\*1\\* month');
    expect(text).toContain('<@801>');
  });
});

describe('which giveaway, and who may manage it', () => {
  it('finds a giveaway by number or by a prize only it matches', async () => {
    open('Nitro 1 month');
    open('Steam key');
    open('Steam gift card');
    expect(answerOf(await run('info', { id: '#2' })).text).toContain('#2 · Steam key');
    expect(answerOf(await run('info', { id: 'nitro' })).text).toContain('#1 · Nitro 1 month');
    expect(answerOf(await run('info', { id: 'steam' })).text).toBe(
      'Pick a giveaway from the list, or type its number such as `3`.',
    );
    expect(answerOf(await run('info', { id: '9' })).text).toBe(
      'There is no giveaway #9 you can manage in this server.',
    );
  });

  it("answers a giveaway in a channel the member can't manage as if it did not exist", async () => {
    open('Steam key');
    open('Steam secret', {}, ids.otherChannel);
    const cannotView = {
      channelPermissions: { [ids.otherChannel]: PermissionFlagsBits.ManageMessages },
    };
    const hidden = answerOf(await run('end', { id: '2' }, cannotView)).text;
    expect(hidden).toBe('There is no giveaway #2 you can manage in this server.');
    expect(answerOf(await run('end', { id: '9' }, cannotView)).text).toBe(
      hidden.replace('#2', '#9'),
    );
    expect(answerOf(await run('info', { id: 'secret' }, cannotView)).text).toBe(
      'Pick a giveaway from the list, or type its number such as `3`.',
    );
    // The hidden match does not make the visible one ambiguous.
    expect(answerOf(await run('info', { id: 'steam' }, cannotView)).text).toContain(
      '#1 · Steam key',
    );
    expect(getGiveaway(db, ids.guild, 2)?.status).toBe('open');
  });

  it('tells a member who is not staff nothing about which giveaways exist', async () => {
    open();
    const member = { guildPermissions: PermissionFlagsBits.ViewChannel };
    const real = answerOf(await run('info', { id: '1' }, member)).text;
    expect(real).toContain('Only server staff');
    expect(answerOf(await run('info', { id: '9' }, member)).text).toBe(real);
    expect(answerOf(await run('info', { id: 'nitro' }, member)).text).toBe(real);
  });

  it("checks the member's permissions in the giveaway's own channel", async () => {
    open('Elsewhere', {}, ids.otherChannel);
    const denied = await run(
      'end',
      { id: '1' },
      { channelPermissions: { [ids.otherChannel]: PermissionFlagsBits.ViewChannel } },
    );
    expect(answerOf(denied).text).toBe('There is no giveaway #1 you can manage in this server.');
    // Allowed here does not matter: the giveaway is in the other channel.
    const allowed = await run('end', { id: '1' }, { channelPermissions: { [ids.channel]: 0n } });
    expect(answerOf(allowed).text).toContain('ends now');
  });

  it('lets a giveaway manager act where they can view and send', async () => {
    setGiveawaySettings(db, ids.guild, { managerRoleId: ids.manager }, now);
    open();
    const manager = { guildPermissions: 0n, memberRoles: [ids.manager] };
    const mute = await run(
      'cancel',
      { id: '1' },
      { ...manager, channelPermissions: { [ids.channel]: PermissionFlagsBits.ViewChannel } },
    );
    expect(answerOf(mute).text).toBe('There is no giveaway #1 you can manage in this server.');
    const member = await run('cancel', { id: '1' }, { guildPermissions: 0n });
    expect(answerOf(member).text).toContain('Only server staff');
    const allowed = await run(
      'cancel',
      { id: '1' },
      {
        ...manager,
        channelPermissions: {
          [ids.channel]: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages,
        },
      },
    );
    // The prompt: they may cancel it.
    expect(answerOf(allowed).text).toContain('**Cancel giveaway #1?**');
  });

  it('needs only the server-level permission once the channel is gone', async () => {
    open('Lost', {}, gone);
    expect(answerOf(await run('info', { id: '1' }, { guildPermissions: 0n })).text).toContain(
      'Only server staff',
    );
    expect(answerOf(await run('cancel', { id: '1' })).text).toContain('**Cancel giveaway #1?**');
  });

  it('refuses every change from a quarantined member, but still shows giveaways', async () => {
    const row = open();
    enterGiveaway(db, row, '801', 1, now);
    beginQuarantine(db, { guildId: ids.guild, userId: ids.host, roleIds: [], now: 1 });
    for (const [subcommand, options] of [
      ['end', {}],
      ['cancel', {}],
      ['reroll', {}],
      ['edit', { prize: 'New' }],
      ['remove', { user: user('801') }],
    ] as const) {
      const input = await run(subcommand, { id: '1', ...options });
      expect(answerOf(input).text, subcommand).toContain('Anti-nuke quarantined you');
    }
    expect(rerollGiveaway).not.toHaveBeenCalled();
    expect(current(row)).toMatchObject({ status: 'open', prize: 'Nitro 1 month' });
    expect(entryOf(db, row, '801')).toBeDefined();
    for (const subcommand of ['info', 'entrants'] as const) {
      const input = await run(subcommand, { id: '1' });
      expect(answerOf(input).text).not.toContain('quarantined');
    }
  });
});

describe('/giveaway list', () => {
  it('lists running, scheduled or ended giveaways in channels the member can read', async () => {
    open('Visible');
    open('Private', {}, ids.otherChannel);
    open('Lost', {}, gone);
    scheduled('Later');
    ended('Done');
    const member = {
      guildPermissions: 0n,
      channelPermissions: {
        [ids.channel]: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory,
        [ids.otherChannel]: PermissionFlagsBits.ViewChannel,
      },
    };
    const running = answerOf(await run('list', {}, member));
    expect(running.ephemeral).toBe(true);
    expect(running.text).toContain('#1 · Visible');
    expect(running.text).not.toMatch(/Private|Lost|Later|Done/);
    const later = answerOf(await run('list', { status: 'scheduled' }, member)).text;
    expect(later).toContain('#4 · Later');
    expect(later).not.toMatch(/Visible|Done/);
    const done = answerOf(await run('list', { status: 'ended' }, member)).text;
    expect(done).toContain('#5 · Done');
    expect(done).not.toMatch(/Visible|Later/);
  });
});

describe('/giveaway id autocomplete', () => {
  function choices(
    subcommand: string,
    typed: string,
    rest: Partial<GiveawayInteractionOptions> = {},
  ) {
    const input = giveawayInteraction({
      subcommand,
      focused: { name: 'id', value: typed },
      ...rest,
    });
    return giveawayChoices(input as never, db);
  }

  it('offers what each subcommand can act on, as `#3 · Prize (status)`', () => {
    open('Nitro 1 month');
    scheduled('Nitro later');
    ended('Nitro before');
    const cancelled = open('Nitro gone');
    updateGiveaway(db, cancelled, { status: 'cancelled' });

    expect(choices('end', '')).toEqual([{ name: '#1 · Nitro 1 month (running)', value: '1' }]);
    expect(choices('cancel', '').map((choice) => choice.value)).toEqual(['2', '1']);
    expect(choices('edit', '').map((choice) => choice.value)).toEqual(['2', '1']);
    expect(choices('reroll', '')).toEqual([{ name: '#3 · Nitro before (ended)', value: '3' }]);
    expect(choices('info', '').map((choice) => choice.name)).toEqual([
      '#4 · Nitro gone (cancelled)',
      '#3 · Nitro before (ended)',
      '#2 · Nitro later (scheduled)',
      '#1 · Nitro 1 month (running)',
    ]);
    expect(choices('info', 'later').map((choice) => choice.value)).toEqual(['2']);
    expect(choices('info', '#3').map((choice) => choice.value)).toEqual(['3']);
  });

  it('offers nothing to non-staff, and only giveaways in channels staff can manage', () => {
    open('Here');
    open('There', {}, ids.otherChannel);
    expect(choices('info', '', { guildPermissions: 0n })).toEqual([]);
    expect(
      choices('info', '', { channelPermissions: { [ids.otherChannel]: 0n } }).map(
        (choice) => choice.value,
      ),
    ).toEqual(['1']);
    const other = giveawayInteraction({
      subcommand: 'reroll',
      focused: { name: 'winner', value: '' },
    });
    expect(giveawayChoices(other as never, db)).toEqual([]);
  });

  it('caps the list at 25 and cuts a long prize to fit 100 characters', () => {
    for (let index = 0; index < 30; index++) open(`Prize ${index}`);
    expect(choices('info', '')).toHaveLength(25);
    const name = giveawayChoiceName({ id: 12, prize: `${'x'.repeat(98)}🎉🎉`, status: 'open' });
    expect(name.length).toBeLessThanOrEqual(100);
    expect(name).toMatch(/^#12 · x+… \(running\)$/u);
  });
});
