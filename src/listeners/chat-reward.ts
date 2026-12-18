import { Events, Listener } from '@sapphire/framework';
import type { Message } from 'discord.js';
import { isChatRewardable, rewardChat } from '../features/economy/index.js';
import { isHoneypotChannel } from '../features/honeypot/index.js';
import { serverPrefix } from '../features/settings/prefix.js';

export class ChatRewardListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ChatReward', event: Events.MessageCreate });
  }

  public override run(message: Message) {
    if (!isChatRewardable(message, [])) {
      return;
    }
    try {
      // The server's own prefix (a database read, so after the cheap checks): a message starting
      // with it is a command, not chat.
      if (!isChatRewardable(message, [serverPrefix(message.guildId)])) {
        return;
      }
      if (isHoneypotChannel(this.container.db, message.guildId as string, message.channelId)) {
        return;
      }
      rewardChat(this.container.db, message.guildId as string, message.author.id, Date.now());
    } catch (error) {
      this.container.logger.error(`chat reward failed for ${message.author.id}`, error);
    }
  }
}
