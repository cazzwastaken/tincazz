import { botPermissions } from '../../install/permissions.js';
import { rolePanelLimits } from '../../role-panels/config.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🧭',
  label: 'Setup',
  description: '/setup, /settings show, role panels, selling roles and the bot permissions',
  summary: () =>
    'What admins run first: `/setup`, `/settings show`, role panels and the bot permissions',
  aliases: [
    'settings',
    'config',
    'welcome',
    'invite',
    'permissions',
    'perms',
    'prefix',
    'rolepanels',
    'rolepanel',
    'selfroles',
    'selfrole',
    'reactionroles',
    'roleshop',
  ],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 🧭 Setup',
    body: [
      [
        '### When Tincazz joins',
        "It posts one welcome card in the server's system channel, with a menu and buttons that open a private setup for staff with Manage Server. It pings only who added it. When it can't post there, it DMs the owner.",
      ].join('\n'),
      [
        '### `/setup`',
        'With Manage Server, run `/setup` for a private guided setup only you can use. Opening it and moving between pages change nothing; only its apply buttons do.',
        '**Quick setup** comes first: tick AI chat, staff logs, the join log and the deleted message log, then press **Turn on**. It can create a private log channel for you. **More options** opens the rest:',
        "1. **Logs:** first the bot's missing permissions, by what they block, and where its role sits. Then pick the **mod**, **config** and **economy** log channels (one for all, or each its own).",
        '2. **Message logging:** off, deleted messages, or edits and deletions with their text (mod log only).',
        '3. **Optional pages:** each feature with its state and the command that sets it up. Turn on **ban appeals** (a private channel and an optional ping role) and create a **ticket panel** (a channel, a staff role, threads or channels) right in the card.',
        '4. **Finish:** what is on, what needs attention, and what is not set up yet.',
      ].join('\n'),
      [
        '### Settings',
        `\`/settings show\` lists every setting by section, with problems first. \`/settings prefix set\` changes the prefix (here \`${prefix}\`); slash commands stay the same.`,
      ].join('\n'),
      [
        '### Role panels',
        `Members press a button or pick from a menu to get a role, and again to give it back. With Manage Server and Manage Roles, \`/rolepanels panel create channel:#roles title:Colours\` posts a panel (any number of roles per member, or only one), and \`/rolepanels role add\` puts up to ${rolePanelLimits.maxRoles} roles on it.`,
        "`/rolepanels panel edit` changes or moves one, `panel list` shows what is wrong, `panel delete` asks first; `role edit` and `role remove` change its roles. A role with moderator permissions can't be on one.",
      ].join('\n'),
      [
        '### Role shop',
        '`/settings shop add role:@VIP price:5000 duration:30d` sells a role in `/shop` for coins; without `duration` it is for good. `/settings shop remove` stops selling it, and buyers keep it until their time is up. Both need Manage Server; `add` also needs Manage Roles.',
      ].join('\n'),
      [
        '### Permissions',
        `The invite link asks for exactly the ${botPermissions.length} permissions Tincazz uses; untick the ones for features you won't use. Keep the bot's role above every role it gives or removes. \`/setup\` shows what is missing and what it blocks.`,
      ].join('\n'),
    ],
  };
}
