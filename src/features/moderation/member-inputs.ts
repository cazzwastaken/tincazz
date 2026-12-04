export const memberLimits = {
  textLength: 500,
  timeoutMinutes: 28 * 24 * 60,
  deleteHours: 7 * 24,
  minIdLength: 17,
  maxIdLength: 20,
} as const;

const maxSnowflake = '18446744073709551615';

/** An exact user ID, never a mention, username, or number rounded by JavaScript. */
export function parseModerationUserId(input: string): string | undefined {
  if (!/^[1-9]\d{16,19}$/u.test(input)) return undefined;
  if (input.length === memberLimits.maxIdLength && input > maxSnowflake) return undefined;
  return input;
}
