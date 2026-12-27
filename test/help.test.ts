import { container } from '@sapphire/framework';
import { ComponentType, Events, MessageFlags } from 'discord.js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createClient } from '../src/client.js';
import { openDatabase } from '../src/db/index.js';
import { aiChat } from '../src/features/ai-chat/config.js';
import {
  addAiChatChannel,
  setAiChatBypassRole,
  setAiChatEnabled,
} from '../src/features/ai-chat/index.js';
import { coinflip, wager as flipWager } from '../src/features/coinflip/config.js';
import { dice, wager as diceWager } from '../src/features/dice/config.js';
import { payoutBps as dicePayoutBps } from '../src/features/dice/rules.js';
import { bailout, cashback, chatReward, collect, daily } from '../src/features/economy/config.js';
import { payoutBps, pot, wager } from '../src/features/gamba/config.js';
import { hallOfFame, hallTiers } from '../src/features/halloffame/config.js';
import { guardNotes } from '../src/features/halloffame/eligibility.js';
import {
  helpPage,
  helpPages,
  helpTopics,
  parseTopic,
  topicAliases,
  topicPages,
} from '../src/features/help/index.js';
import { effectFamilies, effectNames, effectRegistry } from '../src/features/imaging/index.js';
import { botPermissions } from '../src/features/install/permissions.js';
import { prefixRules } from '../src/features/settings/prefix.js';
import { actionNames } from '../src/features/social/actions.js';
import { ticketLimits } from '../src/features/tickets/config.js';
import { testEnv } from './support/env.js';
import { makeButton, makeChatInput, makeSelect } from './support/interaction.js';

// Sapphire keeps global state, so share one client across the tests in this file.
let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  client = createClient(testEnv);
  await client.stores.load();
});

const json = (value: unknown) => JSON.stringify(value);
const page = (name: (typeof helpPages)[number], prefix = '?') =>
  json(helpPage(name, prefix, '1').toJSON());
const allPages = (prefix = '?') => helpPages.map((name) => page(name, prefix)).join('\n');
const n = (value: number) => value.toLocaleString('en-US');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Node {
  type: number;
  content?: string;
  components?: Node[];
  options?: { label: string; description?: string; default?: boolean; value: string }[];
}

function walk(node: Node, visit: (node: Node) => void) {
  visit(node);
  for (const child of node.components ?? []) walk(child, visit);
}

describe('help pages', () => {
  it('renders every page with the select menu, and a Home button off the home page', () => {
    for (const name of helpPages) {
      const text = page(name);
      expect(text).toContain('hp:menu:1');
      expect(text.includes('hp:home:1')).toBe(name !== 'home');
    }
  });

  it('marks the current topic as the default option, none on home', () => {
    for (const name of helpPages) {
      const defaults: string[] = [];
      walk(helpPage(name, '?', '1').toJSON() as unknown as Node, (node) => {
        for (const option of node.options ?? []) if (option.default) defaults.push(option.value);
      });
      expect(defaults).toEqual(name === 'home' ? [] : [name]);
    }
  });

  it('stays within Discord limits, with the default and the longest server prefix', () => {
    const longest = '!'.repeat(prefixRules.maxLength);
    for (const [name, prefix] of helpPages.flatMap((name) => [
      [name, '?'] as const,
      [name, longest] as const,
    ])) {
      let count = 0;
      let chars = 0;
      walk(helpPage(name, prefix, '1').toJSON() as unknown as Node, (node) => {
        count++;
        chars += node.content?.length ?? 0;
        if (node.type === ComponentType.TextDisplay) {
          expect(node.content?.length).toBeLessThanOrEqual(4000);
        }
        for (const option of node.options ?? []) {
          expect(option.label.length).toBeLessThanOrEqual(100);
          expect((option.description ?? '').length).toBeLessThanOrEqual(100);
        }
      });
      expect(count, name).toBeLessThanOrEqual(40);
      expect(chars, `${name} with ${prefix}`).toBeLessThanOrEqual(4000);
    }
  });

  it('uses the configured prefix', () => {
    const text = allPages('!');
    expect(text).toContain('!cf 100 tails');
    expect(text).toContain('!dice =12 50');
    expect(text).toContain('!bubble');
    expect(text).toContain('!caption');
    expect(text).toContain('!quote');
    expect(text).toContain('!greentext');
    expect(text).toContain('!gt');
    expect(text).toContain('!gif');
    expect(parseTopic('gif')).toBe('images');
    expect(parseTopic('quote')).toBe('images');
    expect(parseTopic('greentext')).toBe('images');
    expect(parseTopic('gt')).toBe('images');
    expect(parseTopic('av')).toBe('images');
    expect(text).not.toContain('?cf');
  });

  it('says on the home page what needs the bot in the server and what works as a user app', () => {
    const text = page('home');
    expect(text).toContain('Games, coins and server tools need Tincazz added to the server');
    expect(text).toContain(
      'Images, `/ship`, `/act`, `/remind`, `/help` and `/ping` also work as a user app',
    );
  });

  it('lists always-roles and the role command on the home page', () => {
    const text = page('home');
    expect(text).toContain('always-roles');
    expect(text).toContain('`/role` (Manage Roles)');
  });

  it('guides staff to moderation actions, case history, and opt-in logging', () => {
    const text = page('moderation');
    expect(text).toContain('/warn');
    expect(text).toContain('/case');
    expect(text).toContain('/purge');
    expect(text).toContain('/settings logs messages');
    expect(text).toContain('shows coverage');
    expect(text).toContain('original links and available attachments');
  });

  it('explains AI chat from its config, and resolves its aliases', () => {
    const text = page('aichat');
    expect(text).toContain('@-mention me');
    expect(text).toContain(`cut at ${aiChat.maxQuestionChars} characters`);
    expect(text).toContain(`${aiChat.globalPerMinute} questions a minute`);
    expect(text).toContain('/settings aichat set');
    expect(page('home')).toContain('AI chat');
    for (const word of ['ai', 'ask', 'chat', 'aichat']) expect(parseTopic(word)).toBe('aichat');
  });

  it('points admins to the private setup and documents anti-nuke access', () => {
    expect(page('home')).toContain('`/setup` (private guided setup)');
    expect(page('setup')).toContain('With Manage Server, run `/setup`');
    const text = page('moderation', '!');
    expect(text).toContain('`!help setup`');
    expect(text).toContain('Owner/top-role admin');
  });

  it('walks admins through the welcome, /setup and the permissions', () => {
    const text = page('setup', '!');
    expect(text).toContain('welcome card');
    expect(text).toContain('system channel');
    for (const step of [
      '**Logs:**',
      '**Message logging:**',
      '**Optional pages:**',
      '**Finish:**',
    ]) {
      expect(text).toContain(step);
    }
    expect(text).toContain('**ban appeals**');
    expect(text).toContain('**ticket panel**');
    expect(text).toContain('/settings show');
    expect(text).toContain('(here `!`)');
    expect(text).toContain(`exactly the ${botPermissions.length} permissions`);
    for (const alias of ['setup', 'settings', 'invite', 'permissions', 'prefix']) {
      expect(parseTopic(alias)).toBe('setup');
    }
  });

  it('documents tickets from their limits and permission lists', () => {
    const text = page('tickets');
    for (const command of [
      '/tickets setup channel:#support staff-role:@Staff',
      '/tickets panel create',
      '/tickets category add',
      '/tickets question add',
      '/tickets config transcripts',
      '/ticket close',
      '/ticket claim',
      '/ticket unclaim',
      '/ticket add user',
      '/ticket remove user',
      '/ticket rename name',
    ]) {
      expect(text).toContain(command);
    }
    expect(text).toContain(`up to ${ticketLimits.maxPanels} panels`);
    expect(text).toContain(`up to ${ticketLimits.maxCategories} ticket types`);
    expect(text).toContain(`up to ${ticketLimits.maxStaffRoles} staff roles`);
    expect(text).toContain(`up to ${ticketLimits.maxQuestions} questions`);
    expect(text).toContain(`1 to ${ticketLimits.maxOpenPerMember} open tickets`);
    expect(text).toContain(`up to ${ticketLimits.maxAutoCloseHours}, 0 is off`);
    expect(text).toContain('Create Private Threads');
    expect(text).toContain('Manage Threads');
    expect(text).toContain('Manage Channels');
    // The member gets the transcript too, so the page says so.
    expect(text).toContain('DM with the transcript');
    expect(page('home')).toContain('Tickets');
    for (const alias of ['ticket', 'tickets', 'support', 'transcript', 'transcripts']) {
      expect(parseTopic(alias)).toBe('tickets');
    }
  });

  it('explains timed bans from the duration bounds', () => {
    const text = page('moderation');
    expect(text).toContain('`/ban duration:7d`');
    expect(text).toContain('365 days');
    expect(text).toContain('sets an automatic end');
    expect(text).toContain('**View Audit Log**');
  });

  it('explains the join gate and what staff still set up', () => {
    const text = page('moderation');
    expect(text).toContain('/settings gate set channel:#verify role:@Member');
    expect(text).toContain('/role add-all');
    expect(text).toContain('up to 365 days');
    expect(text).toContain('`action:block`');
    expect(text).toContain('/settings gate clear');
  });

  it('explains ban appeals', () => {
    const text = page('moderation');
    expect(text).toContain('/settings appeals set channel:#appeals');
    expect(text).toContain('**Appeal** button');
    expect(text).toContain('**Accept and unban**');
    expect(text).toContain('first decision wins');
  });

  it('explains warning escalation from its limits', () => {
    const text = page('moderation');
    expect(text).toContain('/settings escalation add warnings:3 action:timeout duration:1d');
    expect(text).toContain('`timeout` up to 28 days');
    expect(text).toContain('up to 10 rules');
    expect(text).toContain('the warning stands');
  });

  it('documents the Hall of Fame from its config and guard notes', () => {
    const text = page('halloffame');
    expect(text).toContain(`**${hallOfFame.defaultThreshold}** or more different people`);
    expect(text).toContain(`${hallOfFame.minThreshold} to ${hallOfFame.maxThreshold}`);
    expect(text).toContain(`up to ${hallOfFame.maxImages} pictures`);
    expect(text).toContain(`up to ${hallOfFame.maxAllowedChannels}`);
    expect(text).toContain('`allow` / `disallow`');
    expect(text).toContain('leave `channel` out to pick several at once');
    expect(text).toContain('Nothing is posted until at least one channel is allowed.');
    expect(text).toContain('**people**, not reactions');
    expect(text).toContain('Messages from bots, apps and webhooks');
    expect(text).toContain('/settings halloffame set');
    // The read permissions are for the channels messages come from, not for the hall.
    expect(text).toContain('Read Message History in the channels messages come from');
    expect(text).toContain("through Discord's proxy");
    expect(text).toContain('not retroactive');
    for (const tier of hallTiers) expect(text).toContain(tier.emoji);
    // Every silent skip is explained, except the ones about the server not being set up, which
    // the staff part covers.
    const setup = ['hall-disabled', 'hall-unavailable', 'no-allowed-channels'];
    for (const note of guardNotes) {
      if (setup.includes(note.reason)) {
        expect(text, note.reason).not.toContain(`**${note.title}**`);
        continue;
      }
      expect(text, note.reason).toContain(note.text);
    }
    expect(text).toContain('**Channels that are not allowed**');
    expect(text).toContain('Attach Files');
    expect(text).toContain('Read Message History');
    for (const alias of ['halloffame', 'hall-of-fame', 'hof', 'hall', 'fame', 'starboard']) {
      expect(parseTopic(alias)).toBe('halloffame');
    }
    expect(page('home')).toContain('Hall of Fame');
    // The count is a server setting, so the summary never states one.
    expect(page('home')).not.toContain(`${hallOfFame.defaultThreshold}+`);
  });

  it('documents reminders from their limits and the aliases', () => {
    const text = page('reminders');
    expect(text).toContain('25');
    expect(text).toContain('1 hour');
    expect(text).toContain('Snooze');
    expect(text).toContain('/remind set');
    expect(text).toContain('Remind me');
    expect(text).toContain('mod log');
    expect(text).toContain('365 days');
    for (const alias of ['reminders', 'remind', 'reminder']) {
      expect(parseTopic(alias)).toBe('reminders');
    }
    expect(page('home')).toContain('Reminders');
  });

  it('lists the games with aliases and examples', () => {
    const text = page('games');
    for (const entry of [
      '/gamba',
      '?gamba 50',
      '/coinflip',
      '?cf',
      '?flip',
      '/dice',
      '?roll',
      '?dice =12 50',
    ]) {
      expect(text).toContain(entry);
    }
    for (const limits of [wager, flipWager, diceWager]) {
      expect(text).toContain(`${n(limits.minBet)} to ${n(limits.maxBet)}`);
    }
  });

  it('describes the image commands', () => {
    const text = page('images');
    for (const entry of [
      '/bubble',
      '?bubble',
      '/caption',
      '?caption',
      'Bubble message',
      'Caption message',
      '/caption message:<link>',
      '?quote',
      '/quote message:<link>',
      'Quote message',
      '/greentext',
      '?greentext',
      '?gt',
      'Greentext message',
      'avatar',
      '/avatar',
      '?av',
    ]) {
      expect(text).toContain(entry);
    }
  });

  it('lists every effect from the registry by family, and each name opens the effects page', () => {
    const text = page('effects');
    for (const name of effectNames) {
      expect(text, name).toMatch(new RegExp(`[ ,]${name}(?:[,. ]|\\\\n)`));
      expect(parseTopic(name), name).toBe('effects');
      expect(parseTopic(`?${name.toUpperCase()}`), name).toBe('effects');
    }
    const gifSentence = /, and ([a-z, ]+) need a GIF\./.exec(text)?.[1] ?? '';
    const gifOnly = gifSentence.split(/, | and /);
    expect(gifOnly).toEqual(effectNames.filter((name) => effectRegistry[name].needsAnimation));
    expect(text).toContain('Some take a value after the name');
    expect(page('effects', '!')).toContain('`!tint [colour]`');
    // A family whose every effect takes the same value is one entry.
    expect(page('effects', '!')).toContain('`!swirl [strength]` and every other warp');
    expect(text).not.toContain('`?magik [strength]`');
    for (const label of Object.values(effectFamilies)) {
      const used = effectNames.some(
        (name) => effectFamilies[effectRegistry[name].family] === label,
      );
      expect(text.includes(`**${label}:**`), label).toBe(used);
    }
    expect(parseTopic('effects')).toBe('effects');
    expect(parseTopic('effect')).toBe('effects');
  });

  it('points from the images page to the effects page', () => {
    const text = page('images', '!');
    expect(text).toContain('`/effect`');
    expect(text).toContain('`!help effects`');
    expect(text).toContain(`one of ${effectNames.length} effects`);
  });

  it('each action name opens the social page', () => {
    for (const name of actionNames) {
      expect(parseTopic(name), name).toBe('social');
      expect(parseTopic(`?${name.toUpperCase()}`), name).toBe('social');
    }
  });

  it('describes the social commands', () => {
    const text = page('social');
    for (const entry of ['/ship', '?ship', '**Ship**', '/act', '?hug', '?bonk', '?act']) {
      expect(text).toContain(entry);
    }
  });

  it('builds the coin lines from the economy config', () => {
    const text = page('coins');
    expect(text).toContain(
      `${n(daily.base)} coins plus ${n(daily.perStreakDay)} per streak day (up to ${daily.streakCap} days)`,
    );
    expect(text).toContain(`${cashback.percent}% cashback`);
    expect(text).toContain(
      `at most ${cashback.stakeShareBps / 100}% of what you staked, and ${n(cashback.max)}`,
    );
    expect(text).toContain(`${n(collect.perHour)} coins per hour`);
    expect(text).toContain(`up to ${collect.maxHours} hours`);
    expect(text).toContain(`${n(chatReward.amount)} coins per message`);
    expect(text).toContain(`every ${bailout.cooldownMs / 60_000} minutes`);
    expect(text).toContain(`under ${n(bailout.belowBalance)} coins`);
  });

  it('builds the gamba table and pot rules from the config', () => {
    const text = page('gamba');
    for (const bps of Object.values(payoutBps)) {
      if (bps > 0) expect(text).toContain(`**${bps / 10_000}x**`);
    }
    expect(text).toContain(`${n(pot.seed)}`);
    expect(text).toContain(`${pot.contributionPercent}%`);
    expect(text).toContain(`${pot.maxWinPerBet.cppTriple}x your bet`);
    expect(text).toContain('Spin again');
    expect(text).toContain('Double');
    expect(text).toContain('`/gamba` results');
    expect(text).toContain('`?gamba` reply has no buttons');
    expect(text).toContain(`${n(wager.maxBet)}`);
  });

  it('builds the coinflip and dice rules from the config', () => {
    const text = page('flipdice');
    expect(text).toContain(`${coinflip.rakePercent}% rake`);
    expect(text).toContain(`${coinflip.expiryMs.open / 1000} seconds`);
    expect(text).toContain(`${coinflip.maxLiveChallenges} open challenges`);
    expect(text).toContain(`${dice.returnBps / 100}%`);
    for (const call of [
      { kind: 'high' },
      { kind: 'seven' },
      { kind: 'exact', target: 2 },
    ] as const) {
      expect(text).toContain(`**${Number((dicePayoutBps(call) / 10_000).toFixed(2))}x**`);
    }
    for (const control of ['Roll again', 'Double', 'Change call']) {
      expect(text).toContain(control);
    }
  });

  it('lists every command, so a new one cannot skip help', () => {
    const text = allPages();
    const missing = [...client.stores.get('commands').values()]
      // A context menu alone has no slash form: the AI chat page names its menu instead.
      .filter((command) => typeof command.chatInputRun === 'function')
      .map((command) => `/${command.name}`)
      .filter((name) => !text.includes(name));
    expect(
      missing,
      'These commands are not on any /help page. Add a line to the page they belong to in src/features/help/pages/.',
    ).toEqual([]);
  });

  it('opens one page per alias', () => {
    const twice = topicAliases.filter((word, index) => topicAliases.indexOf(word) !== index);
    expect(
      twice,
      'These words are an alias twice, so one page hides the other. Each file in src/features/help/pages/ lists its own `aliases`; the page key, every effect and every action name are aliases already.',
    ).toEqual([]);
  });

  it('has a topic option and description for every topic page', () => {
    expect(topicPages.length).toBe(helpPages.length - 1);
    for (const value of topicPages) {
      expect(helpTopics[value].label.length).toBeGreaterThan(0);
    }
  });
});

describe('parseTopic', () => {
  it('is forgiving and falls back to home', () => {
    const cases: [string | undefined, string][] = [
      ['games', 'games'],
      ['Images', 'images'],
      ['  COINS ', 'coins'],
      ['gamba', 'gamba'],
      ['coinflip', 'flipdice'],
      ['dice', 'flipdice'],
      ['cf', 'flipdice'],
      ['Hall', 'halloffame'],
      ['/hof', 'halloffame'],
      ['?gamba', 'gamba'],
      ['warn', 'moderation'],
      ['ban', 'moderation'],
      ['purge', 'moderation'],
      ['cases', 'moderation'],
      ['logs', 'moderation'],
      ['gate', 'moderation'],
      ['appeals', 'moderation'],
      ['/appeal', 'moderation'],
      ['?verify', 'moderation'],
      ['/ticket', 'tickets'],
      ['Support', 'tickets'],
      ['?setup', 'setup'],
      ['settings', 'setup'],
      ['nope', 'home'],
      ['constructor', 'home'],
      ['__proto__', 'home'],
      [undefined, 'home'],
      ['', 'home'],
    ];
    for (const [input, expected] of cases) expect(parseTopic(input)).toBe(expected);
  });
});

describe('help command', () => {
  function message(content: string) {
    return {
      content,
      createdTimestamp: 1000,
      author: { bot: false, id: '1' },
      webhookId: null,
      system: false,
      guild: { id: '2', members: { me: { id: '9' }, fetchMe: async () => ({ id: '9' }) } },
      guildId: '2',
      channel: {
        id: '3',
        type: 0,
        isDMBased: () => false,
        isThread: () => false,
        permissionsFor: () => ({ has: () => true }),
      },
      client,
      reply: vi.fn(async () => ({})),
    };
  }

  async function prefixHelp(content: string) {
    const msg = message(content);
    client.emit(Events.MessageCreate, msg as never);
    await vi.waitFor(() => expect(msg.reply).toHaveBeenCalledTimes(1), { timeout: 2000 });
    return msg.reply.mock.calls[0] as unknown as [{ flags: number }];
  }

  describe('"@bot help me with ..." mentions', () => {
    const BOT = '123456789012345678';
    const command = () =>
      client.stores.get('commands').get('help') as unknown as {
        messageRun(message: unknown, args: unknown): Promise<unknown>;
      };
    const args = (word?: string) => ({ pickResult: async () => ({ unwrapOr: () => word }) });
    const asked = (content: string) => ({
      ...message(content),
      channelId: '3',
      client: { user: { id: BOT } },
    });

    function aiChatOn(on: boolean) {
      container.db = openDatabase(':memory:');
      setAiChatEnabled(container.db, '2', true, 1);
      container.aiChat = on
        ? ({ apiKey: 'k', model: 'm', capPico: 1, fetch, limits: {} } as never)
        : undefined;
    }
    afterEach(() => {
      container.aiChat = undefined;
    });

    it('stays silent when AI chat will answer it, and still answers "@bot help" and a topic', async () => {
      aiChatOn(true);
      const sentence = asked(`<@${BOT}> help me with this code`);
      await command().messageRun(sentence, args('me'));
      expect(sentence.reply).not.toHaveBeenCalled();
      for (const [content, word] of [
        [`<@${BOT}> help`, undefined],
        [`<@${BOT}> help coins`, 'coins'],
      ] as const) {
        const claimed = asked(content);
        await command().messageRun(claimed, args(word));
        expect(claimed.reply, content).toHaveBeenCalledTimes(1);
      }
      const prefixed = asked('?help me with this code');
      await command().messageRun(prefixed, args('me'));
      expect(prefixed.reply).toHaveBeenCalledTimes(1);
    });

    it('leaves "@bot help me ..." to AI chat outside the listed channels only for a bypass role holder', async () => {
      aiChatOn(true);
      addAiChatChannel(container.db, '2', 'elsewhere', 1);
      setAiChatBypassRole(container.db, '2', 'ai-guy', 1);
      const holder = {
        ...asked(`<@${BOT}> help me with this code`),
        member: { roles: { cache: new Set(['ai-guy']) } },
      };
      await command().messageRun(holder, args('me'));
      expect(holder.reply).not.toHaveBeenCalled();
      const other = {
        ...asked(`<@${BOT}> help me with this code`),
        member: { roles: { cache: new Set(['someone']) } },
      };
      await command().messageRun(other, args('me'));
      expect(other.reply).toHaveBeenCalledTimes(1);
    });

    it('shows the help card when AI chat cannot answer: no key, or the server has it off', async () => {
      aiChatOn(false);
      const noKey = asked(`<@${BOT}> help me with this code`);
      await command().messageRun(noKey, args('me'));
      expect(noKey.reply).toHaveBeenCalledTimes(1);

      aiChatOn(true);
      setAiChatEnabled(container.db, '2', false, 2);
      const off = asked(`<@${BOT}> help me with this code`);
      await command().messageRun(off, args('me'));
      expect(off.reply).toHaveBeenCalledTimes(1);
    });
  });

  it('?help replies publicly with the home page', async () => {
    const [options] = await prefixHelp('?help');
    expect(json(options)).toContain('Tincazz help');
    expect(json(options)).toContain('hp:menu:1');
    expect(options.flags & MessageFlags.IsComponentsV2).toBeTruthy();
    expect(options.flags & MessageFlags.Ephemeral).toBeFalsy();
  });

  it('?help gamba opens that page, an unknown topic opens home', async () => {
    const [gamba] = await prefixHelp('?help gamba');
    expect(json(gamba)).toContain('Payouts');
    const [unknown] = await prefixHelp('?help whatever');
    expect(json(unknown)).toContain('Tincazz help');
  });

  it('/help replies with home, ephemeral', async () => {
    const interaction = makeChatInput(client, { commandName: 'help', userId: '1' });
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1), { timeout: 2000 });
    const [options] = interaction.reply.mock.calls[0] as unknown as [{ flags: number }];
    expect(json(options)).toContain('Tincazz help');
    expect(options.flags & MessageFlags.Ephemeral).toBeTruthy();
  });

  it('/help topic:dice-ish choice opens that page', async () => {
    const interaction = makeChatInput(client, {
      commandName: 'help',
      userId: '1',
      options: { topic: 'flipdice' },
    });
    client.emit(Events.InteractionCreate, interaction as never);
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(json(interaction.reply.mock.calls[0])).toContain('Coinflip & dice');
  });
});

describe('help components', () => {
  async function click(interaction: ReturnType<typeof makeButton | typeof makeSelect>) {
    client.emit(Events.InteractionCreate, interaction as never);
    await wait(100);
  }

  it('moves the owner to the chosen page in place', async () => {
    const interaction = makeSelect(client, {
      customId: 'hp:menu:1',
      userId: '1',
      values: ['gamba'],
    });
    await click(interaction);
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(json(interaction.update.mock.calls[0])).toContain('Payouts');
  });

  it('returns the owner home with the button', async () => {
    const interaction = makeButton(client, { customId: 'hp:home:1', userId: '1' });
    await click(interaction);
    expect(json(interaction.update.mock.calls[0])).toContain('Tincazz help');
  });

  it('gives someone else the page as their own ephemeral card', async () => {
    const interaction = makeSelect(client, {
      customId: 'hp:menu:1',
      userId: '5',
      values: ['coins'],
    });
    await click(interaction);
    expect(interaction.update).not.toHaveBeenCalled();
    const [options] = interaction.reply.mock.calls[0] as unknown as [{ flags: number }];
    expect(json(options)).toContain('hp:menu:5');
    expect(json(options)).toContain('hp:home:5');
    expect(options.flags & MessageFlags.Ephemeral).toBeTruthy();
    expect(options.flags & MessageFlags.IsComponentsV2).toBeTruthy();
  });

  it('ignores undecodable and mismatched interactions', async () => {
    const ignored = [
      makeButton(client, { customId: 'hp:nope:1', userId: '1' }),
      makeButton(client, { customId: 'hp:home:abc', userId: '1' }),
      makeButton(client, { customId: 'hp:menu:1', userId: '1' }),
      makeSelect(client, { customId: 'hp:menu:1', userId: '1', values: ['nope'] }),
      makeSelect(client, { customId: 'hp:menu:1', userId: '1', values: ['home'] }),
      makeSelect(client, { customId: 'hp:home:1', userId: '1', values: ['gamba'] }),
    ];
    for (const interaction of ignored) {
      await click(interaction);
      expect(interaction.reply).not.toHaveBeenCalled();
      expect(interaction.update).not.toHaveBeenCalled();
    }
  });
});
