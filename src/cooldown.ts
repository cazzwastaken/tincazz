import { type Command, container } from '@sapphire/framework';

/** One user's entry in Sapphire's cooldown precondition (`@sapphire/ratelimits`). */
interface Bucket {
  expires: number;
}

/** The cooldown precondition's buckets of `command`, keyed by user (the default scope). */
function buckets(command: Command): Map<string, Bucket> | undefined {
  const cooldown = container.stores.get('preconditions').get('Cooldown') as
    | { buckets?: WeakMap<Command, Map<string, Bucket>> }
    | undefined;
  return cooldown?.buckets?.get(command);
}

/**
 * Call it first in a command's run: Sapphire has just taken `userId`'s cooldown for `command`.
 * The function it returns gives that cooldown back, for a run that turned out not to count. A slow
 * run can outlast its cooldown, and one taken by a later run is left alone. `allowed` is asked
 * only when there is a cooldown to give back.
 */
export function cooldownTaken(command: Command, userId: string): (allowed?: () => boolean) => void {
  const taken = buckets(command)?.get(userId);
  const expires = taken?.expires;
  return (allowed = () => true) => {
    const held = buckets(command);
    const current = held?.get(userId);
    if (current && current === taken && current.expires === expires && allowed()) {
      held?.delete(userId);
    }
  };
}
