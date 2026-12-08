import type { Command } from '@sapphire/framework';
import { channelCommandSpecs, ModerationCommand } from '../../features/moderation/index.js';

/** The `/purge` command and its `?purge` form. */
export class PurgeCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, channelCommandSpecs.purge);
  }
}
