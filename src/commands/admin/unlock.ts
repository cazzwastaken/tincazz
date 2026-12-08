import type { Command } from '@sapphire/framework';
import { channelCommandSpecs, ModerationCommand } from '../../features/moderation/index.js';

/** The `/unlock` command and its `?unlock` form. */
export class UnlockCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, channelCommandSpecs.unlock);
  }
}
