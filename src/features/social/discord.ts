import type {
  APIInteractionDataResolvedGuildMember,
  APIInteractionGuildMember,
  GuildMember,
  Message,
  User,
} from 'discord.js';
import {
  avatarUrl,
  type Fetcher,
  type ImageJobs,
  type Produced,
  producePairImage,
} from '../imaging/index.js';
import { type ActionCast, type ActionName, actionCast, actionLine } from './actions.js';
import { displayNameOf, markdownName } from './names.js';
import { renderAction } from './scenes.js';
import { ship } from './ship.js';
import { renderShipCard } from './ship-card.js';

/** One side of a social image: who it is, the name people see and their avatar. */
export interface Party {
  id: string;
  name: string;
  avatarUrl: string;
  bot?: boolean;
}

type AnyMember = GuildMember | APIInteractionGuildMember | APIInteractionDataResolvedGuildMember;

/** A party from a user and, when known, their member in the server (nickname, server avatar). */
export function partyOf(user: User, member?: AnyMember | null): Party {
  return {
    id: user.id,
    name: displayNameOf(user, member),
    avatarUrl: avatarUrl(user, member ?? null),
    bot: user.bot,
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
    (avatars, signal) => renderShipCard(avatars, info, { signal }),
    { kind: 'ship', fileName: 'ship.gif', userId },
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

/** The text sent with an action GIF, without its count line. */
export function actionText(
  action: ActionName,
  actor: Party,
  target: Party,
  bot: Party | null,
): string {
  return actionLine(action, castOf(action, actor, target, bot), {
    actor: markdownName(actor.name),
    target: markdownName(target.name),
    bot: markdownName(bot?.name ?? 'Tincazz'),
  });
}

/** An action as `<action>.gif` with `actionText`, both avatars downloaded in one queued job. */
export async function produceAction(
  action: ActionName,
  actor: Party,
  target: Party,
  bot: Party | null,
  userId: string,
  deps: Deps = {},
): Promise<Produced> {
  const [left, right] = actionParties(castOf(action, actor, target, bot), actor, target, bot);
  const result = await producePairImage(
    [left.avatarUrl, right.avatarUrl],
    (avatars, signal) => renderAction(action, avatars, { signal }),
    { kind: action, fileName: `${action}.gif`, userId },
    deps,
  );
  return 'file' in result ? { ...result, content: actionText(action, actor, target, bot) } : result;
}
