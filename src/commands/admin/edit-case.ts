import type { Command } from '@sapphire/framework';
import { ModerationCommand, memberCommandSpecs } from '../../features/moderation/index.js';

/** The `/edit-case` command and its `?edit-case` form. */
export class EditCaseCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, memberCommandSpecs['edit-case']);
  }
}
