# Moderation live test checklist

Use a private server, a separate Discord application, and disposable accounts, channels and roles.
Enable **Message Content** and **Server Members** intents. Set `DEV_GUILD_ID` so slash commands
register in the test server. Do not run destructive drills against production members or channels.

- [ ] **Setup and access.** Open `/setup` as a member without Manage Server, then as an admin.
      Walk through the card. Set all routes to a staff-only channel and then set distinct routes.
      Change message logging modes. Reopen the card and compare its state with `/settings show`.
      Remove a bot permission and check that the card names what it blocks. Revoke the caller's Manage
      Server with the card open and verify that its next action cannot make a change.
- [ ] **Cases and logs.** Try warning, timeout, reversal and lock/unlock with real roles. Check
      that staff cannot act on a peer or superior. Open `/case`, both directions of `/history`
      and the **Mod history** user menu. Repeat those checks with `?case` and `?history`: the card
      should arrive by DM and no note or history text should appear in the channel. Try both purge buttons and repeat a confirmation; only one
      case and one delete request should result. Revoke Manage Messages before confirming another
      purge and verify that no messages are deleted. Move the mod log to a wider channel with
      test-only data, and verify that restricted message and AutoMod events are not copied there.
- [ ] **Ban wipe and AutoMod.** Ban with `delete-hours` using cached and uncached messages. Compare
      Discord's audit and delete events to the mod log: check for duplicate bot-generated cards and
      confirm a later unrelated deletion is logged normally. Trigger a real AutoMod timeout. Compare
      the audit entry type and delivery order to the AutoMod execution event. If both signals create
      cards for the same timeout, record the order before relying on the logs. Discord documents
      [45 days of audit retention](https://discord.com/developers/docs/resources/audit-log), not a
      guarantee that gateway events arrive in the same order.
- [ ] **Timed bans and escalation.** Compare the ban reason returned by Discord with the audit
      reason sent by Tincazz, including a reason with punctuation or emoji. Restart before expiry and
      verify one unban. Lift and replace a separate ban outside Tincazz; the original expiry must not
      lift the replacement. Temporarily remove View Audit Log or Ban Members and check status and log
      feedback. Trigger a warning rule at its exact threshold; check hierarchy refusal, one combined
      DM and that warning reversal changes the active count.
- [ ] **Join gate and appeals.** Test accounts above and below the minimum age, both `block` and
      `kick`, and Membership Screening. Move or delete the Verify panel, and add a forbidden permission
      to the verification role. Only the current panel should grant a safe role. Check a real ban DM:
      open and submit its appeal, deny with and without a reason, and accept a separate appeal. Test
      lost staff permissions, another user's attempt, and a replacement ban. Delete the appeal card
      and exercise recovery before deciding. Verify that the gate refuses a channel with appeal
      cards even after moving the appeals destination. Decision details must not go to a channel
      newly opened to `@everyone`.
- [ ] **Anti-nuke.** Drill in `mode:alert` first, then in `quarantine`. Check that trusted users and
      bots still trigger alerts but are not quarantined. Test role restore, regrant a held-back role,
      and separately reduce the bot's hierarchy or permissions. Inspect the mod log, status and owner
      DM. Remove the bot from the test guild to check the best-effort departure DM. A Discord outage
      must not be reported as removal. At the default **5 actions in 60 seconds**, a non-owner admin
      responding to a raid can also be quarantined. Check role-removal rate limits during the drill.
- [ ] **Dyno import.** Use a private Dyno log with test cases in the actual embed format. Preview
      and compare the count to the messages, then save and rerun the same batch. Confirm no duplicates,
      DMs, bans, appeal buttons, active warnings or timers result. Check case and history visibility
      with and without read access to the source. Review unrecognised formats before removing Dyno.

[Return to the moderation handover guide](moderation.md#replacing-a-moderation-bot).
