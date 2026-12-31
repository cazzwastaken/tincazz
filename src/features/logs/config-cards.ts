import type { ContainerBuilder } from 'discord.js';
import { antinukeSettingsText } from '../antinuke/report.js';
import { gateAgeText } from '../gate/cards.js';
import { giveawaySettingsChangeText } from '../giveaways/settings.js';
import { escalationActionText, escalationRuleText } from '../moderation/escalation-rules.js';
import { rolePanelChangeText } from '../role-panels/log-text.js';
import { shopDurationText } from '../shop/role-text.js';
import { ticketChangeText } from '../tickets/log-text.js';
import { accents, coins } from '../ui/index.js';
import { build, channelText, mention, plural, short, who } from './card-kit.js';
import type { ConfigEvent } from './events.js';

const clearedSettingLabels = {
  autorole: (id: string) => `Auto-role <@&${id}>`,
  always_role: (id: string) => `Always-role <@&${id}>`,
  jackpot_role: (id: string) => `Jackpot role <@&${id}>`,
  shop_role: (id: string) => `Shop role <@&${id}>`,
  log_channel: (id: string) => `Log channel <#${id}>`,
  honeypot: (id: string) => `Honeypot channel <#${id}>`,
  game_channel: (id: string) => `Game channel <#${id}>`,
  ticket_panel: (id: string) => `Ticket panel channel <#${id}>`,
  ticket_transcripts: (id: string) => `Ticket transcript channel <#${id}>`,
  ticket_parent: (id: string) => `Ticket channel category <#${id}>`,
  ticket_staff_role: (id: string) => `Ticket staff role <@&${id}>`,
  role_panel: (id: string) => `Role panel channel <#${id}>`,
  role_panel_role: (id: string) => `Role panel role <@&${id}>`,
  ai_chat_channel: (id: string) => `AI chat channel <#${id}>`,
  ai_chat_bypass_role: (id: string) => `AI chat bypass role <@&${id}>`,
  hall_of_fame: (id: string) => `Hall of Fame channel <#${id}>`,
  hall_allowed: (id: string) => `Hall of Fame allowed channel <#${id}>`,
  appeals_ping_role: (id: string) => `Appeals ping role <@&${id}>`,
  join_gate: (_id: string) => "The join gate's Verify panel",
  appeals: (id: string) => `Appeals channel <#${id}>`,
  giveaway_manager_role: (id: string) => `Giveaway manager role <@&${id}>`,
  giveaway_ping_role: (id: string) => `Giveaway ping role <@&${id}>`,
  giveaway_blocked_role: (id: string) => `Giveaway blocked role <@&${id}>`,
} as const;

const dmDefaults = ({ notify, includeReason }: { notify: boolean; includeReason: boolean }) =>
  notify ? `on, ${includeReason ? 'with' : 'without'} the reason` : 'off';

export function configLogCard(event: ConfigEvent, now: number): ContainerBuilder {
  switch (event.type) {
    case 'tickets_changed': {
      const { title, lines } = ticketChangeText(event.change, mention(event.actorId));
      return build(accents.brand, title, lines, now);
    }
    case 'role_panels_changed': {
      const { title, lines } = rolePanelChangeText(event.change, mention(event.actorId));
      return build(accents.brand, title, lines, now);
    }
    case 'giveaway_settings_changed': {
      const { title, lines } = giveawaySettingsChangeText(event.change, mention(event.actorId));
      return build(accents.brand, title, lines, now);
    }
    case 'antinuke_enabled':
      return build(
        accents.brand,
        event.previous?.enabled ? 'Anti-nuke changed' : 'Anti-nuke on',
        [
          `${mention(event.actorId)} turned anti-nuke on: ${antinukeSettingsText(event.settings)}`,
          ...(event.previous?.enabled
            ? [`Previously ${antinukeSettingsText(event.previous)}`]
            : []),
        ],
        now,
      );
    case 'antinuke_disabled':
      return build(
        accents.brand,
        'Anti-nuke off',
        [
          `${mention(event.actorId)} turned anti-nuke off. Existing quarantines stay until \`/antinuke restore\`.`,
        ],
        now,
      );
    case 'antinuke_trusted':
    case 'antinuke_untrusted':
      return build(
        accents.brand,
        event.type === 'antinuke_trusted' ? 'Anti-nuke trust added' : 'Anti-nuke trust removed',
        [
          event.type === 'antinuke_trusted'
            ? `${mention(event.actorId)} trusted ${who(event.userId)}: anti-nuke still alerts on their actions but won't quarantine them`
            : `${mention(event.actorId)} stopped trusting ${who(event.userId)}: anti-nuke can quarantine them again`,
        ],
        now,
      );
    case 'moderation_dm_changed':
      return build(
        accents.brand,
        'Moderation DMs changed',
        [
          `${mention(event.actorId)} changed DMs to punished members from **${dmDefaults(event.from)}** to **${dmDefaults(event.to)}**`,
        ],
        now,
      );
    case 'escalation_rule_set':
      return build(
        accents.brand,
        'Warning escalation rule set',
        [
          `${mention(event.actorId)} set **${escalationRuleText(event.rule)}**${event.previous ? ` instead of **${escalationActionText(event.previous)}**` : ''}`,
        ],
        now,
      );
    case 'escalation_rule_removed':
      return build(
        accents.brand,
        'Warning escalation rule removed',
        [`${mention(event.actorId)} removed **${escalationRuleText(event.rule)}**`],
        now,
      );
    case 'autorole_added':
    case 'autorole_removed':
      return build(
        accents.brand,
        event.type === 'autorole_added' ? 'Auto-role added' : 'Auto-role removed',
        [
          `${mention(event.actorId)} ${event.type === 'autorole_added' ? 'added' : 'removed'} <@&${event.roleId}> for ${event.target}`,
        ],
        now,
      );
    case 'log_channel_set':
      return build(
        accents.brand,
        'Log channel set',
        [
          `${mention(event.actorId)} set the ${event.kind} log to <#${event.toChannelId}>`,
          ...(event.fromChannelId ? [`Previously <#${event.fromChannelId}>`] : []),
        ],
        now,
      );
    case 'log_channel_cleared':
      return build(
        accents.brand,
        'Log channel cleared',
        [`${mention(event.actorId)} cleared the ${event.kind} log (was <#${event.fromChannelId}>)`],
        now,
      );
    case 'message_logs_mode_changed':
      return build(
        accents.brand,
        'Message logging changed',
        [
          `${mention(event.actorId)} changed message logging from **${event.from}** to **${event.to}**`,
        ],
        now,
      );
    case 'join_logs_toggled':
      return build(
        accents.brand,
        event.enabled ? 'Join and leave log turned on' : 'Join and leave log turned off',
        [
          `${mention(event.actorId)} turned logging joins and leaves in the mod log ${event.enabled ? 'on' : 'off'}`,
        ],
        now,
      );
    case 'jackpot_role_set':
      return build(
        accents.brand,
        'Jackpot role set',
        [
          `${mention(event.actorId)} set the jackpot role to <@&${event.roleId}>`,
          ...(event.previousRoleId ? [`Previously <@&${event.previousRoleId}>`] : []),
        ],
        now,
      );
    case 'jackpot_role_cleared':
      return build(
        accents.brand,
        'Jackpot role cleared',
        [`${mention(event.actorId)} cleared the jackpot role (was <@&${event.roleId}>)`],
        now,
      );
    case 'prefix_set':
      return build(
        accents.brand,
        'Command prefix set',
        [
          `${mention(event.actorId)} set the prefix for prefix commands to \`${event.prefix}\``,
          `Previously \`${event.previous ?? event.defaultPrefix}\`${event.previous ? '' : ' (the default)'}`,
        ],
        now,
      );
    case 'prefix_cleared':
      return build(
        accents.brand,
        'Command prefix reset',
        [
          `${mention(event.actorId)} reset the prefix for prefix commands to the default \`${event.defaultPrefix}\` (was \`${event.previous}\`)`,
        ],
        now,
      );
    case 'game_channel_allowed':
    case 'game_channel_removed': {
      const allowed = event.type === 'game_channel_allowed';
      return build(
        accents.brand,
        allowed ? 'Game channel allowed' : 'Game channel removed',
        [
          `${mention(event.actorId)} ${allowed ? 'added' : 'removed'} <#${event.channelId}> ${allowed ? 'to' : 'from'} the game channel list`,
        ],
        now,
      );
    }
    case 'ai_chat_toggled':
      return build(
        accents.brand,
        event.enabled ? 'AI chat turned on' : 'AI chat turned off',
        [`${mention(event.actorId)} turned AI chat ${event.enabled ? 'on' : 'off'}`],
        now,
      );
    case 'ai_chat_context_toggled':
      return build(
        accents.brand,
        event.enabled ? 'AI chat channel context turned on' : 'AI chat channel context turned off',
        [
          `${mention(event.actorId)} turned reading recent channel messages for AI chat ${event.enabled ? 'on' : 'off'}`,
        ],
        now,
      );
    case 'ai_chat_server_info_toggled':
      return build(
        accents.brand,
        event.enabled ? 'AI chat server lookups turned on' : 'AI chat server lookups turned off',
        [
          `${mention(event.actorId)} turned looking up the server for AI chat ${event.enabled ? 'on' : 'off'}`,
        ],
        now,
      );
    case 'ai_chat_prompt_changed':
      return build(
        accents.brand,
        event.length === 0 ? 'AI chat instructions cleared' : 'AI chat instructions changed',
        [
          event.length === 0
            ? `${mention(event.actorId)} cleared the server's AI chat instructions`
            : `${mention(event.actorId)} set the server's AI chat instructions (${event.length} characters)`,
        ],
        now,
      );
    case 'ai_chat_bypass_role_set':
      return build(
        accents.brand,
        'AI chat bypass role set',
        [
          `${mention(event.actorId)} let <@&${event.roleId}> use AI chat in every channel`,
          ...(event.previousRoleId ? [`Previously <@&${event.previousRoleId}>`] : []),
        ],
        now,
      );
    case 'ai_chat_bypass_role_cleared':
      return build(
        accents.brand,
        'AI chat bypass role cleared',
        [`${mention(event.actorId)} cleared the AI chat bypass role (was <@&${event.roleId}>)`],
        now,
      );
    case 'ai_chat_channel_added':
    case 'ai_chat_channel_removed': {
      const added = event.type === 'ai_chat_channel_added';
      return build(
        accents.brand,
        added ? 'AI chat channel added' : 'AI chat channel removed',
        [
          `${mention(event.actorId)} ${added ? 'added' : 'removed'} <#${event.channelId}> ${added ? 'to' : 'from'} the AI chat channel list`,
        ],
        now,
      );
    }
    case 'game_channels_reset':
      return build(
        accents.brand,
        'Game channels reset',
        [`${mention(event.actorId)} allowed games in every channel`],
        now,
      );
    case 'setting_auto_cleared':
      return build(
        accents.loss,
        'Setting cleared automatically',
        [`${clearedSettingLabels[event.setting](event.id)} was removed`, event.detail],
        now,
      );
    case 'appeals_set':
      return build(
        accents.brand,
        'Appeals on',
        [
          `${mention(event.actorId)} turned ban appeals on: appeals in <#${event.channelId}>, decided by members with Ban Members`,
          ...(event.pingRoleId ? [`New appeals ping <@&${event.pingRoleId}>`] : []),
          ...(event.previousChannelId ? [`Previously <#${event.previousChannelId}>`] : []),
        ],
        now,
      );
    case 'appeals_blocked':
      return build(
        accents.error,
        "Ban appeals can't get through",
        [
          "A banned user's appeal couldn't get through. They were told to try again later.",
          event.problem,
          '-# Posted once until an appeal goes through or `/settings appeals set` runs again.',
        ],
        now,
      );
    case 'appeals_cleared':
      return build(
        accents.brand,
        'Appeals off',
        [
          `${mention(event.actorId)} turned ban appeals off (was <#${event.channelId}>)`,
          ...(event.open > 0
            ? [
                `${plural(event.open, 'open appeal')} stay${event.open === 1 ? 's' : ''} where ${event.open === 1 ? 'it is' : 'they are'} and can still be decided.`,
              ]
            : []),
        ],
        now,
      );
    case 'honeypot_set':
      return build(
        accents.brand,
        'Honeypot set',
        [
          `${mention(event.actorId)} set the honeypot to <#${event.toChannelId}>`,
          ...(event.fromChannelId ? [`Previously <#${event.fromChannelId}>`] : []),
        ],
        now,
      );
    case 'gate_set':
      return build(
        accents.brand,
        'Join gate set',
        [
          `${mention(event.actorId)} set the join gate: the panel in <#${event.channelId}> gives <@&${event.roleId}>`,
          ...(event.previous
            ? [
                `Previously <#${event.previous.channelId}>${event.previous.roleId ? ` with <@&${event.previous.roleId}>` : ''}`,
              ]
            : []),
        ],
        now,
      );
    case 'gate_age':
      return build(
        accents.brand,
        'Join gate age check',
        [
          `${mention(event.actorId)} changed the join gate's age check to: ${gateAgeText(event.to)}`,
          `Previously: ${gateAgeText(event.from)}`,
        ],
        now,
      );
    case 'gate_cleared':
      return build(
        accents.brand,
        'Join gate cleared',
        [
          `${mention(event.actorId)} turned the join gate off${event.channelId ? ` (panel in <#${event.channelId}>${event.roleId ? ` giving <@&${event.roleId}>` : ''})` : ''}`,
          ...(event.minAgeDays > 0 ? ['The age check is off too.'] : []),
          'Members keep the verification role. Check the channel permissions that relied on it.',
        ],
        now,
      );
    case 'honeypot_cleared':
      return build(
        accents.brand,
        'Honeypot cleared',
        [`${mention(event.actorId)} cleared the honeypot (was <#${event.fromChannelId}>)`],
        now,
      );
    case 'honeypot_renamed':
      return build(
        accents.brand,
        'Honeypot renamed',
        [
          `${mention(event.actorId)} renamed the honeypot <#${event.channelId}> to **#${channelText(event.to)}**`,
          `Previously **#${channelText(event.from)}**`,
        ],
        now,
      );
    case 'honeypot_rotation_set':
      return build(
        accents.brand,
        'Honeypot name rotation',
        [
          `${mention(event.actorId)} set the honeypot's name rotation to **${event.to}**`,
          `Previously **${event.from}**`,
        ],
        now,
      );
    case 'honeypot_rotation_blocked':
      return build(
        accents.error,
        'Honeypot rename failed',
        [
          `I couldn't give the honeypot <#${event.channelId}> its scheduled new name: ${event.reason}`,
          'Fix it, or stop the rotation with `/settings honeypot rotate every:off`. No new alert until a rename works.',
        ],
        now,
      );
    case 'hall_set':
      return build(
        accents.brand,
        'Hall of Fame set',
        [
          `${mention(event.actorId)} set the Hall of Fame to <#${event.toChannelId}> (${event.threshold} people)`,
          ...(event.fromChannelId ? [`Previously <#${event.fromChannelId}>`] : []),
        ],
        now,
      );
    case 'hall_cleared':
      return build(
        accents.brand,
        'Hall of Fame cleared',
        [
          `${mention(event.actorId)} cleared the Hall of Fame (was <#${event.fromChannelId}>)`,
          'Existing posts stay where they are',
        ],
        now,
      );
    case 'hall_threshold':
      return build(
        accents.brand,
        'Hall of Fame threshold changed',
        [
          `${mention(event.actorId)} changed the threshold from ${event.from} to ${event.to} people`,
        ],
        now,
      );
    case 'hall_allowed_added':
    case 'hall_allowed_removed':
      return build(
        accents.brand,
        event.type === 'hall_allowed_added'
          ? 'Hall of Fame allowed channel added'
          : 'Hall of Fame allowed channel removed',
        [
          event.type === 'hall_allowed_added'
            ? `${mention(event.actorId)} allowed the Hall of Fame to post messages from <#${event.channelId}>`
            : `${mention(event.actorId)} stopped the Hall of Fame posting messages from <#${event.channelId}>`,
        ],
        now,
      );
    case 'hall_no_allowed_channels':
      return build(
        accents.loss,
        'Hall of Fame has no allowed channels',
        [
          `People are reacting to messages, but nothing can be posted to <#${event.hallChannelId}> because no channel is allowed.`,
          'Use `/settings halloffame allow` to choose the channels and categories messages are posted from.',
        ],
        now,
      );
    case 'shop_role_set':
      return build(
        accents.brand,
        event.previous ? 'Shop role changed' : 'Shop role added',
        [
          `${mention(event.actorId)} ${event.previous ? 'changed' : 'listed'} <@&${event.roleId}>: ${coins(event.price)} coins, ${shopDurationText(event.durationMs)}`,
          ...(event.previous
            ? [
                `Previously ${coins(event.previous.price)} coins, ${shopDurationText(event.previous.durationMs)}`,
              ]
            : []),
        ],
        now,
      );
    case 'shop_role_removed':
      return build(
        accents.brand,
        'Shop role removed',
        [`${mention(event.actorId)} stopped selling <@&${event.roleId}>`],
        now,
      );
    case 'shop_role_expiry_blocked':
      return build(
        accents.error,
        "Shop role can't be taken back",
        [
          `Time is up for <@&${event.roleId}>, but I can't remove it: ${event.reason}`,
          `${plural(event.waiting, 'member')} on a timer for it. I try again every hour`,
        ],
        now,
      );
    case 'alwaysrole_added':
    case 'alwaysrole_removed':
      return build(
        accents.brand,
        event.type === 'alwaysrole_added' ? 'Always-role added' : 'Always-role removed',
        [
          `${mention(event.actorId)} ${event.type === 'alwaysrole_added' ? 'added' : 'removed'} <@&${event.roleId}> as an always-role`,
        ],
        now,
      );
    case 'autorole_failed':
      return build(
        accents.error,
        'Auto-role failed',
        [
          `Could not give roles to ${mention(event.userId)}`,
          ...event.failures.map((f) => `<@&${f.roleId}>: ${f.reason}`),
        ],
        now,
      );
    case 'alwaysrole_restore_stopped':
      return build(
        accents.loss,
        'Always-role restore stopped',
        [
          `<@&${event.roleId}> keeps being removed from ${mention(event.userId)}, so I stopped giving it back for now`,
        ],
        now,
      );
    case 'alwaysrole_failed':
      return build(
        accents.error,
        'Always-role failed',
        [
          `Could not give roles to ${mention(event.userId)}`,
          ...event.failures.map((f) => `<@&${f.roleId}>: ${short(f.reason)}`),
        ],
        now,
      );
    case 'hall_blocked':
      return build(
        accents.loss,
        'Hall of Fame blocked',
        [
          `A [message](https://discord.com/channels/${event.guildId}/${event.channelId}/${event.messageId}) in <#${event.channelId}> got a reaction, but could not be posted.`,
          ...event.reasons,
          'Fix the permissions, or use `/settings halloffame disallow` to stop these notices for this channel.',
        ],
        now,
      );
  }
}
