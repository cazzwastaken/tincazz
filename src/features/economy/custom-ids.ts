/** A button of the daily card: `eco:<action>:<userId>`. */
export interface EconomyButton {
  action: 'collect' | 'remind';
  /** The card's owner, the only one who may press it. */
  userId: string;
}

export function encodeEconomyButton({ action, userId }: EconomyButton): string {
  return `eco:${action}:${userId}`;
}

const pattern = /^eco:(collect|remind):(\d{1,20})$/;

/** Null for anything this feature did not encode, so other handlers' IDs are ignored. */
export function decodeEconomyButton(customId: string): EconomyButton | null {
  const match = pattern.exec(customId);
  if (!match) return null;
  return { action: match[1] as EconomyButton['action'], userId: match[2] as string };
}
