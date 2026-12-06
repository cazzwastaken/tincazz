/** The panel's Verify button. Stateless: the server's current gate decides what it does. */
const verifyId = 'gate:verify';

export function encodeGateVerifyId(): string {
  return verifyId;
}

export function isGateVerifyId(id: string): boolean {
  return id === verifyId;
}
