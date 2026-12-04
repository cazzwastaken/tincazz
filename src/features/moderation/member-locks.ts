import { container } from '@sapphire/framework';

declare module '@sapphire/pieces' {
  interface Container {
    /** `guildId:userId` of members with a moderation write running, from staff or a timer. */
    moderationMemberLocks?: Set<string>;
  }
}

// On the container so every loaded copy of this module shares them.
const locks = () => {
  container.moderationMemberLocks ??= new Set();
  return container.moderationMemberLocks;
};

/** Takes the per-user guard, or returns false when another write for that user is running. */
export function lockMember(guildId: string, userId: string): boolean {
  const key = `${guildId}:${userId}`;
  if (locks().has(key)) return false;
  locks().add(key);
  return true;
}

export function unlockMember(guildId: string, userId: string): void {
  locks().delete(`${guildId}:${userId}`);
}
