import { type ButtonInteraction, type Guild, MessageFlags } from 'discord.js';
import type { Db } from '../../db/index.js';
import { caseNotice, type PrivateCaseView, showHistory } from '../moderation/case-views.js';
import { authorizeModerator } from '../moderation/member-authority.js';
import { accents } from '../ui/index.js';
import type { AppealHistoryId } from './custom-ids.js';

/**
 * History on an appeal card: the banned user's moderation history as a private reply, paged with
 * the `/history` buttons (which then page that reply, never the shared card). The presser's staff
 * permissions are checked like `/history`'s.
 */
export async function appealHistory(
  interaction: ButtonInteraction,
  db: Db,
  id: AppealHistoryId,
): Promise<unknown> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const show = async (body: PrivateCaseView) => {
    try {
      return await interaction.editReply({ ...body, allowedMentions: { parse: [] } });
    } catch {
      // The original Discord error can carry the private history text.
      throw new Error(`Could not send moderation history for interaction ${interaction.id}`);
    }
  };
  const guild = interaction.guild as Guild;
  const actor = await authorizeModerator(guild, interaction.user.id, 'history');
  if (typeof actor === 'string') return show(caseNotice(actor, accents.error));
  return show(await showHistory(db, guild, actor, id.userId, false));
}
