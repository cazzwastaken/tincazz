import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import {
  ChannelType,
  type Guild,
  type Interaction,
  InteractionType,
  type MessageComponentInteraction,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import {
  invalidLogChannel,
  type LogSettingsResult,
  updateLogDestination,
  updateMessageLogging,
} from '../features/settings/log-settings.js';
import {
  decodeSetupId,
  type SetupControl,
  type SetupState,
  setupCard,
  setupGroups,
  setupNeedsManageServer,
  setupNeedsServer,
  setupRoutes,
  setupSnowflake,
} from '../features/setup/index.js';
import { accents, card, cardReply, errorReply } from '../features/ui/index.js';

function logDestination(guild: Guild | null, id: string) {
  if (!guild?.available) return;
  const channel = guild.channels.cache.get(id);
  if (channel?.guildId !== guild.id) return;
  if (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)
    return channel;
}

export class SetupComponentsHandler extends ServerInteractionHandler {
  private readonly updating = new Set<string>();

  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, {
      ...options,
      interactionHandlerType: InteractionHandlerTypes.MessageComponent,
    });
  }

  public override parseServer(interaction: MessageComponentInteraction) {
    const control = decodeSetupId(interaction.customId);
    if (!control) return this.none();
    const { kind } = control.action;
    const matches =
      kind === 'page' || kind === 'apply'
        ? interaction.isButton()
        : kind === 'channel'
          ? interaction.isChannelSelectMenu()
          : interaction.isStringSelectMenu();
    return matches ? this.some(control) : this.none();
  }

  public override async run(interaction: Interaction, control: SetupControl) {
    if (!interaction.isMessageComponent()) return;
    if (!interaction.guild?.available) return interaction.reply(errorReply(setupNeedsServer));
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply(errorReply(setupNeedsManageServer));
    }
    const { message, user } = interaction;
    const original = message.interactionMetadata;
    if (
      user.id !== control.actorId ||
      message.author.id !== interaction.applicationId ||
      message.channelId !== interaction.channelId ||
      !message.flags.has(MessageFlags.Ephemeral) ||
      original?.type !== InteractionType.ApplicationCommand ||
      original.id !== control.originId ||
      original.user.id !== user.id ||
      original.originalResponseMessageId !== null
    ) {
      return interaction.reply(
        errorReply('This is not your original setup card. Run `/setup` to open a new one.'),
      );
    }
    if (this.updating.has(message.id)) {
      return interaction.reply(
        errorReply('This setup card is still updating. Try again in a moment.'),
      );
    }
    this.updating.add(message.id);
    try {
      await interaction.deferUpdate();
      const guild = interaction.guild;
      if (!guild?.available)
        return await interaction.editReply(cardReply(card(accents.error, setupNeedsServer)));
      const db = this.container.db;
      const state: SetupState = { page: 'logs' };
      const values = interaction.isAnySelectMenu() ? interaction.values : [];
      const value = values.length === 1 ? values[0] : undefined;
      const { action } = control;
      let notice: LogSettingsResult | undefined;
      switch (action.kind) {
        case 'page':
          state.page = action.page;
          break;
        case 'route': {
          const route = setupRoutes.find((choice) => choice === value);
          if (route) state.draft = { route };
          else notice = { ok: false, text: 'Pick which logs to set.' };
          break;
        }
        case 'channel':
          state.draft = { route: action.route };
          if (value && setupSnowflake.test(value) && logDestination(guild, value)) {
            state.draft.channelId = value;
          } else {
            notice = { ok: false, text: invalidLogChannel };
          }
          break;
        case 'apply':
          notice = await updateLogDestination(
            { db, guildId: guild.id, guild, actorId: user.id },
            action.route,
            () => logDestination(interaction.guild, action.channelId),
            (message, error) => this.container.logger.warn(message, error),
          );
          state.draft = { route: action.route };
          break;
        case 'mode':
          state.page = 'messages';
          notice = updateMessageLogging({ db, guildId: guild.id, guild, actorId: user.id }, value);
          break;
        case 'group': {
          const group = setupGroups.find((choice) => choice === value);
          state.page = group ?? 'moderation';
          if (!group) notice = { ok: false, text: 'Pick an optional settings group.' };
          break;
        }
      }
      return await interaction.editReply(cardReply(setupCard(db, guild, control, state, notice)));
    } finally {
      this.updating.delete(message.id);
    }
  }
}
