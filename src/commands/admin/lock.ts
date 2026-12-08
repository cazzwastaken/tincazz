import type { Command } from '@sapphire/framework';
import { channelCommandSpecs, ModerationCommand } from '../../features/moderation/index.js';

/** The `/lock` command and its `?lock` form. */
export class LockCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, channelCommandSpecs.lock);
  }
}
