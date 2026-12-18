/**
 * The appeal buttons and forms. Every ID names the server and the ban case, so they work after a
 * restart and from a DM, where there is no server to read them from:
 *
 * - `open`: the Appeal button in the ban DM;
 * - `form`: the form it opens, sent by the banned user;
 * - `accept` and `deny`: the staff buttons on the appeal card;
 * - `deny-form`: the optional reason form Deny opens;
 * - `history`: the History button on the appeal card, naming the banned user.
 */
export const appealIdKinds = ['open', 'form', 'accept', 'deny', 'deny-form', 'history'] as const;
export type AppealIdKind = (typeof appealIdKinds)[number];

export interface AppealBanId {
  guildId: string;
  caseId: number;
  interactionId: string;
}

export type AppealDmId = AppealBanId & { kind: 'open' | 'form' };

type AppealStaffId = Omit<AppealBanId, 'interactionId'> & {
  kind: 'accept' | 'deny' | 'deny-form';
  publishToken?: string;
};

export type AppealHistoryId = Omit<AppealBanId, 'interactionId'> & {
  kind: 'history';
  userId: string;
};

export type AppealId = AppealDmId | AppealStaffId | AppealHistoryId;

const prefix = 'ap';
const codes: Record<AppealIdKind, string> = {
  open: 'o',
  form: 'f',
  accept: 'a',
  deny: 'd',
  'deny-form': 'r',
  history: 'h',
};
const kinds = new Map(Object.entries(codes).map(([kind, code]) => [code, kind as AppealIdKind]));
const snowflake = /^[1-9]\d{16,19}$/u;
const caseNumber = /^[1-9]\d{0,8}$/u;

/** Identifies a single appeal message creation, including in the Discord REST request. */
export const appealNoncePrefix = 'tc-ap-';
const publishTokenPattern = /^tc-ap-[0-9a-f]{18}$/u;

/** DM IDs bind to a direct ban snowflake or to the snowflake of its triggering warning. */
export function encodeAppealId(id: AppealId): string {
  const base = `${prefix}:${codes[id.kind]}:${id.guildId}:${id.caseId}`;
  if ('userId' in id) return `${base}:${id.userId}`;
  if ('interactionId' in id) return `${base}:${id.interactionId.replace('escalate:', 'e')}`;
  return id.publishToken ? `${base}:${id.publishToken}` : base;
}

type AcceptedId<K extends AppealIdKind> =
  | (K & AppealDmId['kind'] extends never ? never : AppealDmId)
  | (K & AppealStaffId['kind'] extends never ? never : AppealStaffId)
  | (K & AppealHistoryId['kind'] extends never ? never : AppealHistoryId);

/** Decodes an appeal ID; undefined for anything else, including unbound legacy DM IDs. */
export function decodeAppealId<K extends AppealIdKind>(
  customId: string,
  ...accepted: readonly K[]
): AcceptedId<K> | undefined;
export function decodeAppealId(
  customId: string,
  ...accepted: readonly AppealIdKind[]
): AppealId | undefined {
  const [tag, code, guildId, caseId, token, ...extra] = customId.split(':');
  if (tag !== prefix || !code || !guildId || !caseId || extra.length) return undefined;
  const kind = kinds.get(code);
  if (!kind || (accepted.length > 0 && !accepted.includes(kind))) return undefined;
  if (!snowflake.test(guildId) || !caseNumber.test(caseId)) return undefined;
  const key = { guildId, caseId: Number(caseId) };
  if (kind === 'open' || kind === 'form') {
    if (!token) return undefined;
    if (snowflake.test(token)) return { ...key, kind, interactionId: token };
    if (token.startsWith('e') && snowflake.test(token.slice(1))) {
      return { ...key, kind, interactionId: `escalate:${token.slice(1)}` };
    }
    return undefined;
  }
  if (kind === 'history') {
    return token && snowflake.test(token) ? { ...key, kind, userId: token } : undefined;
  }
  if (token === undefined) return { ...key, kind };
  return kind !== 'deny-form' && publishTokenPattern.test(token)
    ? { ...key, kind, publishToken: token }
    : undefined;
}

/** The text input of the appeal form and of the deny reason form. */
export const appealTextInputId = 'text';
