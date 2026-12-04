import { type ChatInputCommandInteraction, MessageFlags } from 'discord.js';
import type { Db } from '../../db/index.js';
import { addBotText } from '../install/index.js';
import { noCase, previousReceipt, showCase, showHistory } from './case-views.js';
import { caseByInteraction, getCase } from './cases.js';
import { authorizeModerator, type MemberAction } from './member-authority.js';
import { dmSent, sendNotice, unconfirmedDm } from './member-notify.js';
import { parseMutation, selectTarget } from './member-parse.js';
import { type Receipt, runMemberWrite } from './member-write.js';

const inFlight = new Set<string>();

/** `/mod`: member actions and private case views. */
export async function memberModerationCommand(interaction: ChatInputCommandInteraction, db: Db) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = async (content: string) => {
    try {
      return await interaction.editReply({ content, allowedMentions: { parse: [] } });
    } catch {
      // Sapphire logs command errors. The original Discord error can carry private reply text.
      throw new Error(`Could not send private moderation reply for interaction ${interaction.id}`);
    }
  };
  const { guild, options } = interaction;
  if (!guild) return reply(addBotText);

  const action = options.getSubcommand() as MemberAction;
  const actor = await authorizeModerator(guild, interaction.user.id, action);
  if (typeof actor === 'string') return reply(actor);
  if (action === 'case') {
    const entry = getCase(db, guild.id, options.getInteger('id', true));
    return reply(entry ? showCase(db, entry) : noCase);
  }
  if (action === 'history') {
    const target = selectTarget(options, action);
    if (typeof target === 'string') return reply(target);
    return reply(
      showHistory(
        db,
        guild.id,
        target.id,
        options.getInteger('before'),
        options.getBoolean('active-warnings') === true,
      ),
    );
  }

  const previous = caseByInteraction(db, guild.id, interaction.id);
  if (previous) return reply(previousReceipt(previous));
  const request = parseMutation(db, guild.id, options, action);
  if (typeof request === 'string') return reply(request);

  const key = `${guild.id}:${request.targetId}`;
  if (inFlight.has(key)) return reply('Another moderation action for this user is still running.');
  inFlight.add(key);
  let receipt: Receipt;
  try {
    receipt = await runMemberWrite(
      { db, guild, actor, interactionId: interaction.id, botId: interaction.client.user.id },
      request,
    );
  } finally {
    inFlight.delete(key);
  }
  if (typeof receipt === 'string') return reply(receipt);

  // Notify only after success is durable and outside the mutation guard.
  const { recipient, notice, caseId, text } = receipt;
  const sent = await sendNotice(recipient, notice, guild.name, caseId);
  return reply(`${text}${sent ? dmSent : unconfirmedDm}`);
}
