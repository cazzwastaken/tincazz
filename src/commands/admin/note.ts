import type { Command } from '@sapphire/framework';
import { ModerationCommand, memberCommandSpecs } from '../../features/moderation/index.js';

/** The `/note` command and its `?note` form. */
export class NoteCommand extends ModerationCommand {
  public constructor(context: Command.LoaderContext) {
    super(context, memberCommandSpecs.note);
  }
}
