import { container } from '@sapphire/framework';
import { type GuildMember, RESTJSONErrorCodes } from 'discord.js';
import { gateJoin, gateKickPending } from '../gate/kick.js';
import { logEconomy } from '../logs/send.js';
import { markPresent } from '../members/departures.js';
import { enforceAlwaysRoles } from '../roles/enforce.js';
import type { Job } from '../scheduler/runner.js';
import { assignAutoRoles } from './assign.js';
import {
  clearGatePending,
  consumeScreening,
  forgetScreening,
  pendingScreening,
  pendingScreenings,
  rememberScreening,
} from './screening-store.js';

/** Record an allowed join, even when membership screening still holds the roles. */
export function recordMemberJoin(member: GuildMember) {
  if (member.user.bot) return;
  const wallet = markPresent(container.db, member.guild.id, member.id);
  if (wallet) {
    void logEconomy(member.guild.id, {
      type: 'member_restored',
      userId: member.id,
      balance: wallet.balance,
    });
  }
}

const assigning = new Set<string>();

export async function finishScreening(
  member: GuildMember,
  {
    observed = false,
    retryGate = false,
    applyAlways = retryGate,
  }: { observed?: boolean; retryGate?: boolean; applyAlways?: boolean } = {},
) {
  const { guild, id, joinedTimestamp: joinedAt } = member;
  if (joinedAt == null || gateKickPending(member)) return;
  const cached = guild.members.cache.get(id);
  if (cached && cached.joinedTimestamp !== joinedAt) {
    if (retryGate) forgetScreening(guild.id, id, joinedAt);
    return;
  }
  if (observed && member.pending === false) rememberScreening(member);
  const row = pendingScreening(guild.id, id, joinedAt);
  if (!row || (row.gatePending ? !retryGate : member.pending !== false)) return;
  const key = `${guild.id}:${id}:${joinedAt}`;
  if (assigning.has(key)) return;
  assigning.add(key);
  try {
    if (row.gatePending) {
      const cachedPending = cached?.pending;
      const gate = await gateJoin(member, { retry: true });
      if (gate === 'retry-check' || gate === 'unconfirmed') return;
      const current = guild.members.cache.get(id);
      if (
        gate === 'kicked' ||
        gate === 'stale' ||
        (current && current.joinedTimestamp !== joinedAt)
      ) {
        forgetScreening(guild.id, id, joinedAt);
        return;
      }
      if (!pendingScreening(guild.id, id, joinedAt)?.gatePending) return;
      // A screening update may have arrived while the gate was waiting for its decision.
      if (current && (current !== cached || current.pending !== cachedPending)) member = current;
      recordMemberJoin(member);
      clearGatePending(guild.id, id, joinedAt);
      if (member.pending !== false) return;
    }
    const assigned = await assignAutoRoles(member);
    if (applyAlways) await enforceAlwaysRoles(member);
    if (assigned) consumeScreening(guild.id, id, joinedAt);
  } finally {
    assigning.delete(key);
  }
}

export const screeningJob: Job = {
  name: 'pending-screenings',
  everyMs: 3_600_000,
  async run(client) {
    for (const row of pendingScreenings()) {
      const guild = client.guilds.cache.get(row.guildId);
      if (!guild) continue;
      try {
        const member = await guild.members.fetch({ user: row.userId, force: true, cache: false });
        if (member.joinedTimestamp === row.joinedAt)
          await finishScreening(member, { retryGate: true });
        else if (member.joinedTimestamp !== null)
          forgetScreening(row.guildId, row.userId, row.joinedAt);
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === RESTJSONErrorCodes.UnknownMember
        )
          forgetScreening(row.guildId, row.userId, row.joinedAt);
        else container.logger.warn('Could not check pending screening', error);
      }
    }
    return true;
  },
};
