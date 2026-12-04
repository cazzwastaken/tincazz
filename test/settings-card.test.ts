import { ChannelType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { hallChannelProblem } from '../src/features/halloffame/index.js';
import { honeypotChannelProblem } from '../src/features/honeypot/index.js';
import {
  logChannelProblem,
  type SettingsView,
  settingsCard,
} from '../src/features/settings/index.js';

const id = (n: number) => String(n).padStart(20, '9');
const ids = (count: number, from: number) => Array.from({ length: count }, (_, i) => id(from + i));

const channel = {
  id: id(1),
  type: ChannelType.GuildText,
  isSendable: () => true,
  permissionsFor: () => null,
} as never;
const me = { permissions: { has: () => false } } as never;

const roleProblems = [
  "That role has moderator permissions, so it can't be an auto-role.",
  'That role has moderator permissions',
  'That role is at or above my highest role.',
  'That role is managed by an integration.',
  'I need the Manage Roles permission.',
  "`@everyone` can't be assigned.",
  'role no longer exists',
];

function worstCase(problemFor: (index: number) => string): SettingsView {
  const roles = (from: number) =>
    ids(10, from).map((roleId, i) => ({ roleId, problem: problemFor(i) }));
  const log = { channelId: id(1), problem: logChannelProblem(channel, me) };
  return {
    autoRoles: { member: roles(100), bot: roles(200) },
    alwaysRoles: roles(300),
    logs: { economy: log, mod: log, config: log },
    messageLogsMode: 'content',
    gameChannels: ids(25, 400),
    honeypot: {
      channelId: id(1),
      kicks: Number.MAX_SAFE_INTEGER,
      problem: honeypotChannelProblem(channel, me),
    },
    jackpotRole: { roleId: id(2), problem: roleProblems[0] },
    hallOfFame: {
      channelId: id(1),
      threshold: 50,
      exempt: ids(50, 500),
      problem: hallChannelProblem(channel, me),
    },
  };
}

const content = (view: SettingsView) =>
  (settingsCard(view).toJSON().components as { content: string }[])
    .map((component) => component.content)
    .join('');

describe('settingsCard length', () => {
  it.each([
    ['the same longest warning', () => roleProblems[0] as string],
    ['every kind of warning', (i: number) => roleProblems[i % roleProblems.length] as string],
  ])('fits in a message with every list full and %s', (_name, problemFor) => {
    const view = worstCase(problemFor);
    const text = content(view);
    expect(text.length).toBeLessThanOrEqual(4000);
    // Every role and every distinct warning is still there.
    for (const roleId of [...ids(10, 100), ...ids(10, 200), ...ids(10, 300), id(2)]) {
      expect(text).toContain(`<@&${roleId}>`);
    }
    const entries = [...view.alwaysRoles, ...view.autoRoles.member, view.jackpotRole];
    for (const { problem } of entries) expect(text).toContain(problem);
    for (const problem of [view.logs.mod.problem, view.honeypot.problem, view.hallOfFame.problem]) {
      expect(text).toContain(problem);
    }
    // Shortened channel lists say how many are left out.
    for (const [from, total] of [
      [400, 25],
      [500, 50],
    ] as const) {
      const shown = ids(total, from).filter((c) => text.includes(`<#${c}>`)).length;
      if (shown < total) expect(text).toContain(`and ${total - shown} more`);
    }
  });

  it('states a repeated warning once when it has to compact', () => {
    const problem = roleProblems[0] as string;
    const view = worstCase(() => problem);
    expect(content(view).split(problem)).toHaveLength(2);
  });
});
