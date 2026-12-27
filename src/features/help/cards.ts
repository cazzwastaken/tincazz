import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { aiChat } from '../ai-chat/config.js';
import { antinukeLimits } from '../antinuke/config.js';
import { coinflip, wager as flipWager } from '../coinflip/config.js';
import { dice, wager as diceWager } from '../dice/config.js';
import { payoutBps as dicePayoutBps } from '../dice/rules.js';
import { durationText, moderationDurations } from '../duration/index.js';
import { bailout, cashback, chatReward, collect, daily } from '../economy/config.js';
import type { BetLimits } from '../gamba/bet.js';
import { payoutBps, pot, wager } from '../gamba/config.js';
import { threeOfAKindOdds } from '../gamba/index.js';
import { outcomeEmoji } from '../gamba/outcomes.js';
import { gateLimits } from '../gate/config.js';
import { giveaway, giveawayDurationHint, maxLoyaltyEntries } from '../giveaways/config.js';
import { hallOfFame, hallTiers } from '../halloffame/config.js';
import { guardNotes } from '../halloffame/eligibility.js';
import { limits } from '../imaging/config.js';
import { paramName } from '../imaging/effect-params.js';
import { effectFamilies, effectNames, effectRegistry } from '../imaging/effect-registry.js';
import { maxPipeSteps } from '../imaging/pipe.js';
import { pipeSeparator } from '../imaging/pipe-args.js';
import { quoteThemeNames, quoteThemes } from '../imaging/quote-themes.js';
import { templateText } from '../imaging/templates/args.js';
import { frameStyles } from '../imaging/templates/frame.js';
import { watermarkStyles } from '../imaging/templates/watermark.js';
import { botPermissions } from '../install/permissions.js';
import { escalationLimits } from '../moderation/escalation-rules.js';
import { reminderLimits } from '../reminders/config.js';
import { actionNames } from '../social/actions.js';
import {
  manageChannels,
  panelPermissions,
  threadPermissions,
  ticketAccess,
  ticketLimits,
} from '../tickets/config.js';
import { accents, coins } from '../ui/index.js';
import { encodeHelpMenuId, encodeHelpPageId } from './custom-ids.js';
import { type HelpPage, topicInfo, topicPages } from './topics.js';

const betRange = ({ minBet, maxBet, defaultBet }: BetLimits) =>
  `${coins(minBet)} to ${coins(maxBet)} (${coins(defaultBet)} if you leave it out)`;

/** A payout multiplier from basis points: 20,000 -> `2x`, 59,400 -> `5.94x`. */
const times = (bps: number) => `${Number((bps / 10_000).toFixed(2))}x`;

const minutes = (ms: number) => ms / 60_000;
const seconds = (ms: number) => ms / 1000;

const betNote = 'Bets can be a number, `all`, `half` or `2.5k`.';

interface Page {
  title: string;
  body: string[];
}

function home(prefix: string): Page {
  return {
    title: '# 📖 Tincazz help',
    body: [
      `Pick a topic below to dive in. Prefix commands use \`${prefix}\`, and every game also works as a slash command.\nGames, coins and server tools need Tincazz added to the server. Images, \`/ship\`, \`/act\`, \`/remind\`, \`/help\` and \`/ping\` also work as a user app.`,
      ...topicPages.map(
        (page) =>
          `### ${topicInfo[page].emoji} ${topicInfo[page].label}\n${homeSummary(page, prefix)}`,
      ),
      `-# Also: \`/ping\`, \`/help\`, \`/remind\` (personal reminders, also \`${prefix}remind\`). Members: \`/ticket\` (close or handle the ticket you are in). Admins: \`/setup\` (private guided setup), \`/tickets\` (support ticket panels), \`/settings\` (prefix, log channels, auto-roles, always-roles, jackpot role, game channels, AI chat, honeypot, join gate, Hall of Fame), \`/role\` (Manage Roles) and \`/eco\`.`,
    ],
  };
}

function homeSummary(page: Exclude<HelpPage, 'home'>, prefix: string): string {
  switch (page) {
    case 'games':
      return `\`/gamba\`, \`/coinflip\`, \`/dice\` and their \`${prefix}\` forms`;
    case 'images':
      return 'Add bubbles or captions, make memes, apply effects, pet avatars, quote messages, or convert images to GIF';
    case 'effects':
      return `${effectNames.length} effects for images and GIFs, e.g. \`${prefix}deepfry\`, \`${prefix}spin\` or \`${prefix}tint blue\`, or several at once with \`${prefix}pipe\``;
    case 'social':
      return 'Ship two people, or hug, slap, bonk and more as an animated GIF';
    case 'templates':
      return 'Triggered, wanted posters, jail, RIP, parody watermarks and frames for any avatar';
    case 'coins':
      return `Earn ${coins(daily.base)}+ a day, check your balance and the leaderboard`;
    case 'gamba':
      return `Three reels, a ${times(payoutBps.cppTriple)} jackpot and a pot of ${coins(pot.seed)}+`;
    case 'flipdice':
      return 'Flip against the bot or a member, or call the roll of two dice';
    case 'giveaways':
      return 'Enter, host and find current giveaways in this server';
    case 'halloffame':
      return 'A message enough people react to is kept in the Hall of Fame channel';
    case 'reminders':
      return 'Get a reminder in a channel or by DM, once or repeating';
    case 'tickets':
      return 'Talk to the staff in a private ticket opened from a panel';
    case 'setup':
      return 'What admins run first: `/setup`, `/settings show` and the bot permissions';
    case 'moderation':
      return 'Staff actions, case history, channel controls, and logs';
    case 'aichat':
      return 'Mention me with a question and get a short answer';
  }
}

function games(prefix: string): Page {
  return {
    title: '# 🎰 Games',
    body: [
      [
        `### 🍒 Gamba`,
        `\`/gamba [bet]\` or \`${prefix}gamba [bet]\`, e.g. \`${prefix}gamba 50\``,
        `Bet ${betRange(wager)}. Three reels, win on pairs and triples. See **Gamba** for the payouts.`,
      ].join('\n'),
      [
        '### 🪙 Coinflip',
        `\`/coinflip bot|challenge|open\` or \`${prefix}coinflip\` (aliases \`${prefix}cf\`, \`${prefix}flip\`), e.g. \`${prefix}cf 100 tails\``,
        `Bet ${betRange(flipWager)}. Against the bot, a member, or anyone.`,
      ].join('\n'),
      [
        '### 🎲 Dice',
        `\`/dice [bet] [on]\` or \`${prefix}dice\` (alias \`${prefix}roll\`), e.g. \`${prefix}dice =12 50\``,
        `Bet ${betRange(diceWager)}. Call high, low, seven, doubles or an exact total.`,
      ].join('\n'),
      `-# ${betNote} Games may be limited to certain channels by the admins.`,
    ],
  };
}

/** `a`, `a and b`, `a, b and c`. */
function andList(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** Every effect by family, from the registry, one line each: `**Mirror:** haah, waaw, ...`. */
function effectFamilyLines(): string {
  return Object.entries(effectFamilies)
    .flatMap(([family, label]) => {
      const names = effectNames.filter((name) => effectRegistry[name].family === family);
      return names.length === 0 ? [] : [`**${label}:** ${names.join(', ')}`];
    })
    .join('\n');
}

/**
 * The effects that take a value, one entry each, but a family whose every effect takes the same
 * kind of value (all warps take a strength) as one: `` `?swirl [strength]` and every other warp ``.
 */
function valuedEffects(prefix: string): string[] {
  return Object.entries(effectFamilies).flatMap(([family, label]) => {
    const names = effectNames.filter((name) => effectRegistry[name].family === family);
    const params = names.map((name) => effectRegistry[name].param);
    const first = names[0];
    const shared = params[0] && paramName(params[0]);
    if (first && shared && names.length > 2 && params.every((p) => p && paramName(p) === shared)) {
      return [`\`${prefix}${first} [${shared}]\` and every other ${label.toLowerCase()}`];
    }
    return names.flatMap((name) => {
      const { param } = effectRegistry[name];
      return param ? [`\`${prefix}${name} [${paramName(param)}]\``] : [];
    });
  });
}

/** `/pipe`: several effects chained, with examples written with the pipe separator. */
function pipeSection(prefix: string): string {
  const chain = (...steps: string[]) => `\`${prefix}pipe ${steps.join(` ${pipeSeparator} `)}\``;
  return [
    '### 🔗 Pipe',
    `\`/pipe\` or \`${prefix}pipe <effect> [value] ${pipeSeparator} <effect> [value]...\` chains up to ${maxPipeSteps} effects, each changing what the one before made, e.g. ${chain('deepfry', 'swirl 5', 'speed')}. \`/pipe\` completes the last effect as you type.`,
    `An effect can come twice (${chain('speed', 'speed')} plays it faster still), and a moving one turns a still image into a GIF for the effects after it: ${chain('spin', 'rainbow')}.`,
  ].join('\n');
}

function effectsPage(prefix: string): Page {
  const valued = valuedEffects(prefix);
  const gifOnly = effectNames.filter((name) => effectRegistry[name].needsAnimation);
  const needsGif = gifOnly.length > 0 ? `, and ${andList(gifOnly)} need a GIF` : '';
  return {
    title: '# ✨ Effects',
    body: [
      [
        `\`/effect\` or \`${prefix}effect <name> [value] [link | @user]\` (or just \`${prefix}<name>\`) changes an image, GIF or avatar. Attach one, paste a link, name a user, or **reply** to an image, e.g. \`${prefix}deepfry\` or \`${prefix}spin @user\`. \`/effect\` suggests the effects and their values as you type.`,
      ].join('\n'),
      ['### By family', effectFamilyLines()].join('\n'),
      [
        '### Values',
        `Some take a value after the name (left out, a default is used): ${valued.join(', ')}, e.g. \`${prefix}tint blue\`, \`${prefix}tint #ff8800\`, \`${prefix}swirl 10\` or \`${prefix}rotate -90\`.`,
        `\`uncaption\` cuts off a caption bar${needsGif}. The moving ones and the warps turn a still image into a short looping GIF.`,
      ].join('\n'),
      pipeSection(prefix),
      '-# Large images may be resized and large animations may lose frames.',
    ],
  };
}

function images(prefix: string): Page {
  return {
    title: '# 🖼️ Images',
    body: [
      [
        '### 💬 Speech bubble',
        `\`/bubble\` or \`${prefix}bubble [style]\` puts a speech bubble on an image or GIF.`,
        `Attach one, paste a link, name a user to use their avatar, or **reply** to any message: text becomes a Discord-style screenshot. E.g. reply with \`${prefix}bubble white\`.`,
        'Or right-click a message, then **Apps**, then **Bubble message**, or use `/bubble message:<link>`.',
      ].join('\n'),
      [
        '### 🏷️ Caption',
        `\`/caption\` or \`${prefix}caption <text>\` adds a white caption bar above an image or GIF.`,
        `Same sources as the bubble, e.g. \`${prefix}caption when the build passes\`, or **reply** to a message with it: text becomes a screenshot under the caption.`,
        'Or right-click a message, then **Apps**, then **Caption message** (it asks for the text), or use `/caption message:<link>`.',
      ].join('\n'),
      [
        '### 📜 Quote',
        `Turns a member's message into an inspirational quote GIF, with their avatar and name. **Reply** to it with \`${prefix}quote\`, use \`${prefix}quote <link>\` or \`/quote message:<link>\`, or right-click it, then **Apps**, then **Quote message**.`,
        `**Themes**: ${quoteThemeNames.map((name) => quoteThemes[name].label).join(', ')}. Add one with \`/quote theme:\` or \`${prefix}quote sunset\`; the **Next** and **Surprise me** buttons under a quote restyle it (only for whoever made it).`,
        `**Chains**: \`/quote chain:3\` or \`${prefix}quote chain\` also quotes the messages it replies to, as one conversation (up to ${limits.quoteChainMessages} messages).`,
        `Only messages people wrote can be quoted, not bots or webhooks (up to ${limits.quoteChars} characters and ${limits.quoteLines} lines); images in them are left out.`,
      ].join('\n'),
      [
        '### Greentext',
        `\`/greentext\` or \`${prefix}greentext [link] <text>\` (alias \`${prefix}gt\`) makes a 4chan-style GIF. Upload an image, use a supported link, or leave it out to use your avatar.`,
        `**Reply** with \`${prefix}gt\` to use the message's text and image (or its author's avatar). Type your own text to replace theirs. Or right-click a message, then **Apps**, then **Greentext message**, or use \`/greentext message:<link>\` in that channel.`,
      ].join('\n'),
      [
        '### Avatar',
        `\`/avatar [user]\` or \`${prefix}avatar [@user]\` (alias \`${prefix}av\`) sends an avatar as a GIF to save (animated avatars stay animated). **Reply** to a message with it for its author's avatar, or right-click a user, then **Apps**, then **Avatar**.`,
      ].join('\n'),
      [
        '### ✨ Effects',
        `\`/effect\` or \`${prefix}effect <name> [value] [link | @user]\` (or just \`${prefix}<name>\`) changes an image or GIF with one of ${effectNames.length} effects. E.g. \`${prefix}deepfry\`, or **reply** to an image with \`${prefix}spin\`. \`/pipe\` or \`${prefix}pipe\` chains up to ${maxPipeSteps}: \`${prefix}pipe deepfry ${pipeSeparator} swirl 5\`. \`${prefix}help effects\` lists them all.`,
      ].join('\n'),
      [
        '### 📢 Motivate & meme',
        `\`/motivate\` or \`${prefix}motivate [link] <top> | <bottom>\` makes a demotivational poster.`,
        `\`/meme\` or \`${prefix}meme [link] <top> | <bottom>\` puts white outlined text on the image, e.g. \`${prefix}meme one does not | simply\`.`,
      ].join('\n'),
      [
        '### 🐾 Pet',
        `\`/petpet [user]\` or \`${prefix}petpet [@user | link]\` (aliases \`${prefix}pet\`, \`${prefix}pat\`) pets an avatar or image as a GIF. **Reply** to a message to pet its author, or right-click a user, then **Apps**, then **Pet**. \`/hand\` or \`${prefix}hand\` pats with a cartoon hand instead.`,
      ].join('\n'),
      [
        '### Convert to GIF',
        `Use \`/gif\` with an attachment or link, or \`${prefix}gif\` with an attachment, link or reply to an image. Or right-click a message, then **Apps**, then **Convert to GIF**. Save the returned \`image.gif\` attachment.`,
      ].join('\n'),
      '-# Links work from Discord, Tenor and Giphy. Large images may be resized and large animations may lose frames.',
    ],
  };
}

function socialPage(prefix: string): Page {
  return {
    title: '# 💞 Social',
    body: [
      [
        '### 💘 Ship',
        `\`/ship user [other]\` or \`${prefix}ship @user [@user]\` shows a love percentage, a couple name and a verdict on a card with both avatars.`,
        `One user ships them with you, two ship them with each other. **Reply** to someone with \`${prefix}ship\`, or right-click a user, then **Apps**, then **Ship**.`,
        'A pair always gets the same result, whichever way round you ask. 100% is rare.',
      ].join('\n'),
      [
        '### 🤗 Actions',
        `\`/act <action> user\` or \`${prefix}<action> @user\` (or **reply** to someone with it) plays a short animated GIF of your avatars: ${actionNames.map((name) => `\`${prefix}${name}\``).join(', ')}.`,
        `\`${prefix}act <action> @user\` works too. Do a kind one to yourself and I do it to you instead.`,
        `In a server with me, each one is counted from you to them (once a minute per person and action at most). \`/act stats user\` or \`${prefix}act stats @user\` shows your counts with someone.`,
      ].join('\n'),
    ],
  };
}

function templatesPage(prefix: string): Page {
  return {
    title: '# 🪧 Avatar templates',
    body: [
      `Each uses your avatar unless you pick a \`user\`, attach an image or paste a link. With the \`${prefix}\` form, **reply** to a message to use its image, or its author. GIFs stay animated.`,
      [
        '### 😤 Triggered',
        `\`/triggered [user]\` or \`${prefix}triggered [@user | link]\` shakes it, red-hot, over a TRIGGERED banner.`,
      ].join('\n'),
      [
        '### 🤠 Wanted',
        `\`/wanted [user] [reward] [name]\` or \`${prefix}wanted [@user | link] [name |] [reward]\`, e.g. \`${prefix}wanted @someone 5 cookies\` or \`${prefix}wanted my cat | 2.5m\`. A number is in dollars; with no reward everyone has their own fixed bounty.`,
      ].join('\n'),
      [
        '### ⛓️ Jail',
        `\`/jail [user]\` or \`${prefix}jail [@user | link]\` puts it behind bars, in greyscale.`,
      ].join('\n'),
      [
        '### 🪦 RIP',
        `\`/rip [user] [epitaph] [name]\` or \`${prefix}rip [@user | link] [name |] [epitaph]\`: a headstone with the name, the account's years and last words (up to ${templateText.epitaph.chars} characters).`,
      ].join('\n'),
      [
        '### 💧 Watermark',
        `\`/watermark\` or \`${prefix}watermark <style>\` (or just \`${prefix}<style>\`): ${watermarkStyles.join(', ')}. Parodies drawn as text, no logos, not affiliated with these services.`,
      ].join('\n'),
      [
        '### 🖼️ Frame',
        `\`/frame\` or \`${prefix}frame <style> [@user | link] [caption]\`: ${frameStyles.join(', ')}. The caption is the painting's title, the polaroid's note or the TV's subtitle (up to ${templateText.caption.chars} characters).`,
      ].join('\n'),
      '-# Links work from Discord, Tenor and Giphy. Long animations may lose frames.',
    ],
  };
}

function coinsPage(prefix: string): Page {
  return {
    title: '# 🪙 Coins',
    body: [
      [
        '### Earn',
        `\`/daily\`: ${coins(daily.base)} coins plus ${coins(daily.perStreakDay)} per streak day (up to ${daily.streakCap} days)`,
        `Plus ${cashback.percent}% cashback on yesterday's gambling losses (at most ${cashback.stakeShareBps / 100}% of what you staked, and ${coins(cashback.max)})`,
        `\`/collect\`: ${coins(collect.perHour)} coins per hour, stacking for up to ${collect.maxHours} hours`,
        `Also \`${prefix}daily\`, \`${prefix}collect\` and \`${prefix}bailout\`. The daily card has **Collect** and **Remind me** (a DM when your next daily opens).`,
        `Chatting: ${coins(chatReward.amount)} coins per message, at most once every ${seconds(chatReward.cooldownMs)} seconds`,
      ].join('\n'),
      [
        '### Broke?',
        `\`/bailout\`: ${coins(bailout.base)} coins plus ${coins(bailout.perStreakDay)} per daily streak day when you hold under ${coins(bailout.belowBalance)} coins, every ${minutes(bailout.cooldownMs)} minutes`,
      ].join('\n'),
      [
        '### Where you stand',
        `\`/balance\` (or \`${prefix}bal\`, \`${prefix}balance\`): your coins`,
        '`/coins history`: privately see your latest 10 coin changes in this server',
        `\`/stats\` (or \`${prefix}stats\`, \`${prefix}rank\`, \`${prefix}profile\`, with a mention for someone else's): your profile and recent plays`,
        'Right-click a user, then **Apps**, then **Balance** or **Stats**, to see theirs.',
        `\`/leaderboard\` (or \`${prefix}top\`, \`${prefix}lb\`, \`${prefix}leaderboard\`, then a board such as \`dice\` or \`jackpots\`): the richest players and more boards`,
        'Staff with Manage Server: `/eco give` or `/eco take` changes a member’s coins, with a reason.',
      ].join('\n'),
    ],
  };
}

function gambaPage(prefix: string): Page {
  const yt = outcomeEmoji('head');
  const python = outcomeEmoji('python');
  const cpp = outcomeEmoji('cpp');
  const jackpotOdds = threeOfAKindOdds(['cpp', 'cpp', 'cpp']);
  const pythonOdds = threeOfAKindOdds(['python', 'python', 'python']);
  const share = pot.shareBps.pythonTriple / 100;
  return {
    title: '# 🍒 Gamba',
    body: [
      `\`/gamba [bet]\` or \`${prefix}gamba [bet]\`. Bet ${betRange(wager)}.`,
      [
        '### Payouts (times your bet)',
        `${yt}${yt} any pair of the usual emotes: **${times(payoutBps.ytPair)}**`,
        `${python}${python} python pair: **${times(payoutBps.pythonPair)}**`,
        `${cpp}${cpp} cpp pair: **${times(payoutBps.cppPair)}**`,
        `${yt}${yt}${yt} any triple of the usual emotes: **${times(payoutBps.ytTriple)}**`,
        `${python}${python}${python} python triple (1 in ${coins(pythonOdds ?? 0)}): **${times(payoutBps.pythonTriple)}** + ${share}% of the pot above ${coins(pot.seed)}, up to ${pot.maxWinPerBet.pythonTriple}x your bet`,
        `${cpp}${cpp}${cpp} **JACKPOT** (1 in ${coins(jackpotOdds ?? 0)}): **${times(payoutBps.cppTriple)}** + the pot, up to ${pot.maxWinPerBet.cppTriple}x your bet, and the server's jackpot role if staff set one`,
      ].join('\n'),
      [
        '### The pot',
        `It starts at ${coins(pot.seed)}. Bets over ${coins(pot.contributionAbove)} add ${pot.contributionPercent}% to it, and coinflip and dice feed it too.`,
        `Bets under ${coins(pot.fullShareBet)} win a proportional share of it; the rest stays for the next player.`,
      ].join('\n'),
      `-# \`/gamba\` results have **Spin again**, which repeats your bet, and **Double**, which doubles it when you can afford twice the bet and it stays within ${coins(wager.maxBet)}. A press updates that card with the new result, and you can press as fast as you like. The \`${prefix}gamba\` reply has no buttons.`,
    ],
  };
}

/** `=2 or =12: 35.64x`-style lines: the exact totals grouped by what they pay. */
function exactLines(): string[] {
  const groups = new Map<number, number[]>();
  for (let total = 2; total <= 12; total++) {
    if (total === 7) continue;
    const bps = dicePayoutBps({ kind: 'exact', target: total });
    groups.set(bps, [...(groups.get(bps) ?? []), total]);
  }
  return [...groups.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(
      ([bps, totals]) => `\`${totals.map((total) => `=${total}`).join('` `')}\`: **${times(bps)}**`,
    );
}

function flipDice(prefix: string): Page {
  const hi = dicePayoutBps({ kind: 'high' });
  const seven = dicePayoutBps({ kind: 'seven' });
  const doubles = dicePayoutBps({ kind: 'doubles' });
  return {
    title: '# 🎲 Coinflip & dice',
    body: [
      [
        '### 🪙 Coinflip',
        `\`/coinflip\` or \`${prefix}cf [bet] [heads|tails]\`. Bet ${betRange(flipWager)}.`,
        `**bot**: flip against the bot, e.g. \`${prefix}cf 100 tails\``,
        `**challenge**: \`/coinflip challenge @member\` or \`${prefix}cf @member 100\`, open for ${seconds(coinflip.expiryMs.challenge)} seconds`,
        `Or right-click a member, then **Apps**, then **Coinflip challenge** (${coins(flipWager.defaultBet)} coins on heads).`,
        `**open**: \`${prefix}cf open 100\`, anyone can accept within ${seconds(coinflip.expiryMs.open)} seconds`,
        `The winner takes both stakes minus a ${coinflip.rakePercent}% rake that goes to the gamba pot (against the bot the rake comes off a win only). Challenge results have a **Rematch** button. You can have up to ${coinflip.maxLiveChallenges} open challenges per server.`,
      ].join('\n'),
      [
        '### 🎲 Dice',
        `\`/dice\` or \`${prefix}dice [bet] [call]\`, e.g. \`${prefix}dice =12 50\`. Bet ${betRange(diceWager)}.`,
        `\`high\` (8-12) or \`low\` (2-6): **${times(hi)}**`,
        `\`seven\`: **${times(seven)}** · \`doubles\`: **${times(doubles)}**`,
        `Exact total (\`=2\` to \`=12\`, not 7): ${exactLines().join(' · ')}`,
        `Payouts return ${dice.returnBps / 100}% on average. The ${dice.edgePercent}% edge feeds the gamba pot.`,
        '**Roll again** repeats the roll, **Double** doubles the bet (up to the maximum) and **Change call** picks the call for the next roll (the card shows `Next:`). Only the player who rolled can use them.',
      ].join('\n'),
      `-# ${betNote}`,
    ],
  };
}

function giveawaysPage(): Page {
  return {
    title: '# 🎁 Giveaways',
    body: [
      [
        '### Entering',
        `Press **${giveaway.emoji} ${giveaway.labels.enter}** on the giveaway card. If you can't enter, a private checklist shows each rule you meet or miss (roles, account age, time in the server, boosting). **${giveaway.labels.entrants}** lists who entered and **${giveaway.labels.details}** shows the rules and your odds.`,
        `Some roles give bonus entries (up to +${giveaway.maxBonusTotal}). Press **${giveaway.labels.leave}** on the private answer to leave before the end; leaving the server leaves its giveaways too.`,
        `A giveaway with the **loyalty bonus** adds up to +${maxLoyaltyEntries} entries for time in the server, messages sent and messages during the giveaway. Everyone who enters can still win.`,
        `A **drop** has a **${giveaway.labels.grab}** button: the first people to press it win, and a spot can't be given back.`,
      ].join('\n'),
      [
        '### Winning',
        'Winners are drawn at random, weighted by entries, and each is checked again (still in the server, still meeting the rules). The card shows them and a reply pings them.',
        `Coin prizes are paid at once. If the giveaway has a claim window, press **${giveaway.labels.claim}** under the announcement in time, or your place is drawn again (up to ${giveaway.maxClaimRedraws} redraws).`,
      ].join('\n'),
      [
        '### Hosting',
        `Staff with Manage Messages (or the server's giveaway manager role) run \`/giveaway create\` with a prize and a duration, up to ${giveaway.maxWinners} winners, role and age rules, bonus entries, a loyalty bonus, a claim window, coins, a winner role, a later start or a repeat (never with coins). ${giveawayDurationHint}`,
        '`/giveaway drop` posts a first-come drop. `end`, `cancel`, `reroll`, `edit`, `entrants`, `remove` and `info` manage one; `/settings giveaways` sets the manager role, the ping role, winner DMs, the loyalty default and the blocklist.',
        '`/giveaway list` shows running, scheduled or ended giveaways in channels you can see.',
      ].join('\n'),
    ],
  };
}

function remindersPage(prefix: string): Page {
  const snoozes = reminderLimits.snoozesMs.map((ms) => durationText(ms)).join(', ');
  return {
    title: '# ⏰ Reminders',
    body: [
      [
        '`/remind set in:2h text:stretch` sets a reminder. Times can combine units (`1h30m`, `2d 4h`) from 1 minute to ' +
          `${durationText(reminderLimits.maxDelayMs)}. The text can be up to ${reminderLimits.maxTextLength} characters.`,
        `\`${prefix}remind 2h stretch\` does the same (glue the time: \`2h\`, not \`2 h\`). Add \`dm\` or \`here\` first to choose where: \`${prefix}remind dm 1h read\`.`,
        `\`/remind list\` shows your pending reminders privately. \`/remind cancel\` (or \`${prefix}remind cancel <number>\`) removes one.`,
      ].join('\n'),
      [
        '**Where it arrives:** `where:channel` or `where:dm`. Set in a server with the bot it posts in that channel by default, anywhere else it comes by DM. Only you are pinged.',
        'If you left, are timed out, or you or the bot can no longer post there, it comes by DM instead.',
      ].join('\n'),
      [
        '**Repeating:** add `every:1d` to `/remind set` (slash only). It repeats at least every ' +
          `${durationText(reminderLimits.minIntervalMs)}. If a repeating reminder has to fall back to a DM, it stops.`,
        `**Snooze:** a one-off reminder has Snooze buttons (${snoozes}), a repeating one a Stop button. Only you can press them. Delivered reminders stay snoozable for ${durationText(reminderLimits.keepDeliveredMs)}.`,
      ].join('\n'),
      '**Remind me:** right-click a message, Apps, **Remind me**. It asks when and for an optional note, and links back to the message.',
      `-# You can have ${reminderLimits.maxPendingPerUser} pending reminders. A reminder posted in a channel is recorded in the server's mod log (text, channel and time).`,
    ],
  };
}

/** The tier ladder as words, from the config: `⭐ at the threshold, 🌟 from 2x, ...`. */
function tierLadder(): string {
  return hallTiers
    .map((tier, index) => {
      const from = hallTiers[index - 1]?.below;
      return from === undefined ? `${tier.emoji} at the threshold` : `${tier.emoji} from ${from}x`;
    })
    .join(', ');
}

/** Guards about the server's setup, not about a message: the staff part explains them. */
const hallSetupReasons = new Set(['hall-disabled', 'hall-unavailable', 'no-allowed-channels']);

/** The automatic skips, one line each, from the same notes the setup card and docs use. */
function hallSkips(): string {
  return guardNotes
    .filter((note) => !hallSetupReasons.has(note.reason))
    .map((note) => `- **${note.title}**: ${note.text}`)
    .join('\n');
}

function hallOfFamePage(): Page {
  const { minThreshold, maxThreshold, defaultThreshold, maxImages, maxAllowedChannels } =
    hallOfFame;
  return {
    title: '# 🏛️ Hall of Fame',
    body: [
      [
        '### What it is',
        `When **${defaultThreshold}** or more different people react to a message (staff can set ${minThreshold} to ${maxThreshold}) in a channel staff allowed, Tincazz posts it in the server's Hall of Fame channel. Nothing to run: just react.`,
        "It counts **people**, not reactions. Someone reacting with five emoji counts once, and the author, bots and super reactions never count. Messages from bots, apps and webhooks (this bot's own giveaways and cards too) are never posted, whatever reacted to them.",
      ].join('\n'),
      [
        '### The post',
        `A card with the author, the channel and when it was sent, the text, up to ${maxImages} pictures (uploaded ones are copied, so they never expire; stickers and images from links share those slots and are shown through Discord's proxy, not copied, so a linked image can change if its site does), replies and forwards, and a link back. Other files are listed by name.`,
        `The footer shows the **peak** number of people and the top emoji. The icon grows with it: ${tierLadder()} the threshold. Taking reactions off later does not remove a post.`,
        'Editing the original updates the post, and deleting the original removes it (while the bot is online). If staff delete a post, it is not posted again.',
      ].join('\n'),
      `### Never posted\n${hallSkips()}`,
      [
        '### Staff',
        'With Manage Server:',
        `\`/settings halloffame set channel:#hall threshold:${defaultThreshold}\` picks the channel and posts an intro card there.`,
        '`/settings halloffame threshold count:8` changes the count (not retroactive). `clear` stops new posts and keeps old ones.',
        `\`allow\` / \`disallow\` choose the channels or whole categories messages are posted from (up to ${maxAllowedChannels}); leave \`channel\` out to pick several at once. Nothing is posted until at least one channel is allowed. Disallowing keeps the posts already in the hall but stops updating them. \`/settings show\` (Games and community) lists it all. The config log says why a channel is blocked.`,
        'The bot needs View Channel, Send Messages, Attach Files and Read Message History in the hall, and View Channel and Read Message History in the channels messages come from.',
      ].join('\n'),
    ],
  };
}

function ticketsPage(): Page {
  const { maxPanels, maxCategories, maxStaffRoles, maxQuestions } = ticketLimits;
  const threadNeeds = andList([...panelPermissions, ...threadPermissions].map(([, name]) => name));
  const channelNeeds = andList(ticketAccess.map(([, name]) => name));
  return {
    title: '# 🎫 Tickets',
    body: [
      [
        '### Open one',
        'Press a button (or pick from the menu) on a ticket panel. Some ticket types ask a few questions first. Your ticket is a private thread or channel only you and the staff see, and the reply links it. Each server sets how many you may have open at once (1 by default).',
        '`/ticket close [reason]` or the **Close** button closes it. You then get a DM with the transcript: everything said in the ticket.',
      ].join('\n'),
      [
        '### Staff',
        `Staff of a ticket have one of its type's staff roles, or Manage Server. **Claim** (or \`/ticket claim\`) takes it on; \`/ticket unclaim\` hands it back (the claimer or Manage Server). \`/ticket add user\` and \`/ticket remove user\` let a member in or out, and \`/ticket rename name\` renames it (Discord allows two renames every 10 minutes). What staff do is said in the ticket for everyone in it.`,
      ].join('\n'),
      [
        '### Set up (Manage Server)',
        '`/tickets setup channel:#support staff-role:@Staff` posts a **Support** panel with one **Open a ticket** button in one step (the Tickets page of `/setup` does the same). `mode:` picks private threads in the panel’s channel (the default) or private channels.',
        `\`/tickets panel create\`, \`edit\`, \`delete\` and \`list\`: up to ${maxPanels} panels, with buttons or a menu. \`/tickets category add\`: up to ${maxCategories} ticket types a panel, each with up to ${maxStaffRoles} staff roles (\`role-add\`), an emoji, a welcome text, a staff ping, and a \`parent\` category for channels. \`/tickets question add\`: up to ${maxQuestions} questions before it opens.`,
        `\`/tickets config transcripts channel:\` posts each closed ticket's transcript in a staff-only channel (one \`@everyone\` can read is refused). \`limit count:\` allows 1 to ${ticketLimits.maxOpenPerMember} open tickets a member. \`autoclose hours:\` closes tickets after that many hours without a member's message (up to ${ticketLimits.maxAutoCloseHours}, 0 is off).`,
      ].join('\n'),
      [
        '### What the bot needs',
        `Threads: ${threadNeeds} in the panel's channel. Channels: ${channelNeeds} server-wide, and those plus ${manageChannels[1]} in the category they open in. New tickets ping a staff role only if anyone may mention it. \`/settings show\` lists what is wrong.`,
      ].join('\n'),
      "-# Deleting a ticket's thread or channel closes it, without a transcript. A member who leaves has their open tickets closed.",
    ],
  };
}

function setupPage(prefix: string): Page {
  return {
    title: '# 🧭 Setup',
    body: [
      [
        '### When Tincazz joins',
        "It posts one welcome card in the server's system channel (or DMs the owner when it can't), with the permissions it is missing and a pointer to `/setup`. It pings nobody.",
      ].join('\n'),
      [
        '### `/setup`',
        'With Manage Server, run `/setup` for a private guided setup only you can use. Opening it and moving between pages change nothing; only its apply buttons do.',
        "1. **Logs:** first the bot's missing permissions, by what they block, and where its role sits. Then pick the **mod**, **config** and **economy** log channels (one for all, or each its own).",
        '2. **Message logging:** off, deleted messages, or edits and deletions with their text (mod log only).',
        '3. **Optional pages:** each feature with its state and the command that sets it up. Turn on **ban appeals** (a private channel and an optional ping role) and create a **ticket panel** (a channel, a staff role, threads or channels) right in the card.',
        '4. **Finish:** what is on, what needs attention, and what is not set up yet.',
      ].join('\n'),
      [
        '### Settings',
        `\`/settings show\` lists every setting by section, with problems first. \`/settings prefix set\` changes the prefix (here \`${prefix}\`); slash commands stay the same.`,
      ].join('\n'),
      [
        '### Permissions',
        `The invite link asks for exactly the ${botPermissions.length} permissions Tincazz uses; untick the ones for features you won't use. Keep the bot's role above every role it gives or removes. \`/setup\` shows what is missing and what it blocks.`,
      ].join('\n'),
    ],
  };
}

function moderationPage(prefix: string): Page {
  return {
    title: '# 🛡️ Moderation',
    body: [
      '### Members\n`/warn`, `/timeout` (e.g. `30m`, `12h` or `2w`, up to 28 days), `/untimeout`, `/kick`, `/ban`, and `/unban` check permissions and role hierarchy, and each has a `' +
        prefix +
        '` form too. Bans keep messages unless you pick a `delete-hours` choice (1, 24 or 168 hours). `/ban duration:7d` (up to ' +
        durationText(moderationDurations.ban.maxMs) +
        ') sets an automatic end; `/ban` again changes or removes it. An existing ban given an end stays in place if Tincazz can’t check Discord’s audit log (**View Audit Log**). Use `notify:false` to skip a member’s DM or `include-reason:false` to omit its reason; `/settings moderation dm` changes the defaults.',
      '### Cases\n`/case` and `/history` reply privately to staff; history shows who acted and why, with Older and Newer buttons. Use `/note` for an internal record (`/warn` and `/note` also take a `user-id` for someone who left) or `/revoke-warning` to correct a warning without erasing history. Right-click a user > **Apps** > **Mod history** opens the same private history.',
      '### Dyno import\n`/settings import dyno channel:#dyno-mod-log` previews supported legacy cases. Use `dry-run:false` to save. Imported cases only show to staff who can still read that channel.',
      `### Warning escalation\nOff until set up. \`/settings escalation add warnings:3 action:timeout duration:1d\` makes a warning that brings someone to exactly 3 active warnings also time them out (\`timeout\` up to 28 days, \`kick\`, or \`ban\` with an optional duration), up to ${escalationLimits.maxRules} rules. It applies only if the moderator who warned and the bot both may take that action; otherwise the warning stands and the reply says why. One DM covers both.`,
      '### Ban appeals\nOff until set up. `/settings appeals set channel:#appeals` takes a private channel (not the Verify panel) and an optional `ping-role`. Every ban DM then carries the **Appeal** button and is sent by default. One appeal per ban; pressing it again shows where it stands. Staff with Ban Members choose **Accept and unban** or **Deny**: the first decision wins. Lifting the ban closes it.',
      '### Channels\n`/purge count:50` requires confirmation (`author` limits it to one person). A bulk purge reports how many messages were submitted for deletion, not how many Discord deleted. Use `/slowmode` (e.g. `10s`, `5m` or `off`), `/lock`, and `/unlock` in a text channel. A lock only denies `@everyone`; the reply says how many roles or members can still post.',
      `### Join gate\nOff until set up. \`/settings gate set channel:#verify role:@Member\` posts a **Verify** button that gives a role. It can't have moderator permissions, even in channel overwrites, or be an auto-role, always-role or jackpot role. Set channel access yourself, and give the role to existing members with \`/role add-all\`. \`/settings gate age days:7\` kicks younger accounts with a DM (up to ${gateLimits.maxAgeDays} days; \`action:block\` only blocks Verify, which \`kick\` also does; \`days:0\` is off). Auto-roles and always-roles wait for the age decision, retried hourly if Discord couldn't check the join before opening a case. Bursts go to the mod log. \`/settings gate clear\` turns it off.`,
      `### Anti-nuke\nOwner/top-role admin: \`/antinuke enable\`. Bans, kicks, prunes and channel or role deletes count per actor. The default of ${antinukeLimits.defaultThreshold} in ${antinukeLimits.defaultWindowSeconds} seconds can quarantine even a non-owner admin stopping a raid, removing moderator roles below the bot and blocking their staff commands. \`mode:alert\` and \`trust\` only alert. The owner and mod log get alerts for access losses and audited role regrants while online. \`status\` flags pending removals; \`restore\` ends one (yourself: \`${prefix}antinuke restore\`).`,
      `### Logs\n\`/settings logs set\` sets the **mod**, **config** and **economy** channels (\`type:all\` shares one), or use \`${prefix}help setup\`. \`/settings logs messages\` shows coverage and opts in to message logs. Content mode includes text, original links and available attachments.`,
      '-# For raid prevention, keep Discord AutoMod and Safety Setup enabled. See the moderation guide before replacing existing security bots.',
    ],
  };
}

function aiChatPage(): Page {
  const hours = Math.round(aiChat.memory.ttlMs / 3_600_000);
  return {
    title: '# 💬 AI chat',
    body: [
      [
        '### Ask',
        `@-mention me with a question, e.g. \`@Tincazz how do I encrypt the $MFT from an NT AUTHORITY process?\`. Reply to any message and mention me (\`@Tincazz fact check this\`) and I read that message too, or use \`/explain message:<link or ID>\` (it translates or shortens first when needed). Reply to one of my answers to follow up without mentioning me again (or mention me again in the same channel within ${Math.round(aiChat.memory.followUpWindowMs / 60_000)} minutes): I keep the earlier questions and answers of that back-and-forth, up to about ${Math.round(aiChat.memory.maxTokens / 1000)}k tokens, for ${hours} hours. I can look at attached pictures, link previews and stickers, and read attached text or code files (\`@Tincazz what does this code do?\` with a \`.c\` file; never archives or documents). A sentence that starts with help (\`@Tincazz help me with this code\`) is a question; \`@Tincazz help\` is the help card. Buttons under an answer let you ask again (**Regenerate**) or for a **Shorter** one. Delete your question and I delete my answer; edit it within ${Math.round(aiChat.editWindowMs / 60_000)} minutes and I answer again. Staff set how I behave in their server. \`@everyone\`, role mentions and replies to other people don't count. A question is cut at ${aiChat.maxQuestionChars} characters.`,
      ].join('\n'),
      [
        '### Limits',
        `One question per ${seconds(aiChat.userCooldownMs)} seconds each, about ${aiChat.globalPerMinute} questions a minute across every server (a question held back gets a ${aiChat.heldReaction} instead of an answer), and a daily budget shared by all servers. When it runs out I say so once and stay quiet until the next UTC day. I remember each answer for ${hours} hours after it was posted, so older turns drop out of a conversation. Long or structured answers come as an embed, and an answer too long for that is attached as a file.`,
        `**Your question, the turns before it that I remember and any picture or file attached to it are sent to a third-party AI provider (the question and earlier turns are stored for ${hours} hours; pictures and file text are not)**, so keep private things out of it. If staff turned on reading recent messages, a question about the conversation ("summarize the last hour") also sends the last ${aiChat.channelContext.fetchLimit} messages of that channel to the provider (they are not stored). When the operator enabled web search, questions that name a source or ask about something recent are searched first, and I can also search when I do not know something (my query may draw on the conversation); the results go to the model, the top result pages and links in your question are opened and read, and the search query is sent to our own search service, which asks public search engines. The model is uncensored: apart from one built-in rule (nothing sexual involving minors), how I behave is set by the server's staff. Answers come from an AI model and can be wrong. Do not rely on it for anything important.`,
      ].join('\n'),
      [
        '### Staff',
        'Off until a server turns it on, and only if the bot has an API key. Until then a mention gets a short reply saying so, which deletes itself.',
        '`/settings aichat set enabled:true` turns it on in every channel. `/settings aichat add channel:#ask` limits it to chosen channels (up to ' +
          aiChat.maxChannels +
          '), `remove` takes one off, and with none listed it answers everywhere. `/settings aichat bypass role:@role` lets that role ask in every channel (no role clears it). `/settings aichat prompt` opens a form for the instructions that shape how I answer in your server (persona, tone, topics; up to ' +
          aiChat.maxPromptChars +
          ' characters; send it empty to clear). `/settings aichat context enabled:true` lets questions about the conversation read the last few messages of the channel. `/settings show` (Games and community) lists it.',
        'I need View Channel, Send Messages (Send Messages in Threads in a thread) and Read Message History in a channel to answer there; without them I stay silent. Attach Files lets me send a very long answer as a file.',
      ].join('\n'),
    ],
  };
}

const builders: Record<HelpPage, (prefix: string) => Page> = {
  home,
  games,
  images,
  effects: effectsPage,
  social: socialPage,
  templates: templatesPage,
  coins: coinsPage,
  gamba: gambaPage,
  flipdice: flipDice,
  giveaways: giveawaysPage,
  halloffame: hallOfFamePage,
  reminders: remindersPage,
  tickets: ticketsPage,
  setup: setupPage,
  moderation: moderationPage,
  aichat: aiChatPage,
};

/**
 * One page of `/help`: a title and sections, a topic menu with the current page marked and, on
 * every page but home, a Home button. Every number comes from the feature configs.
 */
export function helpPage(page: HelpPage, prefix: string, ownerId: string): ContainerBuilder {
  const { title, body } = builders[page](prefix);
  const container = new ContainerBuilder()
    .setAccentColor(accents.brand)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(title))
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );
  body.forEach((text, index) => {
    if (index > 0 && page === 'home' && index < body.length - 1) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small),
      );
    }
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  });
  const select = new StringSelectMenuBuilder()
    .setCustomId(encodeHelpMenuId(ownerId))
    .setPlaceholder('Jump to a topic')
    .addOptions(
      topicPages.map((value) => ({
        label: topicInfo[value].label,
        description: topicInfo[value].description,
        emoji: topicInfo[value].emoji,
        value,
        default: value === page,
      })),
    );
  container
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    )
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  if (page !== 'home') {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeHelpPageId('home', ownerId))
          .setLabel('Home')
          .setEmoji('🏠')
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }
  return container;
}
