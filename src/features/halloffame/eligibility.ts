import { MessageType } from 'discord.js';

/** What the decision needs to know about a channel; threads carry their parent's resolved facts. */
export interface ChannelFacts {
  id: string;
  /** The parent channel of a thread. */
  parentId?: string | undefined;
  /** The category of the channel (of the parent, for a thread). */
  categoryId?: string | undefined;
  isThread: boolean;
  isPrivateThread: boolean;
  /** Already resolved from the parent for a thread. */
  nsfw: boolean;
  /**
   * Who can view the channel, resolved from the parent for a thread: the ids of the roles
   * (`@everyone` included, its id is the guild id) whose own permissions let them view it, and of
   * members with an explicit overwrite that lets them. Roles with Administrator and the bot itself
   * are left out. Undefined when it could not be resolved, which is never safe to post from or into.
   */
  audience: readonly string[] | undefined;
  /** The id of the `@everyone` role (the guild id); undefined when unknown, which is never relied on. */
  everyoneId?: string | undefined;
  /**
   * The explicit View Channel overwrites, resolved from the parent for a thread. Roles with
   * Administrator and the bot itself are left out. Undefined when it could not be resolved, which
   * is never safe to post from or into.
   */
  overwrites: ViewOverwrites | undefined;
}

/** The channel's own View Channel permission overwrites, by id. */
export interface ViewOverwrites {
  /** Roles (`@everyone` included) and members that an overwrite denies View Channel. */
  denied: readonly string[];
  /** The roles among `denied`, without `@everyone`. */
  deniedRoles: readonly string[];
  /** Roles other than `@everyone` that an overwrite explicitly allows View Channel. */
  allowedRoles: readonly string[];
  /** Members that an overwrite explicitly allows View Channel (also listed in the audience). */
  allowedMembers?: readonly string[] | undefined;
}

export interface AuthorFacts {
  bot: boolean;
  webhook: boolean;
}

export interface EligibilitySettings {
  channelId: string | undefined;
}

/** Why a message is not eligible. Closed, so every surface can explain every case. */
export type IneligibleReason =
  | 'hall-disabled'
  | 'hall-unavailable'
  | 'hall-channel'
  | 'honeypot'
  | 'exempt'
  | 'private-thread'
  | 'nsfw-to-sfw'
  | 'audience-mismatch'
  | 'bot-author'
  | 'webhook-author'
  | 'message-type';

export type Eligibility = { ok: true } | { ok: false; reason: IneligibleReason };

/** Only plain messages and replies are inducted (not joins, boosts, pins, commands...). */
const allowedMessageTypes: ReadonlySet<number> = new Set([MessageType.Default, MessageType.Reply]);

export function isInductableMessageType(type: number): boolean {
  return allowedMessageTypes.has(type);
}

const ok: Eligibility = { ok: true };
const no = (reason: IneligibleReason): Eligibility => ({ ok: false, reason });

/** Whether the channel, its parent (for a thread) or its category is in `exemptIds`. */
export function isExempt(channel: ChannelFacts, exemptIds: Iterable<string>): boolean {
  const exempt = exemptIds instanceof Set ? exemptIds : new Set(exemptIds);
  return (
    exempt.has(channel.id) ||
    (channel.parentId !== undefined && exempt.has(channel.parentId)) ||
    (channel.categoryId !== undefined && exempt.has(channel.categoryId))
  );
}

/**
 * The cheap checks that need only ids, so a reaction can be dropped before any fetch: hall
 * disabled, the source is the hall (or a thread in it) or the honeypot (or a thread in it), or it
 * is exempt.
 */
export function channelEligibility(
  settings: EligibilitySettings,
  exemptIds: Iterable<string>,
  honeypotChannelId: string | undefined,
  source: ChannelFacts,
): Eligibility {
  const hallId = settings.channelId;
  if (hallId === undefined) return no('hall-disabled');
  if (source.id === hallId || source.parentId === hallId) return no('hall-channel');
  if (
    honeypotChannelId !== undefined &&
    (source.id === honeypotChannelId || source.parentId === honeypotChannelId)
  ) {
    return no('honeypot');
  }
  if (isExempt(source, exemptIds)) return no('exempt');
  return ok;
}

/**
 * Whether everyone who can see the hall could already see the source. It fails closed, so an
 * unknown audience or unknown overwrites never qualify, and it asks for three things:
 *
 * 1. every id in the hall's audience is in the source's (who is let in), except a member the hall
 *    lets in by overwrite when `@everyone` can view the source, that member is not denied on it
 *    and it denies no role: such a member opens the source too, whatever roles they hold (Discord
 *    applies `@everyone`, then the role overwrites, which then can only allow, then the member's
 *    own);
 * 2. every custom role or member the source denies View Channel is denied it on the hall too (a deny
 *    that Discord combines per member, which the audience of single roles cannot show: someone
 *    holding a gating role and a restricted role is locked out of the source but not the hall);
 * 3. when the source denies a role View Channel, every role the hall explicitly allows is also
 *    explicitly allowed on the source, because a role allow overwrite beats the role denies.
 *
 * It compares overwrites, not who actually holds which roles, so it can refuse more than needed.
 */
export function audienceCovers(source: ChannelFacts, hall: ChannelFacts): boolean {
  const gaps = audienceGaps(source, hall);
  return (
    gaps !== undefined &&
    gaps.extra.length === 0 &&
    gaps.undenied.length === 0 &&
    gaps.unmatchedAllows.length === 0
  );
}

/** The ids that break each of the three rules of `audienceCovers`. */
export interface AudienceGaps {
  /** Can view the hall but not the source. */
  extra: string[];
  /** Denied on the source but not on the hall. */
  undenied: string[];
  /** Allowed on the hall by overwrite but not on the source, while the source denies a role. */
  unmatchedAllows: string[];
}

/** What keeps the hall from covering the source; undefined when either could not be resolved. */
export function audienceGaps(source: ChannelFacts, hall: ChannelFacts): AudienceGaps | undefined {
  if (!source.audience || !hall.audience || !source.overwrites || !hall.overwrites)
    return undefined;
  const seen = new Set(source.audience);
  const sourceDenied = new Set(source.overwrites.denied);
  const everyoneOpens =
    source.everyoneId !== undefined &&
    seen.has(source.everyoneId) &&
    source.overwrites.deniedRoles.length === 0;
  const hallMembers = new Set(hall.overwrites.allowedMembers ?? []);
  const covered = (id: string) =>
    seen.has(id) || (everyoneOpens && hallMembers.has(id) && !sourceDenied.has(id));
  const hallDenied = new Set(hall.overwrites.denied);
  const sourceAllowed = new Set(source.overwrites.allowedRoles);
  return {
    extra: hall.audience.filter((id) => !covered(id)),
    // @everyone's overwrite applies before custom role overwrites. Its effective
    // permission is already compared in extra, both on its own and with each role.
    undenied: source.overwrites.denied.filter(
      (id) => id !== source.everyoneId && !hallDenied.has(id),
    ),
    unmatchedAllows:
      source.overwrites.deniedRoles.length > 0
        ? hall.overwrites.allowedRoles.filter((id) => !sourceAllowed.has(id))
        : [],
  };
}

/**
 * Whether a message may be inducted. Does not let a message reach a hall that someone can open
 * who could not open the source, judged by View Channel only (private threads are never inducted,
 * and the hall's audience must be within the source's; restricted message history and voice or
 * stage text chats are known exceptions, see docs/halloffame.md), and never lets NSFW content reach
 * a hall that is not NSFW.
 */
export function eligibility(
  settings: EligibilitySettings,
  exemptIds: Iterable<string>,
  honeypotChannelId: string | undefined,
  source: ChannelFacts,
  /** The hall channel's facts, or undefined when it cannot be resolved (deleted, not cached). */
  hall: ChannelFacts | undefined,
  author: AuthorFacts,
  messageType: number,
): Eligibility {
  const channel = channelEligibility(settings, exemptIds, honeypotChannelId, source);
  if (!channel.ok) return channel;
  if (source.isPrivateThread) return no('private-thread');
  // Without the hall's facts nothing can be proven safe, so refuse.
  if (!hall) return no('hall-unavailable');
  if (source.nsfw && !hall.nsfw) return no('nsfw-to-sfw');
  if (!audienceCovers(source, hall)) return no('audience-mismatch');
  if (author.bot) return no('bot-author');
  if (author.webhook) return no('webhook-author');
  if (!isInductableMessageType(messageType)) return no('message-type');
  return ok;
}

export interface GuardNote {
  reason: IneligibleReason;
  /** Short name for a list. */
  title: string;
  /** What happens and why, in a sentence staff can read. */
  text: string;
}

/**
 * Every guard in plain words, in the order they are checked, for `/help`, the docs and the settings
 * card, so the silent skips are explained in one place.
 */
export const guardNotes: readonly GuardNote[] = [
  {
    reason: 'hall-disabled',
    title: 'No hall channel',
    text: 'Nothing is inducted until staff pick a hall channel.',
  },
  {
    reason: 'hall-unavailable',
    title: 'Missing hall channel',
    text: 'Nothing is inducted while the bot cannot see the hall channel.',
  },
  {
    reason: 'hall-channel',
    title: 'The hall itself',
    text: 'Messages in the hall channel (and its threads) are never inducted again.',
  },
  {
    reason: 'honeypot',
    title: 'The honeypot',
    text: 'The honeypot channel is never inducted.',
  },
  {
    reason: 'exempt',
    title: 'Exempt channels',
    text: 'Messages in an exempt channel, a thread of one, or a channel in an exempt category are skipped.',
  },
  {
    reason: 'private-thread',
    title: 'Private threads',
    text: 'Messages in private threads are never inducted, since the hall cannot tell who was invited.',
  },
  {
    reason: 'nsfw-to-sfw',
    title: 'Age-restricted channels',
    text: 'Messages from an age-restricted channel are skipped unless the hall channel is age-restricted too.',
  },
  {
    reason: 'audience-mismatch',
    title: 'Private channels',
    text: "A message is only posted into a hall that nobody can open who couldn't already open the original channel (View Channel): every role let into the hall must be let into the channel (a member the hall lets in by name is fine while everyone can see the channel and it hides itself from no role), every custom role or member the channel denies View Channel must also be denied in the hall, and when the channel hides itself from a role, a role the hall lets in by overwrite must be let into the channel by overwrite as well. The check compares channel permissions, not who holds which roles, so it errs on the side of refusing: exempt a channel to keep it out for good.",
  },
  {
    reason: 'bot-author',
    title: 'Bots and apps',
    text: "Messages written by bots and apps are never inducted, this bot's own polls, giveaways and cards included, and bots never count as reactions.",
  },
  {
    reason: 'webhook-author',
    title: 'Webhooks',
    text: 'Messages sent through webhooks, announcements followed into a channel included, are never inducted.',
  },
  {
    reason: 'message-type',
    title: 'System messages',
    text: 'Only normal messages and replies count, not joins, boosts, pins or command results.',
  },
];

const noteByReason = new Map(guardNotes.map((note) => [note.reason, note]));

export function guardNote(reason: IneligibleReason): GuardNote {
  const note = noteByReason.get(reason);
  if (!note) throw new Error(`no guard note for ${reason}`);
  return note;
}
