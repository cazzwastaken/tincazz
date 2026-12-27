import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import type { RolePanelMode } from '../../db/schema.js';
import { clip, staffText } from '../moderation/staff-text.js';
import { accents, longCard } from '../ui/index.js';
import { rolePanelLimits } from './config.js';
import { encodeRolePanelId } from './custom-ids.js';
import type { RolePanel, RolePanelRole } from './store.js';

/** How a panel's mode reads to staff. */
export const rolePanelModeText = {
  any: 'any number of roles',
  one: 'one role at a time',
} as const satisfies Record<RolePanelMode, string>;

const hints = {
  any: 'Pick a role to get it. Pick it again to give it up.',
  one: 'You can have one of these. Picking another swaps it; picking yours again gives it up.',
} as const satisfies Record<RolePanelMode, string>;

/** The posted panel: its text and a button per role, or one menu. */
export function rolePanelCard(
  panel: Pick<RolePanel, 'guildId' | 'id' | 'title' | 'description' | 'style' | 'mode'>,
  roles: readonly RolePanelRole[],
): ContainerBuilder {
  const { guildId, id: panelId } = panel;
  const text = [`## ${staffText(panel.title)}`];
  if (panel.description) text.push(staffText(panel.description));
  text.push(`-# ${roles.length === 0 ? 'There are no roles here yet.' : hints[panel.mode]}`);
  const container = longCard(accents.brand, text.join('\n'));
  if (roles.length === 0) return container;
  if (panel.style === 'menu') {
    const options = roles.map((role) => {
      const option = new StringSelectMenuOptionBuilder()
        .setLabel(clip(role.label, rolePanelLimits.labelMax))
        .setValue(role.roleId);
      if (role.emoji) option.setEmoji(role.emoji);
      return option;
    });
    return container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(encodeRolePanelId({ kind: 'menu', guildId, panelId }))
          .setPlaceholder('Pick a role')
          .addOptions(options),
      ),
    );
  }
  for (let start = 0; start < roles.length; start += rolePanelLimits.buttonsPerRow) {
    const buttons = roles.slice(start, start + rolePanelLimits.buttonsPerRow).map((role) => {
      const button = new ButtonBuilder()
        .setCustomId(encodeRolePanelId({ kind: 'button', guildId, panelId, roleId: role.roleId }))
        .setLabel(clip(role.label, rolePanelLimits.labelMax))
        .setStyle(ButtonStyle.Secondary);
      if (role.emoji) button.setEmoji(role.emoji);
      return button;
    });
    container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons));
  }
  return container;
}
