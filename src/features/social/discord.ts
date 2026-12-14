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
import { displayNameOf, markdownName } from './names.js';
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
