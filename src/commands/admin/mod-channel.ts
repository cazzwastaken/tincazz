import { Command } from '@sapphire/framework';
import {
  ChannelType,
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  type SlashCommandSubcommandBuilder,
} from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import { channelLimits } from '../../features/moderation/channel-actions.js';
import { modChannelCommand } from '../../features/moderation/channel-command.js';

function channelOptions(sub: SlashCommandSubcommandBuilder, textOnly = false) {
  return sub
    .addChannelOption((option) => {
      option
        .setName('channel')
        .setDescription('Channel to moderate (default: this channel)')
        .addChannelTypes(ChannelType.GuildText);
      if (!textOnly) option.addChannelTypes(ChannelType.GuildAnnouncement);
      return option;
    })
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription('Reason to record in the moderation case')
        .setMaxLength(channelLimits.maxReason),
    );
}

export class ModChannelCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'mod-channel', description: 'Moderate a server channel' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    // Discord only supports one command-wide permission mask. Each subcommand checks its own.
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        // Hidden from ordinary members by default; admins can change it in Integrations. Each
        // subcommand still checks its own permission when it runs.
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addSubcommand((sub) =>
          channelOptions(
            sub
              .setName('purge')
              .setDescription('Delete recent unpinned messages younger than 14 days')
              .addIntegerOption((option) =>
                option
                  .setName('count')
                  .setDescription('How many of the newest messages to check')
                  .setMinValue(1)
                  .setMaxValue(channelLimits.maxPurge)
                  .setRequired(true),
              )
              .addBooleanOption((option) =>
                option.setName('confirm').setDescription('Confirm deletion').setRequired(true),
              )
              .addUserOption((option) =>
                option.setName('author').setDescription('Only delete messages from this author'),
              ),
          ),
        )
        .addSubcommand((sub) =>
          channelOptions(
            sub
              .setName('slowmode')
              .setDescription('Set slowmode in a text channel')
              .addIntegerOption((option) =>
                option
                  .setName('seconds')
                  .setDescription('Slowmode delay in seconds (0 turns it off)')
                  .setMinValue(0)
                  .setMaxValue(channelLimits.maxSlowmode)
                  .setRequired(true),
              ),
            true,
          ),
        )
        .addSubcommand((sub) =>
          channelOptions(
            sub.setName('lock').setDescription('Deny sending and thread permissions for @everyone'),
          ),
        )
        .addSubcommand((sub) =>
          channelOptions(
            sub.setName('unlock').setDescription('Restore the saved @everyone permissions'),
          ),
        ),
    );
  }

  public override chatInputRun(interaction: ChatInputCommandInteraction) {
    return modChannelCommand(interaction, this.container.db);
  }
}
