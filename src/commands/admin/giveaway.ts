import { Command } from '@sapphire/framework';
import {
  type AutocompleteInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  type SlashCommandSubcommandBuilder,
} from 'discord.js';
import { giveawayChoices } from '../../features/giveaways/autocomplete.js';
import { giveaway } from '../../features/giveaways/config.js';
import { giveawayCreateCommand } from '../../features/giveaways/create.js';
import {
  giveawayCancelCommand,
  giveawayEditCommand,
  giveawayEndCommand,
  giveawayEntrantsCommand,
  giveawayInfoCommand,
  giveawayListCommand,
  giveawayListStatuses,
  giveawayRemoveCommand,
  giveawayRerollCommand,
} from '../../features/giveaways/manage.js';
import { serverOnly } from '../../features/install/index.js';
import { errorReply } from '../../features/ui/index.js';

type Sub = SlashCommandSubcommandBuilder;

const repeatChoices = [
  { name: 'daily', value: 'daily' },
  { name: 'weekly', value: 'weekly' },
  { name: 'monthly (every 30 days)', value: 'monthly' },
];

/** Room for a handful of role mentions (`<@&id>` is up to 24 characters) and their spacing. */
const maxRoleListLength = 300;
/** Text options read with the compound duration parser (`1d 12h`). */
const maxSpanLength = 40;

const withId = (sub: Sub) =>
  sub.addStringOption((option) =>
    option
      .setName('id')
      .setDescription('The giveaway: pick one, or type its number')
      .setMaxLength(giveaway.maxPrizeLength)
      .setAutocomplete(true)
      .setRequired(true),
  );

const withPrize = (sub: Sub, required: boolean, description: string) =>
  sub.addStringOption((option) =>
    option
      .setName('prize')
      .setDescription(description)
      .setMinLength(1)
      .setMaxLength(giveaway.maxPrizeLength)
      .setRequired(required),
  );

const withWinners = (sub: Sub, description: string) =>
  sub.addIntegerOption((option) =>
    option
      .setName('winners')
      .setDescription(description)
      .setMinValue(giveaway.minWinners)
      .setMaxValue(giveaway.maxWinners),
  );

const withDescription = (sub: Sub) =>
  sub.addStringOption((option) =>
    option
      .setName('description')
      .setDescription('Extra details shown on the card')
      .setMaxLength(giveaway.maxDescriptionLength),
  );

const withPage = (sub: Sub) =>
  sub.addIntegerOption((option) =>
    option.setName('page').setDescription('Page to show').setMinValue(1),
  );

/** The options `create` and `drop` share, after their first ones. */
function withRules(sub: Sub): Sub {
  return withDescription(
    sub.addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('Where to post it (default: this channel)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    ),
  )
    .addStringOption((option) =>
      option
        .setName('required-roles')
        .setDescription('Roles needed to enter: mention them, e.g. @Booster @Patron')
        .setMaxLength(maxRoleListLength),
    )
    .addStringOption((option) =>
      option
        .setName('role-match')
        .setDescription('Whether entrants need any or all of the required roles (default: any)')
        .addChoices({ name: 'any of them', value: 'any' }, { name: 'all of them', value: 'all' }),
    )
    .addStringOption((option) =>
      option
        .setName('bypass-roles')
        .setDescription('Roles that skip the role, age and booster rules, e.g. @Staff')
        .setMaxLength(maxRoleListLength),
    )
    .addStringOption((option) =>
      option
        .setName('blocked-roles')
        .setDescription('Roles that can never enter, e.g. @Muted @Alts')
        .setMaxLength(maxRoleListLength),
    );
}

/** The options after the role lists that `create` and `drop` share. */
function withLimits(sub: Sub): Sub {
  return sub
    .addStringOption((option) =>
      option
        .setName('min-account-age')
        .setDescription('How old a Discord account must be to enter, e.g. 7d or 2w')
        .setMaxLength(maxSpanLength),
    )
    .addStringOption((option) =>
      option
        .setName('min-server-time')
        .setDescription('How long entrants must have been in this server, e.g. 12h or 30d')
        .setMaxLength(maxSpanLength),
    )
    .addBooleanOption((option) =>
      option.setName('boosters-only').setDescription('Only server boosters can enter'),
    );
}

/** The prize extras both kinds take. */
function withExtras(sub: Sub): Sub {
  return sub
    .addIntegerOption((option) =>
      option
        .setName('coins')
        .setDescription('Coins paid to each winner at the draw (needs Manage Server)')
        .setMinValue(giveaway.minCoinPrize)
        .setMaxValue(giveaway.maxCoinPrize),
    )
    .addRoleOption((option) =>
      option
        .setName('ping')
        .setDescription("Role to ping when it opens (default: the server's giveaway ping role)"),
    )
    .addRoleOption((option) =>
      option.setName('winner-role').setDescription('Role given to each winner'),
    )
    .addUserOption((option) =>
      option.setName('sponsor').setDescription('Who gives the prize, shown on the card'),
    );
}

export class GiveawayCommand extends Command {
  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'giveaway',
      description: 'Host giveaways and drops, or see what is running in this server',
    });
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    registry.registerChatInputCommand((builder) =>
      builder
        .setName(this.name)
        .setDescription(this.description)
        .setIntegrationTypes(...serverOnly.integrationTypes)
        .setContexts(...serverOnly.contexts)
        .addSubcommand((sub) => {
          withPrize(
            sub
              .setName('create')
              .setDescription('Run a giveaway that draws its winners at the end'),
            true,
            'What the winners get, e.g. Nitro 1 month',
          ).addStringOption((option) =>
            option
              .setName('duration')
              .setDescription('How long it runs, e.g. 30m, 12 hours or 7 days')
              .setMinLength(1)
              .setMaxLength(giveaway.maxDurationLength)
              .setRequired(true),
          );
          withWinners(sub, 'How many people win (default: 1)');
          withRules(sub).addStringOption((option) =>
            option
              .setName('bonus')
              .setDescription('Extra entries for roles, e.g. @Booster=2 @Patron=5')
              .setMaxLength(maxRoleListLength),
          );
          withLimits(sub).addStringOption((option) =>
            option
              .setName('claim-within')
              .setDescription('Winners must press Claim within this time or are redrawn, e.g. 24h')
              .setMaxLength(maxSpanLength),
          );
          return withExtras(sub)
            .addStringOption((option) =>
              option
                .setName('start-in')
                .setDescription('Open it later instead of now, e.g. 2h or 1d 12h')
                .setMaxLength(maxSpanLength),
            )
            .addStringOption((option) =>
              option
                .setName('repeat')
                .setDescription('Run it again on a schedule, each run a fresh giveaway')
                .addChoices(...repeatChoices),
            )
            .addBooleanOption((option) =>
              option
                .setName('loyalty')
                .setDescription(
                  'Better odds for long-time, active members (default: server setting)',
                ),
            );
        })
        .addSubcommand((sub) => {
          withPrize(
            sub
              .setName('drop')
              .setDescription('Post a prize the first people to press Grab it win'),
            true,
            'What the winners get, e.g. Nitro 1 month',
          );
          withWinners(sub, 'How many people can grab it (default: 1)').addStringOption((option) =>
            option
              .setName('duration')
              .setDescription(
                'How long it stays up if not all grabbed (default: 24 hours), e.g. 2h',
              )
              .setMinLength(1)
              .setMaxLength(giveaway.maxDurationLength),
          );
          return withExtras(withLimits(withRules(sub)));
        })
        .addSubcommand((sub) =>
          withId(
            sub.setName('end').setDescription('Close a running giveaway now and draw its winners'),
          ),
        )
        .addSubcommand((sub) =>
          withId(
            sub
              .setName('cancel')
              .setDescription('Stop a scheduled or running giveaway, with no winners'),
          ),
        )
        .addSubcommand((sub) =>
          withId(
            sub
              .setName('reroll')
              .setDescription('Draw new winners for an ended giveaway, or replace one winner'),
          ).addUserOption((option) =>
            option
              .setName('winner')
              .setDescription('Replace only this winner (default: redraw every winner)'),
          ),
        )
        .addSubcommand((sub) => {
          withId(sub.setName('edit').setDescription('Change a scheduled or running giveaway'));
          withPrize(sub, false, 'New prize');
          withWinners(sub, 'New number of winners');
          return withDescription(sub)
            .addStringOption((option) =>
              option
                .setName('ends-in')
                .setDescription('End it this long from now, e.g. 2h or 3 days')
                .setMaxLength(giveaway.maxDurationLength),
            )
            .addStringOption((option) =>
              option
                .setName('repeat')
                .setDescription('Repeat it on a schedule, or stop repeating')
                .addChoices({ name: 'off', value: 'off' }, ...repeatChoices),
            );
        })
        .addSubcommand((sub) =>
          withPage(
            withId(
              sub
                .setName('entrants')
                .setDescription('See who entered a giveaway and their entries'),
            ),
          ),
        )
        .addSubcommand((sub) =>
          withId(
            sub
              .setName('remove')
              .setDescription('Take someone out of a running giveaway and keep them out of it'),
          ).addUserOption((option) =>
            option.setName('user').setDescription('Who to remove or keep out').setRequired(true),
          ),
        )
        .addSubcommand((sub) =>
          withId(sub.setName('info').setDescription("Show a giveaway's rules, status and winners")),
        )
        .addSubcommand((sub) =>
          withPage(
            sub
              .setName('list')
              .setDescription("Show this server's giveaways in channels you can see")
              .addStringOption((option) =>
                option
                  .setName('status')
                  .setDescription('Which giveaways to show (default: running)')
                  .addChoices(
                    ...giveawayListStatuses.map((status) => ({ name: status, value: status })),
                  ),
              ),
          ),
        ),
    );
  }

  public override async autocompleteRun(interaction: AutocompleteInteraction) {
    const choices = interaction.inCachedGuild()
      ? giveawayChoices(interaction, this.container.db)
      : [];
    // The interaction expires after 3 seconds and a late answer throws; nothing to tell anyone.
    await interaction.respond(choices).catch(() => undefined);
  }

  public override async chatInputRun(interaction: ChatInputCommandInteraction) {
    if (!interaction.inCachedGuild()) {
      return interaction.reply(errorReply('Run this command in a server.'));
    }
    const { db } = this.container;
    switch (interaction.options.getSubcommand()) {
      case 'create':
        return giveawayCreateCommand(interaction, db, 'classic');
      case 'drop':
        return giveawayCreateCommand(interaction, db, 'drop');
      case 'end':
        return giveawayEndCommand(interaction, db);
      case 'cancel':
        return giveawayCancelCommand(interaction, db);
      case 'reroll':
        return giveawayRerollCommand(interaction, db);
      case 'edit':
        return giveawayEditCommand(interaction, db);
      case 'entrants':
        return giveawayEntrantsCommand(interaction, db);
      case 'remove':
        return giveawayRemoveCommand(interaction, db);
      case 'info':
        return giveawayInfoCommand(interaction, db);
      default:
        return giveawayListCommand(interaction, db);
    }
  }
}
