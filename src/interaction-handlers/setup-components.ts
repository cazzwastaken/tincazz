import { type InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import {
  type Interaction,
  InteractionType,
  type MessageComponentInteraction,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { ticketModes } from '../db/schema.js';
import { quarantineRefusal } from '../features/antinuke/store.js';
import { ServerInteractionHandler } from '../features/install/index.js';
import {
  invalidLogChannel,
  type LogSettingsResult,
  resolveLogDestination,
  updateLogDestination,
  updateMessageLogging,
} from '../features/settings/log-settings.js';
import {
  appealsChannelTypes,
  applyQuickSetup,
  applySetupAppeals,
  createSetupTicketPanel,
  decodeSetupId,
  presetDraft,
  quickChannelTypes,
  quickFeatures,
  quickPresets,
  type SetupControl,
  type SetupState,
  setupCard,
  setupChannelChoice,
  setupControls,
  setupGroups,
  setupNeedsManageServer,
  setupNeedsServer,
  setupRoleChoice,
  setupRoutes,
  setupSnowflake,
  ticketPanelChannelTypes,
} from '../features/setup/index.js';
import { accents, card, cardReply, errorReply } from '../features/ui/index.js';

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
    const matches = {
      button: interaction.isButton(),
      channel: interaction.isChannelSelectMenu(),
      role: interaction.isRoleSelectMenu(),
      string: interaction.isStringSelectMenu(),
    }[setupControls[control.action.kind]];
    return matches ? this.some(control) : this.none();
  }

  public override async run(interaction: Interaction, control: SetupControl) {
    if (!interaction.isMessageComponent()) return;
    if (!interaction.guild?.available) return interaction.reply(errorReply(setupNeedsServer));
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply(errorReply(setupNeedsManageServer));
    }
    const quarantined = quarantineRefusal(
      this.container.db,
      interaction.guild.id,
      interaction.user.id,
    );
    if (quarantined) return interaction.reply(errorReply(quarantined));
    const { message, user } = interaction;
    const original = message.interactionMetadata;
    if (
      user.id !== control.actorId ||
      message.author.id !== interaction.applicationId ||
      message.channelId !== interaction.channelId ||
      !message.flags.has(MessageFlags.Ephemeral) ||
      // Opened by `/setup`, or by a press on the welcome.
      (original?.type !== InteractionType.ApplicationCommand &&
        original?.type !== InteractionType.MessageComponent) ||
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
      const context = {
        db,
        actorId: user.id,
        getGuild: () => interaction.guild,
        manageServerText: setupNeedsManageServer,
      };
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
          if (value && setupSnowflake.test(value) && resolveLogDestination(guild, value)) {
            state.draft.channelId = value;
          } else {
            notice = { ok: false, text: invalidLogChannel };
          }
          break;
        case 'apply':
          notice = await updateLogDestination(context, action.route, action.channelId, (message) =>
            this.container.logger.warn(message),
          );
          state.draft = { route: action.route };
          break;
        case 'mode':
          state.page = 'messages';
          notice = await updateMessageLogging(context, value);
          break;
        case 'qkUse': {
          state.page = 'quick';
          const preset = quickPresets.find((choice) => choice === value);
          state.quick = preset ? { ...action.draft, ...presetDraft(preset) } : action.draft;
          if (!preset) notice = { ok: false, text: 'Pick what this server is for.' };
          break;
        }
        case 'qkPick':
          state.page = 'quick';
          state.quick = {
            ...action.draft,
            features: quickFeatures.filter((feature) => values.includes(feature)),
          };
          break;
        case 'qkLog':
        case 'qkAi': {
          state.page = 'quick';
          const channelId = setupChannelChoice(guild, value, quickChannelTypes);
          if (values.length > 0 && !channelId) {
            state.quick = action.draft;
            notice = { ok: false, text: invalidLogChannel };
          } else {
            // An emptied select goes back to its default.
            state.quick = {
              ...action.draft,
              [action.kind === 'qkLog' ? 'logChannelId' : 'aiChannelId']: channelId,
            };
          }
          break;
        }
        case 'qkGo':
          state.page = 'quick';
          notice = await applyQuickSetup(context, action.draft, (message) =>
            this.container.logger.warn(message),
          );
          // What failed stays ticked; what is on now leaves the list.
          state.quick = notice.ok ? { ...action.draft, features: [] } : action.draft;
          break;
        case 'group': {
          const group = setupGroups.find((choice) => choice === value);
          state.page = group ?? 'moderation';
          if (!group) notice = { ok: false, text: 'Pick an optional settings group.' };
          break;
        }
        case 'tkPanel': {
          state.page = 'tickets';
          const channelId = setupChannelChoice(guild, value, ticketPanelChannelTypes);
          state.tickets = channelId ? { ...action.draft, channelId } : action.draft;
          if (!channelId) notice = { ok: false, text: 'Pick a text channel in this server.' };
          break;
        }
        case 'tkStaff': {
          state.page = 'tickets';
          const roleId = setupRoleChoice(guild, value);
          state.tickets = roleId ? { ...action.draft, roleId } : action.draft;
          if (!roleId) notice = { ok: false, text: 'Pick a role in this server.' };
          break;
        }
        case 'tkMode': {
          state.page = 'tickets';
          const mode = ticketModes.find((choice) => choice === value);
          state.tickets = mode ? { ...action.draft, mode } : action.draft;
          if (!mode) notice = { ok: false, text: 'Pick where tickets open.' };
          break;
        }
        case 'tkCreate':
          state.page = 'tickets';
          notice = await createSetupTicketPanel(context, action.draft);
          // A refused panel keeps the choices, so one can be changed and pressed again.
          if (!notice.ok) state.tickets = action.draft;
          break;
        case 'apChannel': {
          state.page = 'moderation';
          const channelId = setupChannelChoice(guild, value, appealsChannelTypes);
          state.appeals = channelId ? { ...action.draft, channelId } : action.draft;
          if (!channelId) notice = { ok: false, text: invalidLogChannel };
          break;
        }
        case 'apPing': {
          state.page = 'moderation';
          const roleId = setupRoleChoice(guild, value);
          if (values.length > 0 && !roleId) {
            state.appeals = action.draft;
            notice = { ok: false, text: 'Pick a role in this server.' };
          } else {
            // An emptied select pings nobody.
            state.appeals = { ...action.draft, roleId };
          }
          break;
        }
        case 'apApply':
          state.page = 'moderation';
          notice = await applySetupAppeals(context, action.draft);
          if (!notice.ok) state.appeals = action.draft;
          break;
      }
      if (notice && !notice.ok && notice.unauthorized) {
        return await interaction.editReply(cardReply(card(accents.error, notice.text)));
      }
      return await interaction.editReply(cardReply(setupCard(db, guild, control, state, notice)));
    } finally {
      this.updating.delete(message.id);
    }
  }
}
