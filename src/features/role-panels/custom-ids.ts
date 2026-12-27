/**
 * Role panel custom IDs. Each names its server, so a handler checks it against the interaction's,
 * and the panel and role it asks for, which the press looks up again: an ID only says which, never
 * that the role may be given.
 *
 * - `rp:b:<guild>:<panel>:<role>`: a panel's button for one role
 * - `rp:s:<guild>:<panel>`: a panel's menu (the chosen value is the role ID)
 */

const snowflake = /^[1-9]\d{16,19}$/;
const number = /^[1-9]\d{0,8}$/;

export type RolePanelCustomId =
  | { kind: 'button'; guildId: string; panelId: number; roleId: string }
  | { kind: 'menu'; guildId: string; panelId: number };

export function encodeRolePanelId(id: RolePanelCustomId): string {
  return id.kind === 'button'
    ? `rp:b:${id.guildId}:${id.panelId}:${id.roleId}`
    : `rp:s:${id.guildId}:${id.panelId}`;
}

/** The role panel ID `customId` encodes, or undefined for anything else. Never throws. */
export function decodeRolePanelId(customId: string): RolePanelCustomId | undefined {
  const [prefix, code, guildId, panel, roleId, ...extra] = customId.split(':');
  if (prefix !== 'rp' || extra.length > 0) return undefined;
  if (!guildId || !snowflake.test(guildId) || !panel || !number.test(panel)) return undefined;
  const panelId = Number(panel);
  if (code === 'b') {
    return roleId && snowflake.test(roleId)
      ? { kind: 'button', guildId, panelId, roleId }
      : undefined;
  }
  return code === 's' && roleId === undefined ? { kind: 'menu', guildId, panelId } : undefined;
}

/** The role a panel menu's value names, or undefined. */
export function decodeRolePanelValue(value: string | undefined): string | undefined {
  return value !== undefined && snowflake.test(value) ? value : undefined;
}
