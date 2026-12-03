import { ActivityType } from 'discord.js';
import { coins } from '../ui/index.js';

/** Global totals only: the status is shown in every server, so nothing here may name one. */
export interface PresenceSnapshot {
  servers: number;
  spinsToday: number;
}

export interface Status {
  type: ActivityType.Watching | ActivityType.Playing;
  text: string;
}

function counted(amount: number, noun: string): string {
  return `${coins(amount)} ${noun}${amount === 1 ? '' : 's'}`;
}

/** The statuses to rotate through, in order. The spin line is left out when there are none. */
export function buildStatuses({ servers, spinsToday }: PresenceSnapshot): Status[] {
  const statuses: Status[] = [{ type: ActivityType.Watching, text: counted(servers, 'server') }];
  if (spinsToday > 0) {
    statuses.push({ type: ActivityType.Watching, text: `${counted(spinsToday, 'spin')} today` });
  }
  statuses.push(
    { type: ActivityType.Playing, text: '/help for commands' },
    { type: ActivityType.Playing, text: '/gamba to spin' },
  );
  return statuses;
}
