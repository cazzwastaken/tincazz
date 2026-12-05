/**
 * The appeal buttons and forms. Every ID names the server and the ban case, so they work after a
 * restart and from a DM, where there is no server to read them from:
 *
 * - `open`: the Appeal button in the ban DM;
 * - `form`: the form it opens, sent by the banned user;
 * - `accept` and `deny`: the staff buttons on the appeal card;
 * - `deny-form`: the optional reason form Deny opens.
 */
export const appealIdKinds = ['open', 'form', 'accept', 'deny', 'deny-form'] as const;
export type AppealIdKind = (typeof appealIdKinds)[number];

export interface AppealId {
  kind: AppealIdKind;
  guildId: string;
  caseId: number;
}

const prefix = 'ap';
const codes: Record<AppealIdKind, string> = {
  open: 'o',
  form: 'f',
  accept: 'a',
  deny: 'd',
  'deny-form': 'r',
};
const kinds = new Map(Object.entries(codes).map(([kind, code]) => [code, kind as AppealIdKind]));
const snowflake = /^[1-9]\d{16,19}$/u;
const caseNumber = /^[1-9]\d{0,8}$/u;

/** `ap:<o|f|a|d|r>:<guildId>:<caseId>`. */
export function encodeAppealId({ kind, guildId, caseId }: AppealId): string {
  return `${prefix}:${codes[kind]}:${guildId}:${caseId}`;
}

/** Decodes an appeal ID; undefined for anything else, including another kind. Never throws. */
export function decodeAppealId(
  customId: string,
  ...accepted: readonly AppealIdKind[]
): AppealId | undefined {
  const parts = customId.split(':');
  if (parts.length !== 4 || parts[0] !== prefix) return undefined;
  const [, code, guildId, caseId] = parts as [string, string, string, string];
  const kind = kinds.get(code);
  if (!kind || (accepted.length > 0 && !accepted.includes(kind))) return undefined;
  if (!snowflake.test(guildId) || !caseNumber.test(caseId)) return undefined;
  return { kind, guildId, caseId: Number(caseId) };
}

/** The text input of the appeal form and of the deny reason form. */
export const appealTextInputId = 'text';
