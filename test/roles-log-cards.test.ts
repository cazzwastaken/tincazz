import { expect, it } from 'vitest';
import { type ModEvent, modLogCard } from '../src/features/logs/index.js';

const render = (event: ModEvent) => JSON.stringify(modLogCard(event, 1000));

it('renders mentions and counts for every role event', () => {
  const cases: [ModEvent, string[]][] = [
    [
      { type: 'alwaysrole_added', actorId: '9', roleId: '77' },
      ['Always-role added', '<@9>', '<@&77>'],
    ],
    [
      { type: 'alwaysrole_removed', actorId: '9', roleId: '77' },
      ['Always-role removed', '<@9>', '<@&77>'],
    ],
    [
      {
        type: 'role_run_started',
        actorId: '9',
        action: 'add',
        roleId: '77',
        target: 'both',
        retro: false,
      },
      ['Role run started', '<@9>', 'Adding <@&77>', 'members and bots'],
    ],
    [
      { type: 'role_run_started', action: 'add', roleId: '77', target: 'humans', retro: true },
      ['Always-role pass started', 'Adding <@&77>', 'members'],
    ],
    [
      {
        type: 'role_run_finished',
        actorId: '9',
        action: 'remove',
        roleId: '77',
        target: 'bots',
        retro: false,
        changed: 11,
        skipped: 22,
        failed: 33,
        stopped: 'role was deleted',
      },
      [
        'Role run finished',
        '<@9>',
        'Removing <@&77>',
        'bots',
        'Changed: 11, skipped: 22, failed: 33',
        'Stopped: role was deleted',
      ],
    ],
    [
      { type: 'role_member_changed', actorId: '9', userId: '1', action: 'add', roleId: '77' },
      ['<@9> added <@&77> to <@1>'],
    ],
    [
      { type: 'role_member_changed', actorId: '9', userId: '1', action: 'remove', roleId: '77' },
      ['<@9> removed <@&77> from <@1>'],
    ],
    [
      { type: 'alwaysrole_restored', userId: '1', roleIds: ['77', '78'] },
      ['<@1>', '<@&77>', '<@&78>'],
    ],
    [
      { type: 'alwaysrole_restore_stopped', userId: '1', roleId: '77' },
      ['restore stopped', '<@1>', '<@&77>'],
    ],
    [
      { type: 'alwaysrole_failed', userId: '1', failures: [{ roleId: '77', reason: 'nope' }] },
      ['<@1>', '<@&77>: nope'],
    ],
    [{ type: 'alwaysrole_swept', changed: 11, failed: 33 }, ['Changed: 11, failed: 33']],
    [
      { type: 'setting_auto_cleared', setting: 'always_role', id: '77', detail: 'gone' },
      ['Always-role <@&77>', 'gone'],
    ],
  ];
  for (const [event, needles] of cases) {
    for (const needle of needles) expect(render(event), event.type).toContain(needle);
  }
});

it('keeps long error text short', () => {
  const reason = 'x'.repeat(5000);
  const failures = Array.from({ length: 10 }, (_, i) => ({ roleId: String(i), reason }));
  expect(render({ type: 'alwaysrole_failed', userId: '1', failures }).length).toBeLessThan(2500);
});
