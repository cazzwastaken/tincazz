import type { ContainerBuilder } from 'discord.js';
import { members } from '../members/config.js';
import { accents, coins } from '../ui/index.js';
import { build, mention, plural } from './card-kit.js';
import type { EconomyEvent } from './events.js';
import { giveawayUsers, prizeText } from './giveaway-cards.js';

const refundCauses: Record<Extract<EconomyEvent, { type: 'shop_role_refunded' }>['cause'], string> =
  {
    refused: 'The role could not be given: check **Manage Roles** and the role order',
    absent: 'Discord gave no clear answer, and the member did not have the role',
    'role-deleted': 'The role was deleted before it was given',
  };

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
    case 'shop_role_bought':
      return build(
        accents.brand,
        event.renewed ? 'Shop role renewed' : 'Shop role bought',
        [
          `${mention(event.userId)} ${event.renewed ? 'renewed' : 'bought'} <@&${event.roleId}> for ${coins(event.price)} coins (purchase #${event.purchaseId})`,
          event.expiresAt === undefined
            ? 'Theirs for good'
            : `Taken back <t:${Math.floor(event.expiresAt / 1000)}:f>`,
        ],
        now,
      );
    case 'shop_role_refunded':
      return build(
        accents.loss,
        'Shop role refunded',
        [
          `${mention(event.userId)} got ${coins(event.price)} coins back for <@&${event.roleId}> (purchase #${event.purchaseId})`,
          refundCauses[event.cause],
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
