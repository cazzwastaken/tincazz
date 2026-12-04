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
