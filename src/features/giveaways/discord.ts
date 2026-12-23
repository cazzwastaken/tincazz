import { createHash } from 'node:crypto';
import {
  type APIGuildMember,
  type APIReaction,
  type Client,
  DiscordAPIError,
  MessageFlags,
  type RESTGetAPIChannelMessageReactionUsersResult,
  type RESTGetAPIChannelMessageResult,
  type RESTGetAPIChannelMessagesResult,
  type RESTGetAPIGuildMembersResult,
  RESTJSONErrorCodes,
  type RESTPostAPIChannelMessageResult,
  type RESTPostAPICurrentUserCreateDMChannelResult,
  ReactionType,
  Routes,
} from 'discord.js';
import { type GiveawayView, giveawayCard } from './cards.js';
import { giveaway } from './config.js';
import type { Giveaway } from './store.js';

/** Where a giveaway is posted. */
export type GiveawayPost = Pick<Giveaway, 'channelId'> & { messageId: string };

/** The setup note's text, without the ping. */
const setupText = (row: Pick<Giveaway, 'id'>) => `🎁 Setting up Tincazz giveaway #${row.id}…`;

/**
 * The setup note posted before the card: the ping (when there is one) goes out here, so editing
 * the note into the card never pings again. Only a giveaway still being published pings: a
 * cancelled one posts its note for the record, quietly.
 */
export function setupMessage(row: Pick<Giveaway, 'id' | 'status' | 'pingRoleId'>) {
  const roleId = row.status === 'publishing' ? row.pingRoleId : null;
  return roleId === null
    ? { content: setupText(row), allowed_mentions: { parse: [] as [] } }
    : {
        content: `${setupText(row)} <@&${roleId}>`,
        allowed_mentions: { parse: [] as [], roles: [roleId] },
      };
}

/** Whether `content` is this giveaway's setup note, with or without its ping. */
function isSetupNote(row: Pick<Giveaway, 'id' | 'pingRoleId'>, content: string): boolean {
  const text = setupText(row);
  return (
    content === text || (row.pingRoleId !== null && content === `${text} <@&${row.pingRoleId}>`)
  );
}

/**
 * Posts the giveaway's setup note once: a note accepted before a crash is found again by
 * scanning the channel back to the giveaway's creation snowflake, and the post carries the
 * creation ID as its nonce so a retried request is deduplicated too.
 */
export async function recoverOrPostGiveaway(client: Client<true>, row: Giveaway): Promise<string> {
  if (!row.creationId) throw new Error('Missing giveaway creation ID');
  const route = Routes.channelMessages(row.channelId);
  const creationTime = BigInt(row.creationId) >> 22n;
  const query = new URLSearchParams({ limit: '100' });
  // The nonce also deduplicates Discord REST retries, but Discord only retains it briefly.
  // Scan back to the creation time to recover an accepted send even after a long restart.
  for (;;) {
    const messages = (await client.rest.get(route, { query })) as RESTGetAPIChannelMessagesResult;
    let oldest: bigint | undefined;
    for (const message of messages) {
      const id = BigInt(message.id);
      if (
        id >> 22n >= creationTime &&
        message.author.id === client.user.id &&
        isSetupNote(row, message.content)
      ) {
        return message.id;
      }
      if (oldest === undefined || id < oldest) oldest = id;
    }
    if (messages.length < 100 || oldest === undefined || oldest >> 22n < creationTime) break;
    const before = oldest.toString();
    if (before === query.get('before')) throw new Error('Giveaway history cursor did not advance');
    query.set('before', before);
  }

  const message = (await client.rest.post(route, {
    body: { ...setupMessage(row), nonce: row.creationId, enforce_nonce: true },
  })) as RESTPostAPIChannelMessageResult;
  return message.id;
}

/** The post as Discord has it now (never the gateway cache). */
export async function fetchGiveawayMessage(client: Client<true>, post: GiveawayPost) {
  return (await client.rest.get(
    Routes.channelMessage(post.channelId, post.messageId),
  )) as RESTGetAPIChannelMessageResult;
}

/** Edits the post into the giveaway's card; Discord refuses a card that keeps content or embeds. */
export async function editGiveawayCard(
  client: Client<true>,
  post: GiveawayPost,
  view: GiveawayView,
): Promise<RESTGetAPIChannelMessageResult> {
  return (await client.rest.patch(Routes.channelMessage(post.channelId, post.messageId), {
    body: {
      content: null,
      embeds: [],
      components: [giveawayCard(view).toJSON()],
      flags: MessageFlags.IsComponentsV2,
      allowed_mentions: { parse: [] },
    },
  })) as RESTGetAPIChannelMessageResult;
}

/**
 * The nonce of a round's winner announcement: the same for every retry of that round, so a
 * repeated post that Discord already accepted is not posted twice. 25 characters at most.
 */
export function announcementNonce(row: Pick<Giveaway, 'guildId' | 'id'>, round: number): string {
  const hash = createHash('sha256').update(`${row.guildId}:${row.id}:${round}`).digest('hex');
  return `gw${BigInt(`0x${hash.slice(0, 20)}`).toString(36)}`;
}

/** Posts a winner announcement as a reply to the giveaway's post (or plainly once it is gone). */
export async function postAnnouncement(
  client: Client<true>,
  row: Pick<Giveaway, 'guildId' | 'id' | 'channelId' | 'messageId'>,
  round: number,
  body: object,
): Promise<void> {
  await client.rest.post(Routes.channelMessages(row.channelId), {
    body: {
      ...body,
      ...(row.messageId === null
        ? {}
        : { message_reference: { message_id: row.messageId, fail_if_not_exists: false } }),
      nonce: announcementNonce(row, round),
      enforce_nonce: true,
    },
  });
}

/** Opens a DM with the user and sends `body` there, mentioning nobody. */
export async function sendDirectMessage(
  client: Client<true>,
  userId: string,
  body: object,
): Promise<void> {
  const channel = (await client.rest.post(Routes.userChannels(), {
    body: { recipient_id: userId },
  })) as RESTPostAPICurrentUserCreateDMChannelResult;
  await client.rest.post(Routes.channelMessages(channel.id), {
    body: { ...body, allowed_mentions: { parse: [] } },
  });
}

/** Gives (`add`) or takes back a member's role, with an audit log reason. */
export async function setMemberRole(
  client: Client<true>,
  target: { guildId: string; userId: string; roleId: string },
  add: boolean,
  reason: string,
): Promise<void> {
  const route = Routes.guildMemberRole(target.guildId, target.userId, target.roleId);
  if (add) await client.rest.put(route, { reason });
  else await client.rest.delete(route, { reason });
}

/** Every member of the server, a page at a time (needs the Server Members intent). */
export async function* memberPages(
  client: Client<true>,
  guildId: string,
): AsyncGenerator<APIGuildMember[]> {
  let after = 0n;
  for (;;) {
    const query = new URLSearchParams({
      limit: String(giveaway.memberPageSize),
      after: after.toString(),
    });
    const members = (await client.rest.get(Routes.guildMembers(guildId), {
      query,
    })) as RESTGetAPIGuildMembersResult;
    yield members;
    if (members.length < giveaway.memberPageSize) return;
    const cursor = after;
    for (const { user } of members) {
      const id = BigInt(user.id);
      if (id > after) after = id;
    }
    if (after === cursor) throw new Error('Discord returned a member page without advancing');
  }
}

/** Not in the server: left or banned (Unknown Member), or the account was deleted (Unknown User). */
const absentMemberCodes: ReadonlySet<unknown> = new Set([
  RESTJSONErrorCodes.UnknownMember,
  RESTJSONErrorCodes.UnknownUser,
]);

/**
 * The member as Discord has them now, or null when they are no longer in the server. Any other
 * error throws, so a draw never skips someone over a passing failure.
 */
export async function fetchMember(
  client: Client<true>,
  guildId: string,
  userId: string,
): Promise<APIGuildMember | null> {
  try {
    return (await client.rest.get(Routes.guildMember(guildId, userId))) as APIGuildMember;
  } catch (error) {
    if (error instanceof DiscordAPIError && absentMemberCodes.has(error.code)) return null;
    throw error;
  }
}

export function isGiveawayMessageGone(error: unknown): boolean {
  return (
    error instanceof DiscordAPIError &&
    (error.code === RESTJSONErrorCodes.UnknownChannel ||
      error.code === RESTJSONErrorCodes.UnknownMessage)
  );
}

export function isGiveawayAccessError(error: unknown): boolean {
  return error instanceof DiscordAPIError && error.status === 403;
}

/** Edit limits that pass with time: old message edits (30046), announcement edits, write rates. */
const editLimitCodes: ReadonlySet<unknown> = new Set([
  RESTJSONErrorCodes.MaximumNumberOfEditsToMessagesOlderThanOneHourReached,
  RESTJSONErrorCodes.AnnouncementEditLimitExceeded,
  RESTJSONErrorCodes.ChannelWriteRateLimit,
  RESTJSONErrorCodes.ServerWriteRateLimit,
]);

/** Whether Discord refused a card edit only for now (retry later, nothing is wrong). */
export function isCardEditLimited(error: unknown): boolean {
  return error instanceof DiscordAPIError && editLimitCodes.has(error.code);
}

/** Why a role change can fail for every winner alike: the role is gone, or the bot may not give it. */
export function isRoleUnusable(error: unknown): boolean {
  return (
    error instanceof DiscordAPIError &&
    (error.status === 403 || error.code === RESTJSONErrorCodes.UnknownRole)
  );
}

/** The reaction pre-button giveaways were entered with. */
export function entryReaction(emoji: { id?: string | null; name?: string | null }): boolean {
  return !emoji.id && emoji.name === giveaway.emoji;
}

/**
 * Everyone who reacted with the entry emoji to a pre-button giveaway (normal and super
 * reactions), without bots and the host: imported once as its entrants.
 */
export async function legacyReactors(
  client: Client<true>,
  post: GiveawayPost & Pick<Giveaway, 'hostId'>,
  reaction: APIReaction | undefined,
): Promise<string[]> {
  if (!reaction) return [];

  const route = Routes.channelMessageReaction(
    post.channelId,
    post.messageId,
    encodeURIComponent(giveaway.emoji),
  );
  const entrants = new Set<string>();
  for (const type of [ReactionType.Normal, ReactionType.Burst]) {
    const count =
      type === ReactionType.Normal ? reaction.count_details.normal : reaction.count_details.burst;
    if (count === 0) continue;

    let after: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ type: String(type), limit: '100' });
      if (after) query.set('after', after);
      const users = (await client.rest.get(route, {
        query,
      })) as RESTGetAPIChannelMessageReactionUsersResult;
      const cursor = BigInt(after ?? 0);
      let highestId = cursor;
      for (const user of users) {
        if (!user.bot && user.id !== post.hostId) entrants.add(user.id);
        const id = BigInt(user.id);
        if (id > highestId) highestId = id;
      }
      if (users.length < 100) break;
      // Discord's cursor is a user snowflake, independent of reaction time.
      if (highestId === cursor) {
        throw new Error('Discord returned a reaction page without advancing its cursor');
      }
      after = highestId.toString();
    }
  }
  return [...entrants];
}
