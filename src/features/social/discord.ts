import type {
  APIInteractionDataResolvedGuildMember,
  APIInteractionGuildMember,
  GuildMember,
  Message,
  User,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import {
  avatarUrl,
  type Fetcher,
  type ImageJobs,
  type Produced,
  producePairImage,
} from '../imaging/index.js';
import { cleanDisplayName, displayNameOf, markdownName } from '../ui/names.js';
import {
  type ActionCast,
  type ActionName,
  actionCast,
  actionInfo,
  actionLine,
  countLine,
} from './actions.js';
import { type PairCounts, recordAction } from './counts.js';
import { cardName } from './coverage.js';
import { renderAction } from './scenes.js';
import { ship } from './ship.js';
import { renderShipCard } from './ship-card.js';

/** One side of a social image: who it is, the name people see and their avatar. */
export interface Party {
  id: string;
  name: string;
  avatarUrl: string;
  bot?: boolean;
  /** a current member of the server the command ran in (a member object was found) */
  member?: boolean;
}

type AnyMember = GuildMember | APIInteractionGuildMember | APIInteractionDataResolvedGuildMember;

/** A party from a user and, when known, their member in the server (nickname, server avatar). */
export function partyOf(user: User, member?: AnyMember | null): Party {
  return {
    id: user.id,
    name: displayNameOf(user, member),
    avatarUrl: avatarUrl(user, member ?? null),
    bot: user.bot,
    member: member != null,
  };
}

/** The party of a user ID in a prefix message's server (member first), or `null` when unknown. */
export async function partyById(message: Message, userId: string): Promise<Party | null> {
  const member = await message.guild?.members.fetch(userId).catch(() => null);
  if (member) return partyOf(member.user, member);
  const user = await message.client.users.fetch(userId).catch(() => null);
  return user ? partyOf(user) : null;
}

/** The party of whoever wrote `message` (their member when they are still in the server). */
export async function authorParty(message: Message): Promise<Party> {
  const member =
    message.member ??
    (message.webhookId
      ? null
      : await message.guild?.members.fetch(message.author.id).catch(() => null));
  return partyOf(message.author, member ?? null);
}

type Deps = { fetch?: Fetcher; jobs?: ImageJobs };

/** The text sent with a ship card: who, the couple name, the percentage and the verdict. */
export function shipText(first: Party, second: Party): string {
  const info = ship(first, second);
  const who =
    first.id === second.id
      ? `💞 **${markdownName(first.name)}** + **${markdownName(first.name)}**`
      : `💞 **${markdownName(first.name)}** + **${markdownName(second.name)}** = **${markdownName(info.name)}**`;
  return `${who}\n**${info.percent}%**: ${info.verdict}`;
}

/** Ships two parties: the card as `ship.gif` with `shipText`, rendered as one queued job. */
export async function produceShip(
  first: Party,
  second: Party,
  userId: string,
  deps: Deps = {},
): Promise<Produced> {
  const info = ship(first, second);
  const result = await producePairImage(
    [first.avatarUrl, second.avatarUrl],
    (avatars, signal, deadline) => renderShipCard(avatars, info, { signal, deadline }),
    {
      kind: 'ship',
      fileName: 'ship.gif',
      alt: 'Ship card: two profile pictures and their match percentage',
      userId,
    },
    deps,
  );
  return 'file' in result ? { ...result, content: shipText(first, second) } : result;
}

/** Who is drawn doing an action to whom, by cast: the bot stands in for a kind self-action. */
export function actionParties(
  cast: ActionCast,
  actor: Party,
  target: Party,
  bot: Party | null,
): [Party, Party] {
  if (cast === 'self-bot' && bot) return [bot, actor];
  if (cast === 'self' || cast === 'self-bot') return [actor, actor];
  return [actor, target];
}

/** The cast of `actor` doing `action` to `target` (a kind self-action needs the bot to stand in). */
export function castOf(
  action: ActionName,
  actor: Party,
  target: Party,
  bot: Party | null,
): ActionCast {
  const cast = actionCast(action, actor.id, target.id, bot?.id ?? null);
  return cast === 'self-bot' && !bot ? 'self' : cast;
}

function actionNamesOf(actor: Party, target: Party, bot: Party | null) {
  return {
    actor: markdownName(actor.name),
    target: markdownName(target.name),
    bot: markdownName(bot?.name ?? 'Tincazz'),
  };
}

/** The text sent with an action GIF, without its count line. */
export function actionText(
  action: ActionName,
  actor: Party,
  target: Party,
  bot: Party | null,
): string {
  return actionLine(action, castOf(action, actor, target, bot), actionNamesOf(actor, target, bot));
}

/** Where an action is counted: a server with the bot in it. */
export interface ActionCounter {
  db: Db;
  guildId: string;
  now?: number;
}

/**
 * Who an action counts from and to, or `null` when it is not counted: only current members of
 * the server, never a bot. A self-action counts to the actor, also when the bot stands in for
 * them; an action done to a bot (this one included) or to someone who is not a member does not
 * count, so every row belongs to members the members reconcile can purge.
 */
export function countedSides(
  cast: ActionCast,
  actor: Party,
  target: Party,
): { from: string; to: string } | null {
  if (!actor.member || actor.bot) return null;
  if (cast === 'self' || cast === 'self-bot') return { from: actor.id, to: actor.id };
  if (cast === 'to-bot' || !target.member || target.bot) return null;
  return { from: actor.id, to: target.id };
}

/** Counts an action when `countedSides` allows it and returns its count line, else `null`. */
export function countAction(
  counter: ActionCounter,
  action: ActionName,
  actor: Party,
  target: Party,
  bot: Party | null,
): string | null {
  const cast = castOf(action, actor, target, bot);
  const sides = countedSides(cast, actor, target);
  if (!sides) return null;
  const { count, counted } = recordAction(counter.db, {
    guildId: counter.guildId,
    action,
    fromUserId: sides.from,
    toUserId: sides.to,
    now: counter.now ?? Date.now(),
  });
  return countLine(action, cast, actionNamesOf(actor, target, bot), count, counted);
}

/**
 * `/act stats`: what two members did to each other (or one did to themselves) in a server. Every
 * line starts with an emoji, never a name (see `actionLine` in `actions.ts`).
 */
export function pairStatsText(first: Party, second: Party, counts: readonly PairCounts[]): string {
  const a = markdownName(first.name);
  const b = markdownName(second.name);
  const self = first.id === second.id;
  const title = self ? `### 💞 ${a} to themselves` : `### 💞 ${a} and ${b}`;
  if (counts.length === 0) return `${title}\nNothing yet. Try \`/act hug\`!`;
  const n = (value: number) => value.toLocaleString('en-US');
  const lines = counts.map(({ action, given, received }) => {
    const { emoji, plural } = actionInfo[action];
    const label = `${emoji} **${plural.charAt(0).toUpperCase()}${plural.slice(1)}**`;
    return self
      ? `${label}: ${n(given)}`
      : `${label}: ${a} → ${b} **${n(given)}** · ${b} → ${a} **${n(received)}**`;
  });
  return [title, ...lines].join('\n');
}

/**
 * An action as `<action>.gif` with `actionText`, both avatars downloaded in one queued job. With a
 * `counter` (a server with the bot) the action is counted once the GIF is made, when
 * `countedSides` allows it, and the count line added; without one (a DM, a server without the
 * bot) nothing is counted.
 */
export async function produceAction(
  action: ActionName,
  actor: Party,
  target: Party,
  bot: Party | null,
  userId: string,
  counter: ActionCounter | null,
  deps: Deps = {},
): Promise<Produced> {
  const [left, right] = actionParties(castOf(action, actor, target, bot), actor, target, bot);
  const result = await producePairImage(
    [left.avatarUrl, right.avatarUrl],
    (avatars, signal, deadline) =>
      renderAction(action, avatars, {
        signal,
        deadline,
        names: [cardName(cleanDisplayName(left.name)), cardName(cleanDisplayName(right.name))],
      }),
    {
      kind: action,
      fileName: `${action}.gif`,
      alt: `Animation of one profile picture that ${actionInfo[action].verb} another`,
      userId,
    },
    deps,
  );
  if (!('file' in result)) return result;
  const text = actionText(action, actor, target, bot);
  const line = counter ? countAction(counter, action, actor, target, bot) : null;
  return { ...result, content: line ? `${text}\n${line}` : text };
}
