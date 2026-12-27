import type { Guild } from 'discord.js';
import type { Db } from '../../db/index.js';
import { staffText } from '../moderation/staff-text.js';
import { rolePanelModeText } from './cards.js';
import { brokenPanelRoles, rolePanelPostProblem } from './checks.js';
import { type RolePanel, rolePanelList, rolePanelRoleList } from './store.js';

const textMax = 4_000;
/** Problems written out per panel before the rest are counted. */
const problemsShown = 3;

function heading(guild: Guild, panel: RolePanel, count: number): string[] {
  const posted = rolePanelPostProblem(guild, panel);
  return [
    `### ${staffText(panel.title)}`,
    `<#${panel.channelId}> · ${panel.style} · ${rolePanelModeText[panel.mode]} · ${count} role${count === 1 ? '' : 's'}`,
    ...(posted ? [`⚠️ ${posted}`] : []),
  ];
}

function problemLines(db: Db, guild: Guild, panel: RolePanel): string[] {
  const broken = brokenPanelRoles(db, guild, panel);
  const lines = broken
    .slice(0, problemsShown)
    .map(({ role, problem }) => `⚠️ <@&${role.roleId}> can't be given: ${problem}`);
  if (broken.length > problemsShown) {
    lines.push(`⚠️ And ${broken.length - problemsShown} more that can't be given.`);
  }
  return lines;
}

/** One panel in full: each role with its label, or only the roles when the labels don't fit. */
export function rolePanelDetailText(db: Db, guild: Guild, panel: RolePanel): string {
  const roles = rolePanelRoleList(db, guild.id, panel.id);
  const top = heading(guild, panel, roles.length);
  const problems = problemLines(db, guild, panel);
  if (roles.length === 0) top.push('No roles yet: `/rolepanels role add`.');
  const full = [
    ...top,
    ...roles.map(
      ({ roleId, label, emoji }) =>
        `- <@&${roleId}>: ${emoji ? `${emoji} ` : ''}${staffText(label)}`,
    ),
    ...problems,
  ].join('\n');
  if (full.length <= textMax) return full;
  return [...top, roles.map(({ roleId }) => `<@&${roleId}>`).join(', '), ...problems].join('\n');
}

/** Every panel: its roles while they fit, how many can't be given, and how to see one in full. */
export function rolePanelListText(db: Db, guild: Guild): string {
  const panels = rolePanelList(db, guild.id).map((panel) => ({
    panel,
    roles: rolePanelRoleList(db, guild.id, panel.id),
    broken: brokenPanelRoles(db, guild, panel).length,
  }));
  if (panels.length === 0) return 'No role panels yet. Start with `/rolepanels panel create`.';
  const render = (rolesShown: number) =>
    [
      ...panels.flatMap(({ panel, roles, broken }) => {
        const more = roles.length - rolesShown;
        const names = roles.slice(0, rolesShown).map(({ roleId }) => `<@&${roleId}>`);
        return [
          ...heading(guild, panel, roles.length),
          ...(roles.length === 0 ? ['No roles yet: `/rolepanels role add`.'] : []),
          ...(names.length > 0
            ? [`${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`]
            : []),
          ...(broken > 0 ? [`⚠️ ${broken} of its roles can't be given.`] : []),
        ];
      }),
      '-# `/rolepanels panel list panel:` shows one panel in full.',
    ].join('\n');
  for (const rolesShown of [Number.POSITIVE_INFINITY, 10, 3]) {
    const text = render(rolesShown);
    if (text.length <= textMax) return text;
  }
  return render(0);
}
