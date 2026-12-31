import { durationText, moderationDurations } from '../../duration/index.js';
import { escalationLimits } from '../../moderation/escalation-rules.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '🛡️',
  label: 'Moderation',
  description: 'Staff actions, case history, appeals, channel controls and logs',
  summary: () => 'Staff actions, case history, channel controls, and logs',
  aliases: ['mod', 'warn', 'ban', 'purge', 'cases', 'logs', 'appeal', 'appeals'],
  page,
};

function page(prefix: string): HelpPageContent {
  return {
    title: '# 🛡️ Moderation',
    body: [
      '### Members\n`/warn`, `/timeout` (e.g. `30m`, `12h` or `2w`, up to 28 days), `/untimeout`, `/kick`, `/ban`, and `/unban` check permissions and role hierarchy, and each has a `' +
        prefix +
        '` form too. Bans keep messages unless you pick a `delete-hours` choice (1, 24 or 168 hours). `/ban duration:7d` (up to ' +
        durationText(moderationDurations.ban.maxMs) +
        ') sets an automatic end; `/ban` again changes or removes it. An existing ban given an end stays in place if Tincazz can’t check Discord’s audit log (**View Audit Log**). Use `notify:false` to skip a member’s DM or `include-reason:false` to omit its reason; `/settings moderation dm` changes the defaults.',
      '### Cases\n`/case` and `/history` reply privately to staff; history shows who acted and why, with Older and Newer buttons. Use `/note` for an internal record (`/warn` and `/note` also take a `user-id` for someone who left) or `/revoke-warning` to correct a warning without erasing history. `/edit-case` corrects the reason `/case` and `/history` show, on your own cases or on any with Manage Server: the original stays on the case, and Discord’s audit log and ban reason don’t change. Right-click a user > **Apps** > **Mod history** opens the same private history.',
      '### Dyno import\n`/settings import dyno channel:#dyno-mod-log` previews supported legacy cases. Use `dry-run:false` to save. Imported cases only show to staff who can still read that channel.',
      `### Warning escalation\nOff until set up. \`/settings escalation add warnings:3 action:timeout duration:1d\` makes a warning that brings someone to exactly 3 active warnings also time them out (\`timeout\` up to 28 days, \`kick\`, or \`ban\` with an optional duration), up to ${escalationLimits.maxRules} rules. It applies only if the moderator who warned and the bot both may take that action; otherwise the warning stands and the reply says why. One DM covers both.`,
      '### Ban appeals\nOff until set up. `/settings appeals set channel:#appeals` takes a private channel (not the Verify panel) and an optional `ping-role`. Every ban DM then carries the **Appeal** button and is sent by default. One appeal per ban; pressing it again shows where it stands. Staff with Ban Members choose **Accept and unban** or **Deny**: the first decision wins. Lifting the ban closes it.',
      '### Channels\n`/purge count:50`, or `/purge until:<message link or ID>` for what is newer than that message (100 at most), requires confirmation (`author` limits it to one person). A bulk purge reports how many messages were submitted for deletion, not how many Discord deleted. Use `/slowmode` (e.g. `10s`, `5m` or `off`), `/lock`, and `/unlock` in a text channel. A lock only denies `@everyone`; the reply says how many roles or members can still post.',
      `### Logs\n\`/settings logs set\` sets the **mod**, **config** and **economy** channels (\`type:all\` shares one), or use \`${prefix}help setup\`. \`/settings logs messages\` shows coverage and opts in to message logs. Content mode includes text, original links and available attachments. \`/settings logs joins\` posts joins (account age, earlier cases) and leaves to the mod log. Off by default.`,
      '-# Raid tools, the join gate, the honeypot and anti-nuke are on the **Protection** page. See the moderation guide before replacing another moderation bot.',
    ],
  };
}
