import { type Args, Command } from '@sapphire/framework';
import {
  type ChatInputCommandInteraction,
  type Message,
  MessageFlags,
  type MessageReplyOptions,
  type SlashCommandBuilder,
} from 'discord.js';
import { serverOnly } from '../install/index.js';
import { serverPrefix } from '../settings/prefix.js';
import { accents, card } from '../ui/index.js';
import { modChannelCommand } from './channel-command.js';
import {
  type ChannelCommandAction,
  channelCommandSpecs,
  type ModerationCommandSpec,
  memberCommandSpecs,
} from './command-specs.js';
import type { MemberAction } from './member-authority.js';
import { memberModerationCommand } from './member-command.js';
import { parsePrefixChannel, parsePrefixMember, prefixMemberOptions } from './prefix-args.js';
import { memberPrefixRefusal, runChannelPrefix, runMemberPrefix } from './prefix-command.js';

/**
 * The base of every moderation command: one slash command and one prefix command, from one spec.
 *
 * Both forms run the same action and the same checks, so they cannot drift: the slash form reads
 * the options Discord parsed, and the prefix form reads the options the prefix parser read.
 */
export abstract class ModerationCommand extends Command {
  /** The spec both forms of this command are built from. */
  protected readonly spec: ModerationCommandSpec;

  public constructor(context: Command.LoaderContext, spec: ModerationCommandSpec) {
    super(context, { name: spec.name, description: spec.description });
    this.spec = spec;
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    const spec = this.spec;
    registry.registerChatInputCommand((builder) => {
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        // Hidden from ordinary members by default; admins can change it in Integrations. The
        // command still checks its own permission when it runs.
        .setDefaultMemberPermissions(spec.permissions);
      spec.options(builder as SlashCommandBuilder);
    });
  }

  public override chatInputRun(interaction: ChatInputCommandInteraction) {
    const spec = this.spec;
    if (spec.kind === 'member') {
      return memberModerationCommand(interaction, this.container.db, spec.action as MemberAction);
    }
    return modChannelCommand(interaction, this.container.db, spec.action as ChannelCommandAction);
  }

  public override async messageRun(message: Message, args: Args) {
    const spec = this.spec;
    // The argument parser strips quotes, which a reason needs, so read the raw text.
    const raw = message.content
      .slice(args.commandContext.commandPrefix.length)
      .trimStart()
      .replace(/^\S+/, '')
      .trim();
    if (spec.kind === 'member') {
      const action = spec.action as MemberAction;
      const parsed = parsePrefixMember(action, raw);
      if (!parsed.ok) return message.reply(usageCard(parsed.error, spec.usage, message));
      const guild = message.guild;
      if (!guild)
        return message.reply(usageCard('Run this command in a server.', spec.usage, message));
      const refusal = await memberPrefixRefusal(message, guild, action);
      if (refusal) return message.reply(refusal);
      const options = await prefixMemberOptions(guild, action, parsed.value);
      if (!options.ok) return message.reply(usageCard(options.error, spec.usage, message));
      return runMemberPrefix(message, this.container.db, action, options.value, parsed.value);
    }
    const action = spec.action as ChannelCommandAction;
    const parsed = parsePrefixChannel(action, raw);
    if (!parsed.ok) return message.reply(usageCard(parsed.error, spec.usage, message));
    if (!message.guild)
      return message.reply(usageCard('Run this command in a server.', spec.usage, message));
    return runChannelPrefix(message, this.container.db, action, parsed.value);
  }
}

/** The usage a prefix command answers with when its arguments do not make sense. */
function usageCard(error: string, usage: string, message: Message): MessageReplyOptions {
  return {
    components: [card(accents.error, error, `Usage: \`${serverPrefix(message.guildId)}${usage}\``)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

export { channelCommandSpecs, memberCommandSpecs };
