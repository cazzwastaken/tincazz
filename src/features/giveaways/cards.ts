import {
  ActionRowBuilder,
  type APIMessageTopLevelComponent,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  ContainerBuilder,
  MessageFlags,
  messageLink,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from 'discord.js';
import { durationText } from '../duration/index.js';
import { staffText } from '../moderation/staff-text.js';
import { accents, card, coins, markdownName, serverName } from '../ui/index.js';
import { giveaway, maxLoyaltyEntries } from './config.js';
import { encodeGiveawayId } from './custom-ids.js';
import { repeatText } from './inputs.js';
import type { LoyaltyBonus } from './loyalty.js';
import { describeRules } from './requirements.js';
import type {
  ClaimOutcome,
  Entrant,
  Giveaway,
  GiveawayRoleRules,
  GiveawayWinner,
} from './store.js';

/** The marker a giveaway card carries, so a posted card can be recognised when read back. */
export const giveawayMarker = (id: number) => `-# Giveaway #${id}`;

/** A posted message, as the pieces a card is read back from. */
export interface PostedCard {
  embeds?: readonly { footer?: { text?: string } }[];
  components?: readonly APIMessageTopLevelComponent[];
}

/** Whether a posted message shows this giveaway as a card. */
export function hasGiveawayCard(message: PostedCard, id: number): boolean {
  const marker = giveawayMarker(id);
  for (const component of message.components ?? []) {
    if (component.type !== ComponentType.Container) continue;
    for (const child of component.components) {
      if (child.type === ComponentType.TextDisplay && child.content === marker) return true;
    }
  }
  return false;
}
/**
 * Whether a posted message shows this giveaway, as a card or as the embed an older version
 * posted. A giveaway already out there as an embed still counts as published.
 */
export function showsGiveaway(message: PostedCard, id: number): boolean {
  if (hasGiveawayCard(message, id)) return true;
  return (message.embeds ?? []).some((embed) => embed.footer?.text === `Giveaway #${id}`);
}

/** What a giveaway card shows: the giveaway, its role rules, its entrants and everyone drawn. */
export interface GiveawayView {
  row: Giveaway;
  rules: GiveawayRoleRules;
  /** Entrants right now (an ended card reads the count saved at the draw first). */
  entryCount: number;
  /** Everyone ever drawn, replaced ones included (`giveawayWinners`). */
  winners: GiveawayWinner[];
  /** The draw found nobody could qualify because required roles were deleted. */
  rolesGone?: boolean;
}

const rolesGoneLine = 'A required role no longer exists in this server, so nobody can qualify.';

// --- Shared pieces --------------------------------------------------------------------------

const text = (content: string) => new TextDisplayBuilder().setContent(content);

const relative = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;
const exact = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`;
const number = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many: string) => `${number(n)} ${n === 1 ? one : many}`;
const user = (id: string) => `<@${id}>`;

/** The prize in the bot's posts: staff text shown as typed (no markup, mention or masked link). */
const prizeText = (row: Pick<Giveaway, 'prize'>) => staffText(row.prize);

/** `<@a>`, `<@a> and <@b>`, `<@a>, <@b> and <@c>`. */
function mentionList(ids: readonly string[]): string {
  const mentions = ids.map(user);
  if (mentions.length <= 1) return mentions.join('');
  return `${mentions.slice(0, -1).join(', ')} and ${mentions.at(-1)}`;
}

/** Whether winners must press Claim: a claim window, and no coin prize (coins are paid at once). */
const claimApplies = (row: Pick<Giveaway, 'claimWithinMs' | 'coinPrize'>) =>
  row.claimWithinMs !== null && row.coinPrize === null;

/** The link to the giveaway's post, or null before it is posted. */
const postLink = (row: Pick<Giveaway, 'guildId' | 'channelId' | 'messageId'>) =>
  row.messageId === null ? null : messageLink(row.channelId, row.messageId, row.guildId);

function jumpButton(url: string): ButtonBuilder {
  return new ButtonBuilder().setLabel(giveaway.labels.jump).setStyle(ButtonStyle.Link).setURL(url);
}

function hostLine(row: Giveaway): string {
  const sponsor = row.sponsorId === null ? '' : ` · **Sponsor:** ${user(row.sponsorId)}`;
  return `**Hosted by:** ${user(row.hostId)}${sponsor}`;
}

const bonusPrefix = 'Bonus entries: ';

/** The card's requirements block and bonus entries block, each null when there is none. */
function rulesBlocks(view: GiveawayView): { requirements: string | null; bonus: string | null } {
  const lines = describeRules(view.row, view.rules);
  // `describeRules` puts the bonus line last, after the requirements and the role lists.
  const bonusLine = view.rules.bonus.length > 0 ? lines.pop() : undefined;
  return {
    requirements:
      lines.length > 0 ? `**Requirements**\n${lines.map((line) => `- ${line}`).join('\n')}` : null,
    bonus:
      bonusLine === undefined
        ? null
        : `**Bonus entries**\n${bonusLine.startsWith(bonusPrefix) ? bonusLine.slice(bonusPrefix.length) : bonusLine}`,
  };
}

/** Loyalty bonus, coin prize, claim window and repeat, one line each, for the open and scheduled cards. */
function extraLines(row: Giveaway): string[] {
  const lines: string[] = [];
  if (row.loyalty) {
    lines.push(
      `🌟 **Loyalty bonus:** up to +${maxLoyaltyEntries} entries at the draw for time in the server, messages sent and messages during this giveaway. Everyone who enters can win.`,
    );
  }
  if (row.coinPrize !== null) {
    lines.push(`🪙 Each winner gets **${coins(row.coinPrize)}** coins.`);
  }
  if (claimApplies(row) && row.claimWithinMs !== null) {
    lines.push(
      `⏳ Winners have **${durationText(row.claimWithinMs)}** to press Claim, or their prize is drawn again.`,
    );
  }
  if (row.repeatEveryMs !== null) lines.push(`🔁 Repeats ${repeatText(row.repeatEveryMs)}.`);
  return lines;
}

/**
 * The one way every place tells a winner how to get a prize that is not coins: they contact the
 * host. Never that the host will reach out, which would teach members to trust a stranger's DM.
 */
const contactHost = (host: string) => `Contact ${host} to get your prize.`;

/** Adds the non-empty texts, one text display each. */
function addTexts(container: ContainerBuilder, ...texts: (string | null)[]): ContainerBuilder {
  const shown = texts.filter((value): value is string => value !== null && value !== '');
  return shown.length > 0 ? container.addTextDisplayComponents(...shown.map(text)) : container;
}

const titleOf = (row: Giveaway, giveawayTitle: string, dropTitle: string) =>
  `### ${row.kind === 'drop' ? dropTitle : giveawayTitle}\n## ${prizeText(row)}`;

const description = (row: Giveaway) => (row.description ? staffText(row.description) : null);

// --- The public card ------------------------------------------------------------------------

/**
 * The public giveaway post for every status: scheduled (when it starts), publishing and open
 * (rules, entry count and the Enter, Entrants and Details buttons), ended (winners with their
 * claim state, entries, draw time and pool fingerprint) and cancelled. A publishing giveaway shows
 * the open card, so the post the runner makes already carries its buttons. The last text display
 * is always `giveawayMarker`, which is how a posted card is recognised.
 */
export function giveawayCard(view: GiveawayView): ContainerBuilder {
  switch (view.row.status) {
    case 'scheduled':
      return scheduledCard(view);
    case 'publishing':
    case 'open':
      return openCard(view);
    case 'ended':
      return endedCard(view);
    default:
      return cancelledCard(view.row);
  }
}

function openCard(view: GiveawayView): ContainerBuilder {
  const { row } = view;
  const drop = row.kind === 'drop';
  const how = drop
    ? row.winnerCount === 1
      ? 'The first person to press **Grab it** wins.'
      : `The first ${number(row.winnerCount)} people to press **Grab it** win.`
    : `Press **Enter** to join. ${row.winnerCount === 1 ? 'One winner is' : `${number(row.winnerCount)} winners are`} drawn when it ends.`;
  const ends =
    row.endsAt !== null
      ? `**${drop ? 'Closes' : 'Ends'}:** ${relative(row.endsAt)} (${exact(row.endsAt)})`
      : row.durationMs !== null
        ? `**Runs for:** ${durationText(row.durationMs)}`
        : null;
  const tally = drop
    ? `**Spots:** ${number(Math.min(view.entryCount, row.winnerCount))} of ${number(row.winnerCount)} taken`
    : `**Winners:** ${number(row.winnerCount)} · **Entrants:** ${number(view.entryCount)}`;
  const { requirements, bonus } = rulesBlocks(view);

  const container = new ContainerBuilder().setAccentColor(accents.brand);
  addTexts(
    container,
    titleOf(row, '🎁 Giveaway', '💧 Drop'),
    description(row),
    [how, ends, tally, hostLine(row)].filter((line) => line !== null).join('\n'),
    requirements,
    bonus,
    extraLines(row).join('\n'),
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
  );
  container.addActionRowComponents(cardButtons(view));
  return container.addTextDisplayComponents(text(giveawayMarker(row.id)));
}

/** Enter (or Grab it, with the live count), Entrants and Details. */
function cardButtons({ row, entryCount }: GiveawayView): ActionRowBuilder<ButtonBuilder> {
  const ref = { guildId: row.guildId, giveawayId: row.id };
  const drop = row.kind === 'drop';
  const enter = drop
    ? `${giveaway.labels.grab} (${number(Math.min(entryCount, row.winnerCount))}/${number(row.winnerCount)})`
    : `${giveaway.labels.enter} (${number(entryCount)})`;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodeGiveawayId({ kind: 'enter', ...ref }))
      .setLabel(enter)
      .setEmoji({ name: drop ? giveaway.buttonEmoji.grab : giveaway.buttonEmoji.enter })
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(encodeGiveawayId({ kind: 'entrants', ...ref }))
      .setLabel(giveaway.labels.entrants)
      .setEmoji({ name: giveaway.buttonEmoji.entrants })
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(encodeGiveawayId({ kind: 'details', ...ref }))
      .setLabel(giveaway.labels.details)
      .setEmoji({ name: giveaway.buttonEmoji.details })
      .setStyle(ButtonStyle.Secondary),
  );
}

function scheduledCard(view: GiveawayView): ContainerBuilder {
  const { row } = view;
  const starts =
    row.startsAt === null
      ? '**Starts:** soon'
      : `**Starts:** ${relative(row.startsAt)} (${exact(row.startsAt)})`;
  const runs = row.durationMs === null ? '' : ` · **Runs for:** ${durationText(row.durationMs)}`;
  const { requirements, bonus } = rulesBlocks(view);
  const container = new ContainerBuilder().setAccentColor(accents.brand);
  return addTexts(
    container,
    titleOf(row, '🗓️ Giveaway coming up', '🗓️ Drop coming up'),
    description(row),
    [`${starts}${runs}`, `**Winners:** ${number(row.winnerCount)}`, hostLine(row)].join('\n'),
    requirements,
    bonus,
    extraLines(row).join('\n'),
    giveawayMarker(row.id),
  );
}

/** Most replaced winners named on a card; the rest are counted. */
const maxReplacedShown = 10;

function winnerLine(winner: GiveawayWinner, round: boolean): string {
  const at = round ? ` · round ${winner.round}` : '';
  if (winner.state === 'claimed') return `✅ ${user(winner.userId)} · claimed${at}`;
  if (winner.claimDeadline !== null) {
    return `⏳ ${user(winner.userId)} · claim by ${relative(winner.claimDeadline)}${at}`;
  }
  return `🏆 ${user(winner.userId)}${at}`;
}

/** The current winners, one line each, then the replaced ones on a muted line. */
function winnersBlock(winners: readonly GiveawayWinner[], rounds: boolean): string | null {
  const current = winners.filter((winner) => winner.state !== 'replaced');
  const replaced = winners.filter((winner) => winner.state === 'replaced');
  if (current.length === 0 && replaced.length === 0) return null;
  const lines = [
    `**${current.length === 1 ? 'Winner' : 'Winners'}**`,
    ...current.map((winner) => winnerLine(winner, rounds)),
  ];
  if (replaced.length > 0) {
    const named = replaced.slice(0, maxReplacedShown).map((winner) => user(winner.userId));
    const more = replaced.length - named.length;
    lines.push(`-# Replaced: ${named.join(', ')}${more > 0 ? ` and ${number(more)} more` : ''}`);
  }
  return lines.join('\n');
}

function endedCard(view: GiveawayView): ContainerBuilder {
  const { row } = view;
  const current = view.winners.filter((winner) => winner.state !== 'replaced');
  const entries = row.entryCount ?? view.entryCount;
  const lastDraws = view.winners
    .filter((winner) => winner.round === row.round)
    .map((winner) => winner.drawnAt);
  const redrawn =
    row.round > 1 && lastDraws.length > 0
      ? ` · **Redrawn:** ${relative(Math.max(...lastDraws))}`
      : '';
  const drawn = row.drawnAt === null ? '' : ` · **Drawn:** ${exact(row.drawnAt)}`;
  const facts = [`**Entrants:** ${number(entries)}${drawn}${redrawn}`, hostLine(row)];
  const outcome: string[] = [];
  if (current.length > 0 && row.coinPrize !== null) {
    outcome.push(`🪙 Each winner got **${coins(row.coinPrize)}** coins.`);
  }
  if (current.some((winner) => winner.state === 'won' && winner.claimDeadline !== null)) {
    outcome.push('Winners: press **Claim** under the announcement before your time runs out.');
  } else if (current.length > 0 && row.coinPrize === null) {
    outcome.push(contactHost(user(row.hostId)));
  }
  const container = new ContainerBuilder().setAccentColor(
    current.length > 0 ? accents.gold : accents.loss,
  );
  return addTexts(
    container,
    titleOf(row, '🏆 Giveaway ended', '💧 Drop ended'),
    description(row),
    current.length > 0 ? winnersBlock(view.winners, false) : 'No one eligible entered.',
    current.length === 0 && view.rolesGone ? rolesGoneLine : null,
    outcome.join('\n'),
    facts.join('\n'),
    row.poolHash === null ? null : `-# Draw fingerprint \`${row.poolHash}\``,
    giveawayMarker(row.id),
  );
}

function cancelledCard(row: Giveaway): ContainerBuilder {
  const drop = row.kind === 'drop';
  return card(
    accents.loss,
    `### ${drop ? 'Drop cancelled' : 'Giveaway cancelled'}\n## ${prizeText(row)}`,
    row.status === 'deleted'
      ? 'This giveaway was removed.'
      : 'Staff cancelled this giveaway before the draw.',
    giveawayMarker(row.id),
  );
}

// --- Winners announcement and DM ------------------------------------------------------------

/** The REST body of a winners announcement; the caller adds `message_reference`. */
export interface AnnouncementBody {
  components: APIMessageTopLevelComponent[];
  flags: number;
  allowed_mentions: { parse: []; users: string[]; replied_user: false };
}

/** The winners `round` drew who still hold their place, without repeats, in draw order. */
function roundWinners(view: GiveawayView, round: number): GiveawayWinner[] {
  const seen = new Set<string>();
  return view.winners.filter((winner) => {
    if (winner.round !== round || winner.state === 'replaced' || seen.has(winner.userId)) {
      return false;
    }
    seen.add(winner.userId);
    return true;
  });
}

/**
 * The reply under the card that names a round's winners: the first draw (`round` 1) or a redraw.
 * It pings exactly those winners and nobody else, whatever the prize says. Jump links to the
 * card; Claim shows while winners must claim (a claim window and no coin prize).
 */
export function announcementMessage(view: GiveawayView, round: number): AnnouncementBody {
  const { row } = view;
  const winners = roundWinners(view, round);
  const users = winners.map((winner) => winner.userId);
  const prize = prizeText(row);
  const lines = [round > 1 ? '### 🔁 New winners' : '### 🎉 Congratulations'];
  if (users.length === 0) {
    lines.push(`No one eligible could be drawn for **${prize}**.`);
    if (view.rolesGone) lines.push(rolesGoneLine);
  } else {
    lines.push(`${mentionList(users)} won **${prize}**!`);
  }
  lines.push(hostLine(row));

  const deadlines = winners
    .map((winner) => winner.claimDeadline)
    .filter((deadline): deadline is number => deadline !== null);
  const claim = users.length > 0 && claimApplies(row) && deadlines.length > 0;
  if (users.length > 0) {
    if (row.coinPrize !== null) {
      lines.push(`🪙 **${coins(row.coinPrize)}** coins are already in each winner's balance.`);
    } else if (claim) {
      lines.push(
        `Press **Claim** before ${relative(Math.min(...deadlines))}, or the prize goes to someone else.`,
      );
    } else {
      lines.push(contactHost(user(row.hostId)));
    }
  }

  const container = card(users.length > 0 ? accents.gold : accents.loss, lines.join('\n'));
  const buttons: ButtonBuilder[] = [];
  const link = postLink(row);
  if (link !== null) buttons.push(jumpButton(link));
  if (claim) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(encodeGiveawayId({ kind: 'claim', guildId: row.guildId, giveawayId: row.id }))
        .setLabel(giveaway.labels.claim)
        .setEmoji({ name: giveaway.buttonEmoji.claim })
        .setStyle(ButtonStyle.Success),
    );
  }
  if (buttons.length > 0) {
    container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons));
  }
  return {
    components: [container.toJSON()],
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: { parse: [], users, replied_user: false },
  };
}

/**
 * Breaks every bare domain (`evil.example`, `café.com` with a combining accent too) with a
 * zero-width space after its dot. Discord clients link a bare domain on their own, and
 * `markdownName` only breaks schemes and `domain.tld/`, so a prize or a server named
 * `claim at evil.example` would put someone else's link in a DM in the bot's voice.
 */
export function unlinkDomains(text: string): string {
  return text.replace(/[\p{L}\p{M}\p{N}-]+\.(?=\p{L}{2,})/gu, '$&\u200b');
}

/**
 * The DM to a winner: what they won and where, how to claim it, and a link to the giveaway. The
 * prize, the host's name (`hostName`, their display name when known) and the server name are in
 * the bot's voice to a member, so none can carry a link, an invite or markup. The DM never asks
 * for anything but the Claim press in the server, and it tells the winner to contact the host:
 * never that the host will message them first, which is how prize scams start.
 */
export function winnerDm(
  view: GiveawayView,
  winner: GiveawayWinner,
  server: string,
  hostName?: string,
): { components: APIMessageTopLevelComponent[]; flags: number } {
  const { row } = view;
  const prize = unlinkDomains(
    markdownName(row.prize, { maxGraphemes: giveaway.maxPrizeLength, fallback: 'a prize' }),
  );
  const where = unlinkDomains(serverName(server));
  const lines = ['### 🎉 You won a giveaway', `You won **${prize}** in **${where}**.`];
  if (row.coinPrize !== null) {
    lines.push(`**${coins(row.coinPrize)}** coins were added to your balance there.`);
  } else if (winner.state === 'won' && winner.claimDeadline !== null) {
    lines.push(
      `Press **Claim** under the winners announcement before ${relative(winner.claimDeadline)}, or the prize goes to someone else.`,
    );
  } else {
    const host =
      hostName === undefined
        ? 'the host'
        : `**${unlinkDomains(markdownName(hostName, { fallback: 'the host' }))}**`;
    lines.push(contactHost(`${host} in **${where}**`));
  }
  lines.push('-# Tincazz never asks for a password, a payment or a code to give you a prize.');
  const container = card(accents.gold, lines.join('\n'));
  const link = postLink(row);
  if (link !== null) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(jumpButton(link)),
    );
  }
  return { components: [container.toJSON()], flags: MessageFlags.IsComponentsV2 };
}

// --- Staff views ----------------------------------------------------------------------------

const giveawaysPerPage = 8;

export type GiveawayListStatus = 'running' | 'scheduled' | 'ended';

const listTitles: Record<GiveawayListStatus, string> = {
  running: '## 🎁 Current giveaways',
  scheduled: '## 🗓️ Scheduled giveaways',
  ended: '## 🏁 Ended giveaways',
};

const listNames: Record<GiveawayListStatus, string> = {
  running: 'active',
  scheduled: 'scheduled',
  ended: 'ended',
};

function listState(row: Giveaway, now: number): string {
  if (row.accessFailures > 0) {
    return 'Bot access blocked. Restore its channel permissions to resume.';
  }
  switch (row.status) {
    case 'scheduled': {
      const repeat =
        row.repeatEveryMs === null ? '' : ` · repeats ${repeatText(row.repeatEveryMs)}`;
      return `${row.startsAt === null ? 'Starts soon' : `Starts ${relative(row.startsAt)}`}${repeat}`;
    }
    case 'publishing':
      return 'Posting now';
    case 'open':
      return row.endsAt !== null && row.endsAt > now
        ? `Ends ${relative(row.endsAt)}`
        : 'Draw pending';
    case 'ended':
      return row.drawnAt === null ? 'Ended' : `Ended ${relative(row.drawnAt)}`;
    case 'cancelled':
      return 'Cancelled';
    default:
      return 'Post deleted';
  }
}

/** One page (from 1) of the giveaways a member can see: running, scheduled or ended ones. */
export function giveawayList(
  rows: Giveaway[],
  page: number,
  now: number,
  status: GiveawayListStatus = 'running',
): ContainerBuilder {
  const title = listTitles[status];
  if (rows.length === 0) {
    return card(
      accents.brand,
      title,
      `There are no ${listNames[status]} giveaways in the channels you can read.`,
    );
  }

  const totalPages = Math.ceil(rows.length / giveawaysPerPage);
  if (page > totalPages) {
    return card(
      accents.brand,
      title,
      `This server has ${plural(totalPages, 'page', 'pages')} of ${listNames[status]} giveaways you can see.`,
    );
  }

  const start = (page - 1) * giveawaysPerPage;
  const listed = rows.slice(start, start + giveawaysPerPage).map((row) => {
    const kind = row.kind === 'drop' ? ' · 💧 Drop' : '';
    const link = postLink(row);
    const view = link === null || row.status === 'deleted' ? '' : ` · [View post](${link})`;
    const facts = [`Hosted by ${user(row.hostId)}`, plural(row.winnerCount, 'winner', 'winners')];
    if (row.entryCount !== null) facts.push(plural(row.entryCount, 'entrant', 'entrants'));
    return `### #${row.id} · ${prizeText(row)}${kind}\n${facts.join(' · ')}\n${listState(row, now)}${view}`;
  });
  return card(accents.brand, title, ...listed, `-# Page ${page} of ${totalPages}`);
}

const statusNames: Record<Giveaway['status'], string> = {
  scheduled: 'Scheduled',
  publishing: 'Posting',
  open: 'Running',
  ended: 'Ended',
  cancelled: 'Cancelled',
  deleted: 'Post deleted',
};

/**
 * Everything about one giveaway for staff (`/giveaway info`): status and times, kind, channel,
 * host and sponsor, rules, claim, coins, repeat, entries, winners with their round and claim
 * state, the draw fingerprint and the rounds drawn.
 */
export function giveawayInfoCard(view: GiveawayView, now: number): ContainerBuilder {
  const { row } = view;
  const drop = row.kind === 'drop';
  const times: string[] = [];
  if (row.status === 'scheduled' && row.startsAt !== null) {
    times.push(`starts ${relative(row.startsAt)} (${exact(row.startsAt)})`);
  }
  if ((row.status === 'open' || row.status === 'publishing') && row.endsAt !== null) {
    times.push(
      `${row.endsAt > now ? 'ends' : 'ended'} ${relative(row.endsAt)} (${exact(row.endsAt)})`,
    );
  }
  if (row.drawnAt !== null) times.push(`drawn ${exact(row.drawnAt)}`);
  const status = [statusNames[row.status], ...times].join(' · ');
  const link = postLink(row);
  const facts = [
    `**Status:** ${status}`,
    `**Kind:** ${drop ? `Drop: the first ${plural(row.winnerCount, 'person wins', 'people win')}` : `Classic, ${plural(row.winnerCount, 'winner', 'winners')}`}`,
    `**Channel:** <#${row.channelId}>${link === null || row.status === 'deleted' ? '' : ` · [View post](${link})`}`,
    hostLine(row),
    `**Entrants:** ${number(row.status === 'ended' ? (row.entryCount ?? view.entryCount) : view.entryCount)}`,
  ];
  if (row.durationMs !== null) facts.push(`**Duration:** ${durationText(row.durationMs)}`);
  if (row.coinPrize !== null) {
    facts.push(`**Coin prize:** ${coins(row.coinPrize)} coins per winner`);
  }
  if (row.claimWithinMs !== null) {
    facts.push(
      `**Claim window:** ${durationText(row.claimWithinMs)}${row.coinPrize === null ? '' : ' (not used: coins are paid at the draw)'}`,
    );
  }
  facts.push(
    `**Repeats:** ${row.repeatEveryMs === null ? 'no' : repeatText(row.repeatEveryMs)}${row.repeatedAt === null ? '' : ' (next one queued)'}`,
  );
  if (row.loyalty) facts.push(`**Loyalty bonus:** on (up to +${maxLoyaltyEntries} entries)`);
  if (row.pingRoleId !== null) facts.push(`**Ping:** <@&${row.pingRoleId}>`);
  if (row.winnerRoleId !== null) facts.push(`**Winner role:** <@&${row.winnerRoleId}>`);
  if (row.round > 0) {
    facts.push(
      `**Draws:** ${number(row.round)}${row.poolHash === null ? '' : ` · **Fingerprint:** \`${row.poolHash}\``}`,
    );
  }
  if (row.accessFailures > 0) {
    facts.push('⚠️ Bot access blocked. Restore its channel permissions to resume.');
  }
  const { requirements, bonus } = rulesBlocks(view);
  const container = new ContainerBuilder().setAccentColor(accents.brand);
  return addTexts(
    container,
    `## ${drop ? '💧 Drop' : '🎁 Giveaway'} #${row.id} · ${prizeText(row)}`,
    facts.join('\n'),
    requirements ?? '**Requirements:** none',
    bonus,
    winnersBlock(view.winners, true) ??
      (row.status === 'ended' ? 'No one eligible entered.' : null),
  );
}

/** One page (from 0) of a giveaway's entrants, `list` coming from `entrantsPage`. */
export interface EntrantList {
  total: number;
  /** `loyalty` is the bonus in hundredths of an entry, in a giveaway that has one. */
  rows: (Omit<Entrant, 'joinedAt'> & { loyalty?: number })[];
}

/**
 * A private page of entrants, in entry order, with their entries when they have more than one.
 * `viewerId` is highlighted on the page (or `viewerPosition` named under it); staff views pass
 * neither. Prev and Next page the same private message.
 */
export function entrantsCard(
  view: GiveawayView,
  page: number,
  list: EntrantList,
  viewerId?: string,
  viewerPosition?: number,
): ContainerBuilder {
  const { row } = view;
  const size = giveaway.entrantsPageSize;
  const totalPages = Math.max(1, Math.ceil(list.total / size));
  const title = `### ${giveaway.buttonEmoji.entrants} Entrants · ${prizeText(row)}`;
  if (list.total === 0) {
    // Entries are pruned a while after the end; the head count on the row outlives them.
    const finished =
      row.status === 'ended' || row.status === 'cancelled' || row.status === 'deleted';
    const pruned = finished && (row.entryCount ?? 0) > 0;
    return card(
      accents.brand,
      title,
      pruned
        ? `The entries were deleted ${durationText(giveaway.entryRetentionMs)} after the end.`
        : 'No one has entered yet.',
    );
  }
  if (page >= totalPages || list.rows.length === 0) {
    return card(
      accents.brand,
      title,
      `There ${totalPages === 1 ? 'is 1 page' : `are ${number(totalPages)} pages`} of entrants.`,
    );
  }
  const lines = list.rows.map((entrant, index) => {
    const place = page * size + index + 1;
    const bonus = entrant.loyalty ? ` ${bonusText(entrant.loyalty)} loyalty` : '';
    const entries =
      entrant.entries > 1 || bonus !== ''
        ? ` · ${plural(entrant.entries, 'entry', 'entries')}${bonus}`
        : '';
    return entrant.userId === viewerId
      ? `**→ ${number(place)}.** ${user(entrant.userId)}${entries} · **you**`
      : `\`${number(place)}.\` ${user(entrant.userId)}${entries}`;
  });
  const onPage = viewerId !== undefined && list.rows.some((entrant) => entrant.userId === viewerId);
  const footer = [`-# Page ${number(page + 1)} of ${number(totalPages)}`];
  footer.push(plural(list.total, 'entrant', 'entrants'));
  if (!onPage && viewerPosition !== undefined) footer.push(`you're #${number(viewerPosition)}`);
  const container = card(accents.brand, title, lines.join('\n'), footer.join(' · '));
  return totalPages > 1
    ? container.addActionRowComponents(pageButtons(row, page, totalPages))
    : container;
}

function pageButtons(row: Giveaway, page: number, totalPages: number) {
  const ref = { kind: 'entrants' as const, guildId: row.guildId, giveawayId: row.id };
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodeGiveawayId({ ...ref, page: Math.max(0, page - 1) }))
      .setLabel('Prev')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 0),
    new ButtonBuilder()
      .setCustomId(encodeGiveawayId({ ...ref, page: page <= 0 ? 1 : page + 1 }))
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages - 1),
  );
}

// --- Private answers to the buttons ---------------------------------------------------------

/** Why a member cannot enter: the full checklist, and a nudge to retry when they can fix it. */
export function entryDeniedCard(checklist: readonly string[], fixable: boolean): ContainerBuilder {
  const lines = ["### You can't enter yet", ...checklist];
  if (fixable) lines.push('-# Fixed it? Press the button again.');
  return card(accents.error, lines.join('\n'));
}

function leaveRow(row: Giveaway): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodeGiveawayId({ kind: 'leave', guildId: row.guildId, giveawayId: row.id }))
      .setLabel(giveaway.labels.leave)
      .setEmoji({ name: giveaway.buttonEmoji.leave })
      .setStyle(ButtonStyle.Secondary),
  );
}

const entriesText = (entries: number) =>
  entries === 1
    ? '**1** entry'
    : `**${number(entries)}** entries: 1 + ${number(entries - 1)} bonus from your roles`;

/** Hundredths of an entry as `+0.85`. */
const bonusText = (hundredths: number) => `+${(hundredths / giveaway.loyalty.unit).toFixed(2)}`;

/** A member's loyalty bonus and what it is made of; it can still grow until the draw. */
const loyaltyLine = (bonus: LoyaltyBonus) =>
  `🌟 Loyalty bonus so far: **${bonusText(bonus.total)}** entries (time in the server ${bonusText(bonus.tenure)}, messages ${bonusText(bonus.messages)}, during this giveaway ${bonusText(bonus.during)}).`;

/**
 * The private "You're in": your entries (with the bonus explained) and a Leave button. A drop has
 * no Leave; `ended` says the entry took its last spot.
 */
export function enteredCard(
  row: Giveaway,
  entries: number,
  ended: boolean,
  loyalty: LoyaltyBonus | null = null,
): ContainerBuilder {
  if (row.kind === 'drop') {
    return card(
      accents.win,
      [
        '### 🎁 You got a spot!',
        `You're one of the winners of **${prizeText(row)}**.`,
        ended
          ? 'That was the last spot: the winners are announced in a moment.'
          : 'The winners are announced when every spot is taken or the drop closes.',
      ].join('\n'),
    );
  }
  const draw = row.endsAt === null ? '' : `\nThe draw is ${relative(row.endsAt)}. Good luck!`;
  return card(
    accents.win,
    `### ✅ You're in!\nYou have ${entriesText(entries)}.${loyalty === null ? '' : `\n${loyaltyLine(loyalty)}`}${draw}`,
  ).addActionRowComponents(leaveRow(row));
}

/** Pressing Enter again: you are already in, with the Leave button. */
export function alreadyEnteredCard(
  row: Giveaway,
  entries: number,
  loyalty: LoyaltyBonus | null = null,
): ContainerBuilder {
  if (row.kind === 'drop') {
    return card(accents.brand, `You already have a spot in this drop for **${prizeText(row)}**.`);
  }
  return card(
    accents.brand,
    `### You're already in\nYou have ${entriesText(entries)}.${loyalty === null ? '' : `\n${loyaltyLine(loyalty)}`}\n-# Changed your mind? Press Leave.`,
  ).addActionRowComponents(leaveRow(row));
}

/** After Leave. */
export function leftCard(row: Giveaway): ContainerBuilder {
  return card(
    accents.loss,
    `You left the giveaway for **${prizeText(row)}**. Press **Enter** on it to join again.`,
  );
}

/** Why Leave did nothing. */
export function notLeftCard(row: Giveaway | undefined, now: number): ContainerBuilder {
  if (row === undefined || row.status !== 'open' || (row.endsAt !== null && row.endsAt <= now)) {
    return entryClosedCard(row, now);
  }
  if (row.kind === 'drop') return card(accents.error, "A drop's spots are final: you can't leave.");
  return card(accents.error, "You're not in this giveaway.");
}

/**
 * Why Enter did nothing: not open yet, time up, ended, cancelled or gone, a drop with every spot
 * taken, or the entrant limit reached (`full`).
 */
export function entryClosedCard(
  row: Giveaway | undefined,
  now: number,
  full = false,
): ContainerBuilder {
  if (full) {
    return card(
      accents.error,
      `This giveaway is full: it has ${number(giveaway.maxEntries)} entrants already.`,
    );
  }
  if (row === undefined || row.status === 'cancelled' || row.status === 'deleted') {
    return card(accents.error, 'This giveaway is no longer running.');
  }
  if (row.status === 'scheduled' || row.status === 'publishing') {
    return card(accents.error, "This giveaway isn't open yet. Try again in a moment.");
  }
  const drop = row.kind === 'drop';
  if (row.status === 'open') {
    if (drop && (row.endsAt === null || row.endsAt > now)) {
      return card(accents.error, 'Every spot in this drop is taken.');
    }
    return card(accents.error, "Time's up: the winners are being drawn.");
  }
  return card(
    accents.error,
    `This ${drop ? 'drop' : 'giveaway'} has ended: the winners are on its post.`,
  );
}

const claimTexts: Record<Exclude<ClaimOutcome, 'claimed'>, string> = {
  already: 'You already claimed this prize.',
  'not-winner': "Only this giveaway's winners can claim its prize.",
  expired: 'Your time to claim ran out, so the prize goes to someone else.',
  closed: "This giveaway's prize can't be claimed anymore.",
};

/** The private answer to Claim on a giveaway hosted by `hostId`. */
export function claimCard(outcome: ClaimOutcome, hostId: string): ContainerBuilder {
  if (outcome === 'claimed') {
    return card(accents.gold, `### 🏆 Prize claimed\n${contactHost(user(hostId))}`);
  }
  return card(outcome === 'already' ? accents.brand : accents.error, claimTexts[outcome]);
}

/** What Details shows a member about themselves. */
export interface DetailsFacts {
  /** `entryChecklist` for the presser. */
  checklist: string[];
  /** Whether the presser may enter now, and their weight if so. */
  eligible: { ok: true; weight: number } | { ok: false };
  /** The presser's entry, when they are in. */
  entry: { entries: number; enteredAt: number } | undefined;
  /** The presser's loyalty bonus so far, or null in a giveaway without one. */
  loyalty: LoyaltyBonus | null;
  /** Whether staff removed the presser from this giveaway, which they cannot enter again. */
  removed: boolean;
  /** Entrants and entries in all, loyalty bonuses included. */
  totals: { entrants: number; entries: number };
}

/**
 * Roughly 1 in how many a member's chance is, for `weight` entries out of `total` with `winners`
 * places (draws without replacement, read as independent ones), or null when every entrant wins.
 */
export function oddsOneIn(
  weight: number,
  total: number,
  entrants: number,
  winners: number,
): number | null {
  if (entrants <= winners || total <= 0 || weight >= total) return null;
  const chance = 1 - (1 - weight / total) ** winners;
  return Math.max(1, Math.round(1 / chance));
}

/**
 * The private Details answer: the rules, the presser's checklist and entries, the entrant count
 * and, for a classic giveaway, their odds.
 */
export function detailsCard(view: GiveawayView, facts: DetailsFacts): ContainerBuilder {
  const { row } = view;
  const drop = row.kind === 'drop';
  const ends = row.endsAt === null ? '' : ` · ${drop ? 'closes' : 'ends'} ${relative(row.endsAt)}`;
  const { requirements, bonus } = rulesBlocks(view);
  const you = ['**You**'];
  if (facts.removed) {
    you.push(`❌ ${removedFromGiveaway}`);
  } else {
    you.push(...facts.checklist, ...presserLines(row, facts));
  }
  const tally = drop
    ? `**Spots:** ${number(Math.min(facts.totals.entrants, row.winnerCount))} of ${number(row.winnerCount)} taken`
    : `**Entrants:** ${number(facts.totals.entrants)} · **Entries:** ${number(facts.totals.entries)} · **Winners:** ${number(row.winnerCount)}`;
  const container = new ContainerBuilder().setAccentColor(accents.brand);
  return addTexts(
    container,
    `### ${giveaway.buttonEmoji.details} ${prizeText(row)}\n-# Giveaway #${row.id}${ends}`,
    requirements ?? 'Anyone in the server can enter.',
    bonus,
    extraLines(row).join('\n'),
    tally,
    you.join('\n'),
  );
}

/** What a presser staff never removed has: their entry or whether they can enter, and odds. */
function presserLines(row: Giveaway, facts: DetailsFacts): string[] {
  const drop = row.kind === 'drop';
  const you: string[] = [];
  if (facts.entry !== undefined) {
    you.push(
      drop
        ? `🎁 You have a spot (since ${relative(facts.entry.enteredAt)}).`
        : `🎟️ You're in with ${entriesText(facts.entry.entries)}.`,
    );
  } else if (facts.eligible.ok) {
    you.push(
      `✅ You can ${drop ? 'grab a spot' : `enter with ${entriesText(facts.eligible.weight)}`}.`,
    );
  }
  if (!drop) {
    const entries = facts.entry?.entries ?? (facts.eligible.ok ? facts.eligible.weight : null);
    if (entries !== null) {
      if (facts.loyalty !== null) you.push(loyaltyLine(facts.loyalty));
      const weight = entries + (facts.loyalty?.total ?? 0) / giveaway.loyalty.unit;
      const total = facts.totals.entries + (facts.entry === undefined ? weight : 0);
      const entrants = facts.totals.entrants + (facts.entry === undefined ? 1 : 0);
      const odds = oddsOneIn(weight, total, entrants, row.winnerCount);
      you.push(
        odds === null
          ? `🎲 There are no more entrants than winners${facts.entry === undefined ? ' if you enter' : ''} so far.`
          : `🎲 ${facts.entry === undefined ? 'If you enter, your' : 'Your'} odds right now: about 1 in ${number(odds)}.`,
      );
    }
  }
  return you;
}

/** What a member staff removed from a giveaway is told: they cannot enter it again. */
export const removedFromGiveaway = 'A moderator removed you from this giveaway.';
