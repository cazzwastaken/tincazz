import type { ContainerBuilder } from 'discord.js';
import { members } from '../members/config.js';
import { accents, coins } from '../ui/index.js';
import { build, mention, plural } from './card-kit.js';
import type { EconomyEvent } from './events.js';
import { giveawayUsers, prizeText } from './giveaway-cards.js';

export function economyLogCard(event: EconomyEvent, now: number): ContainerBuilder {
  switch (event.type) {
    case 'admin_adjust':
      return build(
        accents.brand,
        event.action === 'give' ? 'Coins given' : 'Coins taken',
        [
          `${mention(event.actorId)} ${event.action === 'give' ? 'gave' : 'took'} ${coins(event.amount)} coins ${event.action === 'give' ? 'to' : 'from'} ${mention(event.userId)}`,
          `Reason: ${event.reason}`,
          `New balance: ${coins(event.balance)}`,
        ],
        now,
      );
    case 'jackpot':
      return build(
        accents.gold,
        'Jackpot',
        [
          `${mention(event.userId)} hit the jackpot with a ${coins(event.bet)} bet`,
          `Payout: ${coins(event.payout)} (pot ${coins(event.potWon)})`,
          event.roleAssigned ? 'Jackpot role assigned' : 'Jackpot role not assigned',
        ],
        now,
      );
    case 'member_departed':
      return build(
        accents.loss,
        'Member departed',
        [
          `${mention(event.userId)} left with ${coins(event.balance)} coins`,
          `Wallet purged <t:${Math.floor(event.purgeAt / 1000)}:R>`,
        ],
        now,
      );
    case 'member_restored':
      return build(
        accents.brand,
        'Member restored',
        [`${mention(event.userId)} returned, wallet restored with ${coins(event.balance)} coins`],
        now,
      );
    case 'reconcile_summary': {
      const listed =
        event.purged.length > members.maxListedPurges
          ? `Purged ${event.purged.length} wallets`
          : event.purged.length > 0
            ? `Purged: ${event.purged.map(mention).join(' ')}`
            : 'Purged: none';
      return build(
        event.purged.length > 0 ? accents.loss : accents.brand,
        'Member reconciliation',
        [
          `Departed: ${event.departed}, restored: ${event.restored}`,
          listed,
          `Coins removed: ${coins(event.coinsRemoved)}`,
        ],
        now,
      );
    }
    case 'giveaway_payout':
      return build(
        accents.gold,
        'Giveaway coins paid',
        [
          `Giveaway #${event.giveawayId} paid ${coins(event.coinsEach)} coins to each of ${plural(event.winners.length, 'winner')}: ${coins(event.total)} in total`,
          `**Prize:** ${prizeText(event.prize)}`,
          `**Winners:** ${giveawayUsers(event.winners)}`,
        ],
        now,
      );
  }
}
