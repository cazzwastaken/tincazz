import { PermissionFlagsBits } from 'discord.js';

export const ticketLimits = {
  /** Panels one server can have. */
  maxPanels: 10,
  /** Ticket types on one panel: five rows of five buttons, or one menu of 25 options. */
  maxCategories: 25,
  buttonsPerRow: 5,
  /** Staff roles of one ticket type. */
  maxStaffRoles: 5,
  /** Questions in one ticket type's form (a modal holds five). */
  maxQuestions: 5,
  /** The highest `/tickets config limit`: open tickets one member may have at once. */
  maxOpenPerMember: 10,
  /** The longest `/tickets config autoclose`, in hours (30 days). */
  maxAutoCloseHours: 720,
  titleMax: 80,
  descriptionMax: 1_000,
  /** A button label (Discord allows 80). */
  labelMax: 80,
  /** A menu option's description (Discord allows 100). */
  categoryDescriptionMax: 100,
  welcomeMax: 1_000,
  /** A form question (a modal label allows 45). */
  questionMax: 45,
  placeholderMax: 100,
  shortAnswerMax: 200,
  paragraphAnswerMax: 1_000,
  reasonMax: 300,
  /** A ticket thread or channel name from `/ticket rename`. */
  nameMax: 90,
  /** Staff members a new ticket thread adds by hand, and how many at once. */
  maxThreadStaff: 50,
  threadAddBatch: 5,
  /** A transcript stops after this many messages or bytes, whichever comes first. */
  transcriptMaxMessages: 5_000,
  transcriptMaxBytes: 8 * 1024 * 1024,
  historyPageSize: 100,
  /** How long the DM to the opener may take before closing goes on without it. */
  dmTimeoutMs: 3_000,
  /** A ticket's last activity is written at most this often. */
  activityWriteMs: 60_000,
  /** An open that never finished (a crash mid-open) stops counting against the member's limit. */
  openingStaleMs: 10 * 60_000,
  /** A member may open one ticket per server this often. */
  openCooldownMs: 60_000,
  /** A closed ticket's form answers are removed this long after it closed. */
  answersKeptMs: 30 * 86_400_000,
  panelDebounceMs: 2_000,
  readyStaggerMs: 1_000,
  autoCloseEveryMs: 3_600_000,
  /** Inactive tickets closed per run of the job; the rest wait for the next run. */
  autoCloseBatch: 25,
};

type Need = readonly [bit: bigint, name: string];

/** What the bot needs in a panel's channel to keep the panel posted. */
export const panelPermissions: readonly Need[] = [
  [PermissionFlagsBits.ViewChannel, 'View Channel'],
  [PermissionFlagsBits.SendMessages, 'Send Messages'],
  [PermissionFlagsBits.ReadMessageHistory, 'Read Message History'],
];

/** Plus, for thread tickets: open private threads there, add their people and lock them. */
export const threadPermissions: readonly Need[] = [
  [PermissionFlagsBits.CreatePrivateThreads, 'Create Private Threads'],
  [PermissionFlagsBits.SendMessagesInThreads, 'Send Messages in Threads'],
  [PermissionFlagsBits.ManageThreads, 'Manage Threads'],
];

/**
 * What the opener, staff, added members and the bot get in a ticket channel. The bot must hold each
 * server-wide to grant it.
 */
export const ticketAccess: readonly Need[] = [
  [PermissionFlagsBits.ViewChannel, 'View Channel'],
  [PermissionFlagsBits.SendMessages, 'Send Messages'],
  [PermissionFlagsBits.ReadMessageHistory, 'Read Message History'],
  [PermissionFlagsBits.AttachFiles, 'Attach Files'],
  [PermissionFlagsBits.EmbedLinks, 'Embed Links'],
];

export const ticketAccessBits = ticketAccess.reduce((all, [bit]) => all | bit, 0n);

/** Creating, renaming and deleting ticket channels. */
export const manageChannels: Need = [PermissionFlagsBits.ManageChannels, 'Manage Channels'];

/** Giving or taking a member's access to a ticket channel (`/ticket add` and `remove`). */
export const manageRoles: Need = [PermissionFlagsBits.ManageRoles, 'Manage Roles'];

/** What the bot needs in the transcript channel. */
export const transcriptPermissions: readonly Need[] = [
  [PermissionFlagsBits.ViewChannel, 'View Channel'],
  [PermissionFlagsBits.SendMessages, 'Send Messages'],
  [PermissionFlagsBits.AttachFiles, 'Attach Files'],
  [PermissionFlagsBits.ReadMessageHistory, 'Read Message History'],
];
