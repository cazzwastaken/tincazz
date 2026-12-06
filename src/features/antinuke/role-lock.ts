import { container } from '@sapphire/framework';

type Operation = 'quarantine' | 'restore';

declare module '@sapphire/pieces' {
  interface Container {
    antinukeRoleWrites?: Map<string, Operation>;
  }
}

const key = (guildId: string, userId: string) => `${guildId}:${userId}`;

export function antinukeRoleWrite(guildId: string, userId: string): Operation | undefined {
  return container.antinukeRoleWrites?.get(key(guildId, userId));
}

/** Both paths acquire this before reading Discord and release it after saving the last outcome. */
export function lockAntinukeRoles(guildId: string, userId: string, operation: Operation) {
  container.antinukeRoleWrites ??= new Map();
  const writes = container.antinukeRoleWrites;
  const id = key(guildId, userId);
  if (writes.has(id)) return undefined;
  writes.set(id, operation);
  return () => writes.delete(id);
}
