import type { Command } from '@sapphire/framework';
import { ModerationCommand, memberCommandSpecs } from '../../features/moderation/index.js';

/** The `/warn` command and its `?warn` form. */
export class WarnCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, memberCommandSpecs.warn);
  }
}
