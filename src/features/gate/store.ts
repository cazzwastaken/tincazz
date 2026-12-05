import { and, eq, isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.js';
import { type GateAgeAction, guildSettings } from '../../db/schema.js';

export interface JoinGate {
  /** Where the Verify panel is; undefined while the panel is off. */
  channelId?: string;
  roleId?: string;
  messageId?: string;
  /** 0 means no age check. */
  minAgeDays: number;
  ageAction: GateAgeAction;
}

export function joinGate(db: DbOrTx, guildId: string): JoinGate {
  const row = db.select().from(guildSettings).where(eq(guildSettings.guildId, guildId)).get();
  return {
    channelId: row?.gateChannelId ?? undefined,
    roleId: row?.gateRoleId ?? undefined,
    messageId: row?.gateMessageId ?? undefined,
    minAgeDays: row?.gateMinAgeDays ?? 0,
    ageAction: row?.gateAgeAction ?? 'kick',
  };
}

type GateColumns = Partial<
  Pick<
    typeof guildSettings.$inferInsert,
    'gateChannelId' | 'gateRoleId' | 'gateMessageId' | 'gateMinAgeDays' | 'gateAgeAction'
  >
>;

function writeGate(db: DbOrTx, guildId: string, set: GateColumns, now: number) {
  db.insert(guildSettings)
    .values({ guildId, ...set, updatedAt: now })
    .onConflictDoUpdate({ target: guildSettings.guildId, set: { ...set, updatedAt: now } })
    .run();
}

/** Sets the panel's channel, role and message (the age check is kept); returns the previous gate. */
export function setJoinGate(
  db: DbOrTx,
  guildId: string,
  gate: { channelId: string; roleId: string; messageId: string },
  now: number,
): JoinGate {
  const previous = joinGate(db, guildId);
  writeGate(
    db,
    guildId,
    { gateChannelId: gate.channelId, gateRoleId: gate.roleId, gateMessageId: gate.messageId },
    now,
  );
  return previous;
}

/** Stores a re-posted panel's ID only while the gate's channel is still `channelId`. */
export function setGatePanelMessage(
  db: DbOrTx,
  guildId: string,
  channelId: string,
  messageId: string,
  now: number,
): boolean {
  const result = db
    .update(guildSettings)
    .set({ gateMessageId: messageId, updatedAt: now })
    .where(and(eq(guildSettings.guildId, guildId), eq(guildSettings.gateChannelId, channelId)))
    .run();
  return result.changes > 0;
}

/** Sets the age check; returns the previous gate. */
export function setGateAge(
  db: DbOrTx,
  guildId: string,
  minAgeDays: number,
  ageAction: GateAgeAction,
  now: number,
): JoinGate {
  const previous = joinGate(db, guildId);
  writeGate(db, guildId, { gateMinAgeDays: minAgeDays, gateAgeAction: ageAction }, now);
  return previous;
}

const off: GateColumns = {
  gateChannelId: null,
  gateRoleId: null,
  gateMessageId: null,
  gateMinAgeDays: 0,
  gateAgeAction: 'kick',
};

/** Turns the whole gate off (panel and age check); returns the previous gate. */
export function clearJoinGate(db: DbOrTx, guildId: string, now: number): JoinGate {
  const previous = joinGate(db, guildId);
  writeGate(db, guildId, off, now);
  return previous;
}

/**
 * Turns off the panels that used a deleted channel or role. A `block` age check only works at the
 * button, so it goes too; a `kick` one keeps working without a panel. Returns the guilds changed,
 * with their previous gate.
 */
export function clearGatePanelsUsing(
  db: DbOrTx,
  match: { channelId: string } | { guildId: string; roleId: string },
  now: number,
): { guildId: string; previous: JoinGate }[] {
  const where =
    'channelId' in match
      ? eq(guildSettings.gateChannelId, match.channelId)
      : and(eq(guildSettings.guildId, match.guildId), eq(guildSettings.gateRoleId, match.roleId));
  const guilds = db
    .select({ guildId: guildSettings.guildId })
    .from(guildSettings)
    .where(where)
    .all();
  return guilds.map(({ guildId }) => {
    const previous = joinGate(db, guildId);
    writeGate(
      db,
      guildId,
      {
        gateChannelId: null,
        gateRoleId: null,
        gateMessageId: null,
        ...(previous.ageAction === 'block' ? { gateMinAgeDays: 0, gateAgeAction: 'kick' } : {}),
      },
      now,
    );
    return { guildId, previous };
  });
}

/** Whether this channel holds the join gate's panel. */
export function isGateChannel(db: DbOrTx, guildId: string, channelId: string): boolean {
  return joinGate(db, guildId).channelId === channelId;
}

/** Why a channel can't be used as something else because the panel is there. */
export const gateChannelTaken = (channelId: string, as: string) =>
  `<#${channelId}> holds the join gate's Verify panel, so it can't be ${as}.`;

/** Whether `roleId` is the role the gate's Verify button gives. */
export function isGateRole(db: DbOrTx, guildId: string, roleId: string): boolean {
  return joinGate(db, guildId).roleId === roleId;
}

/** Guilds with a gate panel, for the startup check. */
export function gatePanelGuilds(db: DbOrTx): string[] {
  return db
    .select({ guildId: guildSettings.guildId })
    .from(guildSettings)
    .where(isNotNull(guildSettings.gateChannelId))
    .all()
    .map(({ guildId }) => guildId);
}
