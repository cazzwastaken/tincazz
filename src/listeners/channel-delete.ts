import { Events, Listener } from '@sapphire/framework';
import type { DMChannel, NonThreadGuildBasedChannel } from 'discord.js';
import {
  channelCleanups,
  channelFollowUps,
  type DeletedChannel,
  sendCleanupNotices,
} from '../features/settings/cleanup.js';

/** Clears a deleted channel from every setting that named it (`features/settings/cleanup.ts`). */
export class ChannelDeleteListener extends Listener {
  public constructor(context: Listener.LoaderContext) {
    super(context, { name: 'ChannelDelete', event: Events.ChannelDelete });
  }

  public override run(channel: DMChannel | NonThreadGuildBasedChannel) {
    try {
      const { db } = this.container;
      const now = Date.now();
      const deleted: DeletedChannel = {
        id: channel.id,
        guildId: 'guild' in channel ? channel.guild.id : undefined,
        hasThreads: 'threads' in channel,
      };
      const notices = db.transaction((tx) =>
        channelCleanups.flatMap((cleanup) => cleanup.run(tx, deleted, now)),
      );
      sendCleanupNotices(db, this.container.logger, channel.id, notices);
      for (const followUp of channelFollowUps) followUp.run(db, deleted, now);
    } catch (error) {
      this.container.logger.error(`channel delete cleanup failed for ${channel.id}`, error);
    }
  }
}
