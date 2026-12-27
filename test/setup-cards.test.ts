import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { closeDatabase } from '../src/db/index.js';
import { addHallAllowed, setHallChannel } from '../src/features/halloffame/index.js';
import { botPermissionBits, inviteUrl, permissionAreas } from '../src/features/install/index.js';
import { settingsSections } from '../src/features/settings/cards.js';
import { buildSettingsView } from '../src/features/settings/view.js';
import {
  botStanding,
  groupDetails,
  permissionLines,
  setupGroups,
} from '../src/features/setup/index.js';
import { testDatabase } from './support/db.js';

const guildId = '1';

interface TestRole {
  id: string;
  position: number;
  managed?: boolean;
}

function server(...roles: TestRole[]) {
  return {
    id: guildId,
    roles: {
      cache: new Map(
        [{ id: guildId, position: 0 }, ...roles].map((role) => [
          role.id,
          { managed: false, ...role },
        ]),
      ),
    },
  };
}

function bot(position: number, bits = botPermissionBits) {
  return { roles: { highest: { position } }, permissions: new PermissionsBitField(bits) };
}

describe('setup optional pages', () => {
  it('describe every feature line of every optional settings section', () => {
    const db = testDatabase();
    try {
      const view = buildSettingsView(db, null, guildId);
      for (const section of settingsSections) {
        if (section.id === 'logs') continue;
        const group = setupGroups.find((id) => id === section.id);
        expect(group, `settings section ${section.id} has no setup page`).toBeDefined();
        if (!group) continue;
        const details = groupDetails(view, group);
        for (const { command } of section.features(view)) {
          expect(details[command], `${section.id}: ${command}`).toBeDefined();
        }
      }
    } finally {
      closeDatabase(db);
    }
  });
});

describe('setup Hall of Fame page', () => {
  it('warns only while a hall channel is set and no channel is allowed', () => {
    const db = testDatabase();
    try {
      const warnings = () =>
        groupDetails(buildSettingsView(db, null, guildId), 'community')[
          '/settings halloffame set'
        ]?.warnings?.filter(Boolean) ?? [];
      const noneAllowed = 'No channel is allowed, so nothing is posted';
      expect(warnings().join('\n')).not.toContain(noneAllowed);
      setHallChannel(db, guildId, '70', 1);
      expect(warnings().join('\n')).toContain(noneAllowed);
      expect(warnings().join('\n')).toContain('`/settings halloffame allow`');
      addHallAllowed(db, guildId, '80', 2);
      expect(warnings().join('\n')).not.toContain(noneAllowed);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('setup preflight', () => {
  it('says so when every role the bot could give sits above its own', () => {
    const standing = (...roles: TestRole[]) =>
      botStanding(server(...roles) as never, bot(2) as never).roleAtBottom;
    expect(standing({ id: '5', position: 3 }, { id: '6', position: 1, managed: true })).toBe(true);
    expect(standing({ id: '5', position: 3 }, { id: '7', position: 1 })).toBe(false);
    expect(standing({ id: '6', position: 1, managed: true })).toBe(false);
    expect(permissionLines({ roleAtBottom: true }, '99').join('\n')).toContain(
      "I couldn't read my own permissions",
    );
    expect(
      permissionLines(
        botStanding(server({ id: '5', position: 3 }) as never, bot(2) as never),
        '99',
      ).join('\n'),
    ).toContain('My role is at the bottom of your role list');
  });

  it('lists missing permissions by what they block, with the invite link, or says all is set', () => {
    const missing = permissionLines(
      botStanding(
        server() as never,
        bot(2, botPermissionBits & ~PermissionFlagsBits.ManageRoles) as never,
      ),
      '99',
    ).join('\n');
    for (const area of ['moderation', 'protection', 'members', 'community'] as const) {
      expect(missing).toContain(`⚠️ **${permissionAreas[area]}:** Manage Roles`);
    }
    expect(missing).not.toContain(`**${permissionAreas.tickets}:**`);
    expect(missing).toContain(inviteUrl('99'));

    const complete = permissionLines(botStanding(server() as never, bot(2) as never), '99').join(
      '\n',
    );
    expect(complete).toContain('I have every permission Tincazz uses');
    expect(complete).not.toContain('⚠️');
    expect(complete).not.toContain(inviteUrl('99'));
  });
});
