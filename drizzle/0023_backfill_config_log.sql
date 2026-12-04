-- Servers that set a mod log before the config route existed keep getting settings changes there.
-- This runs once, at upgrade; at run time there is still no fallback between routes.
UPDATE `guild_settings` SET `config_log_channel_id` = `mod_log_channel_id` WHERE `config_log_channel_id` IS NULL AND `mod_log_channel_id` IS NOT NULL;
