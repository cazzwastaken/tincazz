export const memberLimits = {
  textLength: 500,
  durationLength: 20,
  /** The `/mod ban delete-hours` choices: how many hours of the user's messages Discord removes. */
  deleteHourChoices: [
    { name: 'Don’t delete any', value: 0 },
    { name: 'Last hour', value: 1 },
    { name: 'Last 24 hours', value: 24 },
    { name: 'Last 7 days', value: 7 * 24 },
  ],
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
