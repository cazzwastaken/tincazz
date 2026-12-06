export const logKinds = ['economy', 'mod', 'config'] as const;
export type LogKind = (typeof logKinds)[number];
