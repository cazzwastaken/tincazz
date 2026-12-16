import type { Command } from '@sapphire/framework';
import { handUsage, type PetpetHand } from '../../features/imaging/index.js';
import { PetpetCommand } from './petpet.js';

/**
 * `/hand` and `?hand`: petpet with the bot's original cartoon hand, kept because it is funny. Same
 * sources and precedence as `/petpet`, without a user menu of its own.
 */
export class HandCommand extends PetpetCommand {
  protected override readonly hand: PetpetHand = 'cartoon';

  public constructor(context: Command.LoaderContext) {
    super(context, {
      name: 'hand',
      description: 'Pat someone with a cartoon hand over their avatar (or an image)',
      aliases: [],
    });
  }

  protected override usage(prefix: string): string {
    return handUsage(prefix);
  }

  public override registerApplicationCommands(registry: Command.Registry) {
    this.registerSlash(registry);
  }
}
