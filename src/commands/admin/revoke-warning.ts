import type { Command } from '@sapphire/framework';
import { ModerationCommand, memberCommandSpecs } from '../../features/moderation/index.js';

/** The `/revoke-warning` command and its `?revoke-warning` form. */
export class RevokeWarningCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, memberCommandSpecs['revoke-warning']);
  }
}
