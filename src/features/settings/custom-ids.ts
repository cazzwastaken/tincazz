/** What `/settings show` can open: the overview or one section. */
export const settingsSectionIds = [
  'overview',
  'logs',
  'moderation',
  'protection',
  'members',
  'community',
  'tickets',
] as const;

export type SettingsSection = (typeof settingsSectionIds)[number];

const customId = 'st:section';

/** The section menu's ID. Stateless: the chosen value says which section to open. */
export function encodeSettingsSectionId(): string {
  return customId;
}

export function isSettingsSectionId(id: string): boolean {
  return id === customId;
}

/** The section a menu value names, or undefined for anything else. */
export function decodeSettingsSection(value: string | undefined): SettingsSection | undefined {
  return settingsSectionIds.find((section) => section === value);
}
