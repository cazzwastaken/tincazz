import type { ChatInputCommandInteraction } from 'discord.js';
import type { Db } from '../../db/index.js';

/** What every `/settings` subcommand handler is given. */
export interface SettingsDeps {
  db: Db;
  logger: { warn(message: string, ...rest: unknown[]): void };
}

/** The one signature of a `/settings` subcommand handler (see this folder's AGENTS.md). */
export type SettingsHandler = (
  interaction: ChatInputCommandInteraction,
  deps: SettingsDeps,
) => Promise<unknown>;
