/** A Confirm or Cancel press on a purge prompt. The token is the `/mod-channel purge` interaction ID. */
export interface PurgeButtonId {
  choice: 'confirm' | 'cancel';
  token: string;
}

const purgePrefix = 'mp';
const snowflake = /^[1-9]\d{0,19}$/u;

/** `mp:<confirm|cancel>:<token>`. */
export function encodePurgeId(choice: PurgeButtonId['choice'], token: string): string {
  return `${purgePrefix}:${choice}:${token}`;
}

/** Decodes a purge button ID; undefined for anything else. Never throws. */
export function decodePurgeId(customId: string): PurgeButtonId | undefined {
  const parts = customId.split(':');
  if (parts.length !== 3 || parts[0] !== purgePrefix) return undefined;
  const [, choice, token] = parts as [string, string, string];
  if ((choice !== 'confirm' && choice !== 'cancel') || !snowflake.test(token)) return undefined;
  return { choice, token };
}

/** An Older or Newer press on a `/mod history` page. Everything needed is in the ID. */
export interface HistoryButtonId {
  direction: 'older' | 'newer';
  targetId: string;
  /** The case number the next page starts after (older) or before (newer). */
  cursor: number;
  activeWarnings: boolean;
}

const historyPrefix = 'mh';
const caseNumber = /^[1-9]\d{0,8}$/u;

/** `mh:<o|n>:<targetId>:<cursor>:<a|c>` (a: active warnings only, c: all cases). */
export function encodeHistoryId(id: HistoryButtonId): string {
  const direction = id.direction === 'older' ? 'o' : 'n';
  return `${historyPrefix}:${direction}:${id.targetId}:${id.cursor}:${id.activeWarnings ? 'a' : 'c'}`;
}

/** Decodes a history button ID; undefined for anything else. Never throws. */
export function decodeHistoryId(customId: string): HistoryButtonId | undefined {
  const parts = customId.split(':');
  if (parts.length !== 5 || parts[0] !== historyPrefix) return undefined;
  const [, direction, targetId, cursor, filter] = parts as [string, string, string, string, string];
  if (direction !== 'o' && direction !== 'n') return undefined;
  if (!snowflake.test(targetId) || !caseNumber.test(cursor)) return undefined;
  if (filter !== 'a' && filter !== 'c') return undefined;
  return {
    direction: direction === 'o' ? 'older' : 'newer',
    targetId,
    cursor: Number(cursor),
    activeWarnings: filter === 'a',
  };
}
