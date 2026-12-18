import type { TicketMode } from '../../db/schema.js';
import { staffText } from '../moderation/staff-text.js';

/** A `/tickets` change, logged as one `tickets_changed` config event. */
export type TicketConfigChange =
  | { kind: 'setup'; channelId: string; staffRoleId: string; mode: TicketMode }
  | { kind: 'panel_created'; title: string; channelId: string }
  | { kind: 'panel_edited'; title: string; channelId: string; previousChannelId?: string }
  | { kind: 'panel_deleted'; title: string; channelId: string }
  | { kind: 'category_added'; label: string; mode: TicketMode; staffRoleId: string }
  | { kind: 'category_edited'; label: string }
  | { kind: 'category_removed'; label: string }
  | { kind: 'staff_role_added' | 'staff_role_removed'; label: string; roleId: string }
  | { kind: 'question_added' | 'question_removed'; label: string; question: string }
  | { kind: 'transcripts'; channelId?: string; previousChannelId?: string }
  | { kind: 'limit'; maxOpen: number }
  | { kind: 'autoclose'; hours?: number };

export const ticketModeText = {
  thread: 'private threads',
  channel: 'private channels',
} as const satisfies Record<TicketMode, string>;

const bold = (text: string) => `**${staffText(text)}**`;

/** A ticket config change's log card title and lines; `actor` is the mention that starts them. */
export function ticketChangeText(
  change: TicketConfigChange,
  actor: string,
): { title: string; lines: string[] } {
  switch (change.kind) {
    case 'setup':
      return {
        title: 'Tickets set up',
        lines: [
          `${actor} set up tickets in <#${change.channelId}>: they open as ${ticketModeText[change.mode]}, handled by <@&${change.staffRoleId}>`,
        ],
      };
    case 'panel_created':
      return {
        title: 'Ticket panel created',
        lines: [
          `${actor} created the ticket panel ${bold(change.title)} in <#${change.channelId}>`,
        ],
      };
    case 'panel_edited':
      return {
        title: 'Ticket panel edited',
        lines: [
          `${actor} edited the ticket panel ${bold(change.title)}`,
          ...(change.previousChannelId
            ? [`Moved from <#${change.previousChannelId}> to <#${change.channelId}>`]
            : []),
        ],
      };
    case 'panel_deleted':
      return {
        title: 'Ticket panel deleted',
        lines: [
          `${actor} deleted the ticket panel ${bold(change.title)} in <#${change.channelId}> with its ticket types`,
          'Open tickets stay open.',
        ],
      };
    case 'category_added':
      return {
        title: 'Ticket type added',
        lines: [
          `${actor} added the ticket type ${bold(change.label)}: ${ticketModeText[change.mode]}, handled by <@&${change.staffRoleId}>`,
        ],
      };
    case 'category_edited':
      return {
        title: 'Ticket type edited',
        lines: [`${actor} edited the ticket type ${bold(change.label)}`],
      };
    case 'category_removed':
      return {
        title: 'Ticket type removed',
        lines: [
          `${actor} removed the ticket type ${bold(change.label)}`,
          'Open tickets stay open.',
        ],
      };
    case 'staff_role_added':
      return {
        title: 'Ticket staff added',
        lines: [`${actor} made <@&${change.roleId}> staff of ${bold(change.label)} tickets`],
      };
    case 'staff_role_removed':
      return {
        title: 'Ticket staff removed',
        lines: [`${actor} took <@&${change.roleId}> off ${bold(change.label)} tickets`],
      };
    case 'question_added':
      return {
        title: 'Ticket question added',
        lines: [`${actor} added ${bold(change.question)} to the ${bold(change.label)} form`],
      };
    case 'question_removed':
      return {
        title: 'Ticket question removed',
        lines: [`${actor} removed ${bold(change.question)} from the ${bold(change.label)} form`],
      };
    case 'transcripts':
      return change.channelId
        ? {
            title: 'Ticket transcripts on',
            lines: [
              `${actor} set ticket transcripts to go to <#${change.channelId}>`,
              ...(change.previousChannelId ? [`Previously <#${change.previousChannelId}>`] : []),
            ],
          }
        : {
            title: 'Ticket transcripts off',
            lines: [
              `${actor} turned ticket transcripts off${change.previousChannelId ? ` (was <#${change.previousChannelId}>)` : ''}`,
            ],
          };
    case 'limit':
      return {
        title: 'Ticket limit set',
        lines: [`${actor} set how many tickets one member may have open to ${change.maxOpen}`],
      };
    case 'autoclose':
      return change.hours
        ? {
            title: 'Ticket auto-close on',
            lines: [
              `${actor} set open tickets to close after ${change.hours} hour${change.hours === 1 ? '' : 's'} without a message`,
            ],
          }
        : {
            title: 'Ticket auto-close off',
            lines: [`${actor} turned ticket auto-close off`],
          };
  }
}
