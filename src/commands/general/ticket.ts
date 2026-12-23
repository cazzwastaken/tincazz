import { Command } from '@sapphire/framework';
import { type ChatInputCommandInteraction, type GuildMember, MessageFlags } from 'discord.js';
import { serverOnly } from '../../features/install/index.js';
import {
  type ActionResult,
  addToTicket,
  claimTicket,
  closeTicket,
  noOpenTicketHere,
  notInTicket,
  openTicketHere,
  removeFromTicket,
  renameTicket,
  type TicketAction,
  ticketActionRefusal,
  ticketActionReply,
  ticketActor,
  ticketCloseReply,
  ticketLimits,
  unclaimTicket,
} from '../../features/tickets/index.js';
import { errorReply } from '../../features/ui/index.js';

export class TicketCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, { name: 'ticket', description: 'Handle the ticket you are in' });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .addSubcommand((sub) =>
          sub
            .setName('close')
            .setDescription('Close this ticket')
            .addStringOption((option) =>
              option
                .setName('reason')
                .setDescription('Why, for the transcript and the member')
                .setMaxLength(ticketLimits.reasonMax),
            ),
        )
        .addSubcommand((sub) => sub.setName('claim').setDescription('Take this ticket on (staff)'))
        .addSubcommand((sub) =>
          sub.setName('unclaim').setDescription('Hand this ticket back to the staff'),
        )
        .addSubcommand((sub) =>
          sub
            .setName('add')
            .setDescription('Let a member into this ticket (staff)')
            .addUserOption((option) =>
              option.setName('user').setDescription('The member').setRequired(true),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('remove')
            .setDescription('Take a member out of this ticket (staff)')
            .addUserOption((option) =>
              option.setName('user').setDescription('The member').setRequired(true),
            ),
        )
        .addSubcommand((sub) =>
          sub
            .setName('rename')
            .setDescription('Rename this ticket (staff)')
            .addStringOption((option) =>
              option
                .setName('name')
                .setDescription('The new name')
                .setRequired(true)
                .setMaxLength(ticketLimits.nameMax),
            ),
        ),
    );
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    const guild = interaction.guild;
    if (!guild?.available) return interaction.reply(errorReply(notInTicket));
    const { db } = this.container;
    const ticket = openTicketHere(db, interaction.channelId);
    if (!ticket) return interaction.reply(errorReply(noOpenTicketHere(db, interaction.channelId)));
    const action = interaction.options.getSubcommand() as TicketAction;
    const actor = ticketActor(db, ticket, interaction);
    const refusal =
      ticketActionRefusal(action, ticket, actor) ??
      (action === 'remove' && interaction.options.getUser('user', true).id === ticket.openerId
        ? 'They opened this ticket: close it instead.'
        : undefined);
    if (refusal) return interaction.reply(errorReply(refusal));

    if (action === 'close') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const closed = await closeTicket(
        db,
        guild,
        ticket,
        { closedBy: actor.id, reason: interaction.options.getString('reason') },
        Date.now(),
      );
      // A closed channel ticket is deleted with this reply's channel; nothing left to tell.
      return interaction.editReply(ticketCloseReply(closed)).catch(() => undefined);
    }

    // Everyone in the ticket sees what staff do in it.
    await interaction.deferReply();
    let result: ActionResult;
    if (action === 'claim') result = await claimTicket(db, guild, ticket, actor);
    else if (action === 'unclaim') result = await unclaimTicket(db, guild, ticket, actor);
    else if (action === 'rename') {
      result = await renameTicket(
        guild,
        ticket,
        actor,
        interaction.options.getString('name', true),
      );
    } else {
      const user = interaction.options.getUser('user', true);
      const member = await guild.members.fetch(user.id).catch(() => undefined);
      if (!member) result = { ok: false, text: `<@${user.id}> isn't in this server.` };
      else if (action === 'add')
        result = await addToTicket(guild, ticket, actor, member as GuildMember);
      else result = await removeFromTicket(db, guild, ticket, actor, member as GuildMember);
    }
    return interaction.editReply(ticketActionReply(result));
  }
}
