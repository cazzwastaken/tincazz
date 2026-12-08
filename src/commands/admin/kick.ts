import type { Command } from '@sapphire/framework';
import { ModerationCommand, memberCommandSpecs } from '../../features/moderation/index.js';

/** The `/kick` command and its `?kick` form. */
export class KickCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, memberCommandSpecs.kick);
  }
}
