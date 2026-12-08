/**
 * The moderation options a command reads. The slash command's option resolver and the prefix
 * parser's own object both fit this, so the checks and the mutation path stay in one place.
 */
export interface ModerationOptions {
  getUser(name: string, required?: boolean): { id: string } | null;
  getString(name: string, required?: boolean): string | null;
  getInteger(name: string, required?: boolean): number | null;
  getBoolean(name: string, required?: boolean): boolean | null;
}
