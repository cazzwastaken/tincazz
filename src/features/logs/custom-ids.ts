const prefix = 'ml:user:';
const snowflake = /^\d{1,20}$/;

/** The custom ID of a message log's Get User ID button. */
export function encodeMessageUserId(userId: string): string {
  return `${prefix}${userId}`;
}

/** Decodes a Get User ID button; undefined for anything else. Never throws. */
export function decodeMessageUserId(customId: string): string | undefined {
  if (!customId.startsWith(prefix)) return undefined;
  const userId = customId.slice(prefix.length);
  return snowflake.test(userId) ? userId : undefined;
}
