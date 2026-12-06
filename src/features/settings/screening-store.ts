import { container } from '@sapphire/framework';
import type { GuildMember } from 'discord.js';
import { and, eq, lte, sql } from 'drizzle-orm';
import { pendingScreenings as pending } from '../../db/schema.js';

function identity(guildId: string, userId: string, joinedAt?: number) {
  return and(
    eq(pending.guildId, guildId),
    eq(pending.userId, userId),
    joinedAt === undefined ? undefined : eq(pending.joinedAt, joinedAt),
  );
}

export function pendingScreenings() {
  return container.db.select().from(pending).all();
}

export function pendingScreening(guildId: string, userId: string, joinedAt: number) {
  return container.db
    .select()
    .from(pending)
    .where(identity(guildId, userId, joinedAt))
    .get();
}

export function forgetScreening(guildId: string, userId: string, joinedAt?: number) {
  container.db
    .delete(pending)
    .where(identity(guildId, userId, joinedAt))
    .run();
}

/** A role write that was already running must not delete a newly flagged age check. */
export function consumeScreening(guildId: string, userId: string, joinedAt: number) {
  container.db
    .delete(pending)
    .where(and(identity(guildId, userId, joinedAt), eq(pending.gatePending, false)))
    .run();
}

export function clearGatePending(guildId: string, userId: string, joinedAt: number): boolean {
  const result = container.db
    .update(pending)
    .set({ gatePending: false })
    .where(and(identity(guildId, userId, joinedAt), eq(pending.gatePending, true)))
    .run();
  return result.changes !== 0;
}

export function rememberScreening(member: GuildMember, gatePending = false): boolean {
  const { guild, id: userId, joinedTimestamp: joinedAt } = member;
  if (joinedAt == null) return false;
  const result = container.db
    .insert(pending)
    .values({ guildId: guild.id, userId, joinedAt, gatePending })
    .onConflictDoUpdate({
      target: [pending.guildId, pending.userId],
      set: {
        joinedAt,
        // Observing ordinary screening must not clear the gate for the same membership.
        gatePending:
          gatePending || sql`${pending.joinedAt} = ${joinedAt} AND ${pending.gatePending}`,
      },
      setWhere: lte(pending.joinedAt, joinedAt),
    })
    .run();
  return result.changes !== 0;
}
