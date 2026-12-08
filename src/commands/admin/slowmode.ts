import type { Command } from '@sapphire/framework';
import { channelCommandSpecs, ModerationCommand } from '../../features/moderation/index.js';

/** The `/slowmode` command and its `?slowmode` form. */
export class SlowmodeCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, channelCommandSpecs.slowmode);
  }
}
