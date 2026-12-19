import { container } from '@sapphire/framework';
import { logConfig } from '../logs/send.js';

declare module '@sapphire/pieces' {
  interface Container {
    /** `guildId:block` of servers already told that appeals can't get through. */
    appealAlerts?: Set<string>;
  }
}

/** What stops appeals: checking the ban (Ban Members), or posting in the appeals channel. */
export type AppealBlock = 'ban' | 'channel';

// On the container so every loaded copy of this module shares them.
const alerted = () => {
  container.appealAlerts ??= new Set();
  return container.appealAlerts;
};

/**
 * Tells the config log that a banned user's appeal couldn't get through for a reason staff must
 * fix, once per problem until an appeal goes through or the setting changes. Fire-and-forget; an
 * alert that was not posted (no config log, or the send failed) is tried again next time.
 */
export function alertAppealsBlocked(guildId: string, block: AppealBlock, problem: string): void {
  const key = `${guildId}:${block}`;
  if (alerted().has(key)) return;
  alerted().add(key);
  void logConfig(guildId, { type: 'appeals_blocked', problem }).then((posted) => {
    if (!posted) alerted().delete(key);
  });
}

/** An appeal went through or staff changed the setting: the next problem is told again. */
export function clearAppealsBlocked(guildId: string): void {
  alerted().delete(`${guildId}:ban`);
  alerted().delete(`${guildId}:channel`);
}
