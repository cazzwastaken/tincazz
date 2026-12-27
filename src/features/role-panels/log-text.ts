import type { RolePanelMode } from '../../db/schema.js';
import { staffText } from '../moderation/staff-text.js';

/** A `/rolepanels` change, logged as one `role_panels_changed` config event. */
export type RolePanelChange =
  | { kind: 'panel_created'; title: string; channelId: string; mode: RolePanelMode }
  | {
      kind: 'panel_edited';
      title: string;
      channelId: string;
      previousChannelId?: string;
      /** Set when it changed. */
      mode?: RolePanelMode;
    }
  | { kind: 'panel_deleted'; title: string; channelId: string }
  | { kind: 'role_added' | 'role_edited' | 'role_removed'; title: string; roleId: string };

const modeLines = {
  any: 'Members may have any number of its roles.',
  one: 'Members may have one of its roles at a time.',
} as const satisfies Record<RolePanelMode, string>;

/** A role panel change's log card title and lines; `actor` is the mention that starts them. */
export function rolePanelChangeText(
  change: RolePanelChange,
  actor: string,
): { title: string; lines: string[] } {
  const panel = `**${staffText(change.title)}**`;
  switch (change.kind) {
    case 'panel_created':
      return {
        title: 'Role panel created',
        lines: [
          `${actor} created the role panel ${panel} in <#${change.channelId}>`,
          modeLines[change.mode],
        ],
      };
    case 'panel_edited':
      return {
        title: 'Role panel edited',
        lines: [
          `${actor} edited the role panel ${panel}`,
          ...(change.previousChannelId
            ? [`Moved from <#${change.previousChannelId}> to <#${change.channelId}>`]
            : []),
          ...(change.mode ? [modeLines[change.mode]] : []),
        ],
      };
    case 'panel_deleted':
      return {
        title: 'Role panel deleted',
        lines: [
          `${actor} deleted the role panel ${panel} in <#${change.channelId}>`,
          'Members keep the roles they picked.',
        ],
      };
    case 'role_added':
      return {
        title: 'Role panel role added',
        lines: [
          `${actor} put <@&${change.roleId}> on the role panel ${panel}: members can give it to themselves`,
        ],
      };
    case 'role_edited':
      return {
        title: 'Role panel role edited',
        lines: [`${actor} changed how <@&${change.roleId}> shows on the role panel ${panel}`],
      };
    case 'role_removed':
      return {
        title: 'Role panel role removed',
        lines: [
          `${actor} took <@&${change.roleId}> off the role panel ${panel}`,
          'Members who have it keep it.',
        ],
      };
  }
}
