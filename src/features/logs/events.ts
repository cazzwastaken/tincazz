import type {
  AutoRoleTarget,
  GateAgeAction,
  GiveawayKind,
  HoneypotRotation,
} from '../../db/schema.js';
import type { NukeReport } from '../antinuke/report.js';
import type { RestoreResult } from '../antinuke/restore.js';
import type { AntinukeSettings } from '../antinuke/store.js';
import type { AdminAction } from '../economy/admin.js';
import type { GiveawaySettingsChange } from '../giveaways/settings.js';
import type { CaseEdit } from '../moderation/case-edits.js';
import type { ModerationCase } from '../moderation/cases.js';
import type { EscalationRule, EscalationSkip } from '../moderation/escalation-rules.js';
import type { MessageLogFile } from '../moderation/message-attachments.js';
import type { RolePanelChange } from '../role-panels/log-text.js';
import type { RoleTarget } from '../roles/config.js';
import type { MessageLogsMode, ModerationDmDefaults } from '../settings/store.js';
import type { TicketConfigChange } from '../tickets/log-text.js';
import type { LogKind } from './config.js';

interface MessageLogEvidence {
  files?: MessageLogFile[];
  missing?: string[];
}

export type EconomyEvent =
  | {
      type: 'admin_adjust';
      actorId: string;
      userId: string;
      action: AdminAction;
      amount: number;
      reason: string;
      balance: number;
    }
  | {
      type: 'jackpot';
      userId: string;
      bet: number;
      payout: number;
      potWon: number;
      roleAssigned: boolean;
    }
  /** A role bought or renewed in the shop, once the member has it. */
  | {
      type: 'shop_role_bought';
      userId: string;
      roleId: string;
      price: number;
      purchaseId: number;
      renewed: boolean;
      /** When it is taken back; absent: never. */
      expiresAt?: number;
    }
  /** A role purchase paid back because the member did not get the role. */
  | {
      type: 'shop_role_refunded';
      userId: string;
      roleId: string;
      price: number;
      purchaseId: number;
      cause: 'refused' | 'absent' | 'role-deleted';
    }
  | { type: 'member_departed'; userId: string; balance: number; purgeAt: number }
  | { type: 'member_restored'; userId: string; balance: number }
  | {
      type: 'reconcile_summary';
      departed: number;
      restored: number;
      purged: string[];
      coinsRemoved: number;
    }
  /** A giveaway's coin prize, minted for each winner in the draw's transaction. */
  | {
      type: 'giveaway_payout';
      giveawayId: number;
      prize: string;
      coinsEach: number;
      /** Paid winners (at most 25). */
      winners: string[];
      /** `coinsEach` times the winners paid. */
      total: number;
    };

/** What every giveaway log card names: the server's giveaway number, its prize and channel. */
export interface GiveawayLogFacts {
  giveawayId: number;
  /** As the host typed it; the card escapes it. */
  prize: string;
  channelId: string;
}

/** A field `/giveaway edit` can change. */
export type GiveawayEditField = 'prize' | 'description' | 'winnerCount' | 'endsAt' | 'repeat';

export type GiveawayModEvent = GiveawayLogFacts &
  (
    | {
        type: 'giveaway_created';
        actorId: string;
        kind: GiveawayKind;
        winnerCount: number;
        endsAt: number;
        /** When a scheduled giveaway posts; null when it posts right away. */
        startsAt: number | null;
        /** Coins per winner, or null for a giveaway without a coin prize. */
        coinPrize: number | null;
        repeatEveryMs: number | null;
        sponsorId: string | null;
      }
    | {
        /**
         * Staff ended it early (`actorId` set, no `winners` yet: the draw follows), or the draw ran
         * (`actorId` null, `winners` set): on its timer or after an early end.
         */
        type: 'giveaway_ended';
        actorId: string | null;
        winnerCount: number;
        /** The drawn winners (at most 25); absent for the early-end notice. */
        winners?: string[];
        entryCount?: number;
        coinPrize: number | null;
        /** The draw's pool fingerprint. */
        poolHash?: string | null;
        /** Deleted required roles that left nobody able to qualify. */
        missingRoleIds?: string[];
      }
    | {
        /** `/giveaway reroll` (`actorId` set) or a claim window running out (`actorId` null). */
        type: 'giveaway_rerolled';
        actorId: string | null;
        /** The winners taken off (at most 25). */
        replaced: string[];
        /** The new winners (at most 25); fewer than `replaced` when the pool ran out. */
        winners: string[];
        round: number;
        poolHash?: string | null;
      }
    | {
        /** Staff removed an entrant, or barred someone who had not entered (`wasEntered` false). */
        type: 'giveaway_entrant_removed';
        actorId: string;
        userId: string;
        wasEntered: boolean;
      }
    | {
        /** Staff cancelled it (`actorId` set), or the bot had to (`actorId` null, with a reason). */
        type: 'giveaway_cancelled';
        actorId: string | null;
        reason?: string;
      }
    | {
        type: 'giveaway_edited';
        actorId: string;
        fields: GiveawayEditField[];
        /** The prize before, when `fields` has `prize`. */
        previousPrize?: string;
        /** The values after the edit. */
        winnerCount: number;
        endsAt: number;
        repeatEveryMs: number | null;
      }
  );

export type ConfigEvent =
  | { type: 'tickets_changed'; actorId: string; change: TicketConfigChange }
  | { type: 'role_panels_changed'; actorId: string; change: RolePanelChange }
  | { type: 'giveaway_settings_changed'; actorId: string; change: GiveawaySettingsChange }
  | {
      type: 'antinuke_enabled';
      actorId: string;
      settings: AntinukeSettings;
      /** The settings before, when it was already on. */
      previous?: AntinukeSettings;
    }
  | { type: 'antinuke_disabled'; actorId: string }
  | { type: 'antinuke_trusted' | 'antinuke_untrusted'; actorId: string; userId: string }
  | {
      type: 'autorole_added' | 'autorole_removed';
      actorId: string;
      roleId: string;
      target: AutoRoleTarget;
    }
  | {
      type: 'log_channel_set';
      actorId: string;
      kind: LogKind;
      fromChannelId?: string;
      toChannelId: string;
    }
  | { type: 'log_channel_cleared'; actorId: string; kind: LogKind; fromChannelId: string }
  | {
      type: 'message_logs_mode_changed';
      actorId: string;
      from: MessageLogsMode;
      to: MessageLogsMode;
    }
  | { type: 'join_logs_toggled'; actorId: string; enabled: boolean }
  | { type: 'jackpot_role_set'; actorId: string; roleId: string; previousRoleId?: string }
  | { type: 'jackpot_role_cleared'; actorId: string; roleId: string }
  /** The server's prefix for prefix commands; `previous` is absent when it was the default. */
  | {
      type: 'prefix_set';
      actorId: string;
      prefix: string;
      previous?: string;
      defaultPrefix: string;
    }
  | { type: 'prefix_cleared'; actorId: string; previous: string; defaultPrefix: string }
  | { type: 'game_channel_allowed' | 'game_channel_removed'; actorId: string; channelId: string }
  | { type: 'game_channels_reset'; actorId: string }
  | { type: 'ai_chat_toggled'; actorId: string; enabled: boolean }
  | { type: 'ai_chat_context_toggled'; actorId: string; enabled: boolean }
  | { type: 'ai_chat_server_info_toggled'; actorId: string; enabled: boolean }
  /** The role whose members AI chat answers in every channel. */
  | { type: 'ai_chat_bypass_role_set'; actorId: string; roleId: string; previousRoleId?: string }
  | { type: 'ai_chat_bypass_role_cleared'; actorId: string; roleId: string }
  /** The server's own AI chat instructions changed; the text is never logged, only its length (0 = cleared). */
  | { type: 'ai_chat_prompt_changed'; actorId: string; length: number }
  | {
      type: 'ai_chat_channel_added' | 'ai_chat_channel_removed';
      actorId: string;
      channelId: string;
    }
  | {
      type: 'setting_auto_cleared';
      setting:
        | 'autorole'
        | 'always_role'
        | 'jackpot_role'
        | 'shop_role'
        | 'log_channel'
        | 'honeypot'
        | 'game_channel'
        | 'ticket_panel'
        | 'ticket_transcripts'
        | 'ticket_parent'
        | 'ticket_staff_role'
        | 'role_panel'
        | 'role_panel_role'
        | 'ai_chat_channel'
        | 'ai_chat_bypass_role'
        | 'hall_of_fame'
        | 'hall_allowed'
        | 'appeals_ping_role'
        | 'join_gate'
        | 'appeals'
        | 'giveaway_manager_role'
        | 'giveaway_ping_role'
        | 'giveaway_blocked_role';
      id: string;
      detail: string;
    }
  | {
      type: 'gate_set';
      actorId: string;
      channelId: string;
      roleId: string;
      previous?: { channelId: string; roleId?: string };
    }
  | {
      type: 'gate_age';
      actorId: string;
      from: { minAgeDays: number; ageAction: GateAgeAction };
      to: { minAgeDays: number; ageAction: GateAgeAction };
    }
  | {
      type: 'gate_cleared';
      actorId: string;
      channelId?: string;
      roleId?: string;
      minAgeDays: number;
    }
  | {
      type: 'appeals_set';
      actorId: string;
      channelId: string;
      previousChannelId?: string;
      /** The role each new appeal pings. */
      pingRoleId?: string;
    }
  /** `open` appeals stay where they are and can still be decided. */
  | { type: 'appeals_cleared'; actorId: string; channelId: string; open: number }
  /** A banned user's appeal couldn't get through for a reason staff must fix: once per problem. */
  | { type: 'appeals_blocked'; problem: string }
  | { type: 'honeypot_set'; actorId: string; fromChannelId?: string; toChannelId: string }
  | { type: 'honeypot_cleared'; actorId: string; fromChannelId: string }
  /** Staff renamed the honeypot channel through Tincazz; scheduled renames stay quiet. */
  | { type: 'honeypot_renamed'; actorId: string; channelId: string; from: string; to: string }
  | { type: 'honeypot_rotation_set'; actorId: string; from: HoneypotRotation; to: HoneypotRotation }
  /** A scheduled rename the bot couldn't make; one per episode. */
  | { type: 'honeypot_rotation_blocked'; channelId: string; reason: string }
  | {
      type: 'hall_set';
      actorId: string;
      fromChannelId?: string;
      toChannelId: string;
      threshold: number;
    }
  | { type: 'hall_cleared'; actorId: string; fromChannelId: string }
  | { type: 'hall_threshold'; actorId: string; from: number; to: number }
  | { type: 'hall_allowed_added' | 'hall_allowed_removed'; actorId: string; channelId: string }
  | {
      type: 'shop_role_set';
      actorId: string;
      roleId: string;
      price: number;
      durationMs: number | null;
      previous?: { price: number; durationMs: number | null };
    }
  | { type: 'shop_role_removed'; actorId: string; roleId: string }
  /** Timed shop roles that can't be taken back; once per blocked episode of the role. */
  | { type: 'shop_role_expiry_blocked'; roleId: string; waiting: number; reason: string }
  | { type: 'alwaysrole_added' | 'alwaysrole_removed'; actorId: string; roleId: string }
  | {
      type: 'moderation_dm_changed';
      actorId: string;
      from: ModerationDmDefaults;
      to: ModerationDmDefaults;
    }
  | {
      type: 'escalation_rule_set';
      actorId: string;
      rule: EscalationRule;
      /** The rule it replaced at the same warning count. */
      previous?: EscalationRule;
    }
  | { type: 'escalation_rule_removed'; actorId: string; rule: EscalationRule }
  // Alerts about a setting the bot can't carry out, for an admin to fix.
  | { type: 'autorole_failed'; userId: string; failures: { roleId: string; reason: string }[] }
  | { type: 'alwaysrole_failed'; userId: string; failures: { roleId: string; reason: string }[] }
  | { type: 'alwaysrole_restore_stopped'; userId: string; roleId: string }
  | {
      type: 'hall_blocked';
      guildId: string;
      channelId: string;
      messageId: string;
      reasons: string[];
    }
  /** People are reacting but the server has a hall channel and no allowed source channel. */
  | { type: 'hall_no_allowed_channels'; guildId: string; hallChannelId: string };

/** Extra facts a case card shows for some actions. */
export type CaseDetail =
  | { kind: 'ban-deletion'; hours: number }
  /** A ban case for a user already banned: only the expiry changed, and no ban was sent. */
  | { kind: 'ban-expiry'; change: 'set' }
  | { kind: 'ban-expiry'; change: 'replaced' | 'removed'; from: number }
  | {
      kind: 'purge';
      /** How many of the newest messages were looked at. */
      checked: number;
      /** Single deletes have a known count; bulk or unconfirmed writes only have submitted IDs. */
      counted: 'submitted' | 'deleted';
      count: number;
      authorId?: string;
    }
  | { kind: 'slowmode'; seconds: number }
  | {
      kind: 'lock';
      /** Roles and members whose own allow overwrite still lets them post. */
      bypassRoles: number;
      bypassMembers: number;
      inCategory: boolean;
    }
  | { kind: 'unlock'; alreadyRestored: boolean; inCategory: boolean }
  /** Applied by a warning escalation rule; `warnings` is unknown for a case recovered at startup. */
  | { kind: 'escalation'; warnings?: number }
  /** A kick by the join gate of an account younger than its minimum age. */
  | { kind: 'join-gate'; minAgeDays: number; accountCreatedAt: number }
  /** An unban from an accepted appeal of a ban case. */
  | { kind: 'appeal'; banCaseId: number };

/** Why a case card is not a plain record of a confirmed action. */
export type CaseOutcome =
  /** Discord did not confirm the result. */
  | { kind: 'unconfirmed' }
  /** Still pending at startup: a restart (or a failed save) cut it off. */
  | { kind: 'restarted' }
  /** Discord answered, but the result could not be saved locally. */
  | { kind: 'unsaved'; status: 'applied' | 'failed' | 'unknown' }
  /** No action was sent after the case was reserved. */
  | { kind: 'skipped'; reason: string }
  /** Discord refused an automatic action; `not-banned` means there was nothing left to lift. */
  | { kind: 'refused'; why: 'not-banned' | 'denied' };

export type AutoModActionFacts =
  | { kind: 'block-message' }
  | { kind: 'alert' }
  | { kind: 'timeout'; seconds: number | null }
  | { kind: 'block-interaction' };

/** What helps diagnose a failed answer. Never message text, a key or a response body. */
export interface AiChatDetail {
  /** Model calls made for the question (a retry makes 2). */
  attempts: number;
  /** Questions being answered at once, this one included. */
  inflight: number;
  model: string;
  /** Web results were put in front of the question. */
  searched: boolean;
  elapsedMs?: number;
  finishReason?: string;
  /** A short error code from the provider's error body. */
  code?: string;
  /** The provider's request ID, to look the call up in its dashboard. */
  requestId?: string;
  retryAfter?: string;
  promptTokens?: number;
  completionTokens?: number;
  /** Characters returned before reasoning was stripped (0 = nothing at all). */
  contentChars?: number;
}

export type AiChatFailure = (
  | { kind: 'http'; status: number }
  | { kind: 'network' | 'timeout' | 'empty' | 'invalid' | 'reply_failed' | 'out_of_budget' }
) & { detail?: AiChatDetail };

export type AuditAction = 'kick' | 'ban' | 'unban' | 'timeout' | 'timeout-changed' | 'untimeout';

export type ModEvent =
  | GiveawayModEvent
  | {
      type: 'reminder_created';
      userId: string;
      reminderId: number;
      channelId: string;
      dueAt: number;
      intervalMs: number | null;
      via: 'slash' | 'prefix' | 'menu';
      sourceUrl: string | null;
      text: string;
    }
  | { type: 'antinuke'; report: NukeReport }
  | { type: 'antinuke_protection'; title: string; lines: string[] }
  | ({ type: 'antinuke_restored'; actorId: string; userId: string } & RestoreResult)
  | {
      type: 'case';
      entry: ModerationCase;
      /** Taken by the bot itself, not on a moderator's command. */
      automatic?: boolean;
      detail?: CaseDetail;
      outcome?: CaseOutcome;
    }
  /** Staff corrected a case's reason. The card never shows a note's text, old or new. */
  | { type: 'case_edited'; entry: ModerationCase; edit: CaseEdit; previous: string }
  /** The join and leave log (`moderation/join-log.ts`). */
  | {
      type: 'member_joined';
      userId: string;
      bot: boolean;
      accountCreatedAt: number;
      /** Whether the account is young enough to point out. */
      isNew: boolean;
      /** Cases about them from before this join. */
      cases: number;
    }
  | {
      type: 'member_left';
      userId: string;
      bot: boolean;
      /** null: not known, since the bot had not seen this member. */
      joinedAt: number | null;
      leftAt: number;
    }
  /** Joins and leaves past the per-window cards, summarised at the end of the burst. */
  | {
      type: 'member_burst';
      /** The first few of each, to name on the card. */
      joined: string[];
      joinedCount: number;
      left: string[];
      leftCount: number;
      bots: number;
      newAccounts: number;
      withCases: number;
    }
  | { type: 'cases_unconfirmed'; ids: number[]; count: number }
  /** Join gate kicks past the per-window case cards, summarised at the end of the burst. */
  | {
      type: 'gate_kicks';
      kicked: number;
      /** The first few kicked, to name on the card. */
      userIds: string[];
      failed: number;
      notKicked: number;
      minAgeDays: number;
    }
  /**
   * A decision on a ban appeal that made no case: a denial, or an acceptance when the ban was
   * already lifted. An accepted appeal that unbans shows on the unban's case card instead.
   */
  | {
      type: 'appeal_decided';
      decision: 'accepted' | 'denied';
      userId: string;
      actorId: string;
      banCaseId: number;
      /** Whether the user got the DM with the decision. */
      notified: boolean;
      /** A denial's reason, as staff typed it. */
      reason?: string;
    }
  /** A warning reached an escalation rule, but the rule could not apply. The warning stands. */
  | ({
      type: 'escalation_skipped';
      userId: string;
      actorId: string;
      warningCaseId: number;
      warnings: number;
      rule: EscalationRule;
    } & EscalationSkip)
  /**
   * A timed ban left in place: Discord now holds a different ban for the user (`replaced`), or
   * there wasn't enough evidence to tell whether it was replaced (`unverifiable`).
   */
  | { type: 'temp_ban_kept'; userId: string; caseId: number; why: 'replaced' | 'unverifiable' }
  /** Discord refused to show bans (Ban Members is missing), so timed bans wait. Once per episode. */
  | { type: 'temp_ban_blocked'; waiting: number; retryAt: number }
  /** `/raid ban`: one card for the whole list. Each user has their own case, without a card. */
  | {
      type: 'mass_ban';
      actorId: string;
      firstCaseId: number;
      lastCaseId: number;
      reason: string;
      deleteHours: number;
      banned: string[];
      /** Refused by Discord, or never sent. */
      failed: string[];
      /** Discord's answer was lost. */
      unknown: string[];
      /** False when the outcome could not be saved on the cases. */
      saved: boolean;
    }
  /** `/raid pause` (`until` set) or `/raid resume`. Discord's audit log only names the bot. */
  | { type: 'raid_pause'; actorId: string; invites: boolean; dms: boolean; until?: number }
  | {
      type: 'audit_action';
      action: AuditAction;
      actorId: string;
      targetId: string;
      auditId: string;
      until?: number;
    }
  | {
      type: 'automod';
      ruleId: string;
      /** Undefined when the rule could not be fetched. */
      ruleName?: string;
      userId: string;
      channelId: string;
      actions: AutoModActionFacts[];
    }
  | ({
      type: 'message_deleted';
      guildId: string;
      channelId: string;
      messageId: string;
      /** Undefined when the message was not cached. */
      authorId?: string;
      /** The staff member Discord's audit log names, when they did not delete their own message. */
      deleterId?: string;
      /** A safe, clipped excerpt, only in content mode. */
      text?: string;
    } & MessageLogEvidence)
  | ({
      type: 'message_edited';
      guildId: string;
      channelId: string;
      messageId: string;
      authorId: string;
      /** Safe, clipped excerpts, only in content mode. */
      before?: string;
      after?: string;
      removed?: string[];
      added?: string[];
    } & MessageLogEvidence)
  | ({ type: 'messages_bulk_deleted'; channelId: string; count: number } & MessageLogEvidence)
  | {
      type: 'honeypot_kick';
      userId: string;
      channelId: string;
      createdAt: number;
      joinedAt?: number;
      dmSent: boolean;
      unbanFailed: boolean;
      /** The member posted through this app (a command or button reply), not by themselves. */
      viaApp?: { appId: string; appMessageDeleted: boolean };
    }
  | {
      type: 'honeypot_failed';
      userId: string;
      channelId: string;
      reason: string;
      messageDeleted: boolean;
    }
  | {
      type: 'role_run_finished';
      actorId?: string;
      action: 'add' | 'remove';
      roleId: string;
      target: RoleTarget;
      retro: boolean;
      changed: number;
      skipped: number;
      failed: number;
      stopped?: string;
    }
  | {
      type: 'role_member_changed';
      actorId: string;
      userId: string;
      action: 'add' | 'remove';
      roleId: string;
    }
  | { type: 'alwaysrole_restored'; userId: string; roleIds: string[] }
  | { type: 'alwaysrole_swept'; changed: number; failed: number }
  /** An @-mention got no answer because something went wrong. Once per server and reason per window. */
  | { type: 'ai_chat_failed'; userId: string; channelId: string; reason: AiChatFailure };
