-- CreateTable
CREATE TABLE `events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(22) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `booth_name` VARCHAR(100) NOT NULL,
    `starts_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NOT NULL,
    `status` ENUM('DRAFT', 'ACTIVE', 'CLOSED') NOT NULL DEFAULT 'DRAFT',
    `active_marker` TINYINT NULL,
    `registration_enabled` BOOLEAN NOT NULL DEFAULT true,
    `ticket_start_number` INTEGER NOT NULL DEFAULT 1,
    `next_ticket_number` INTEGER NOT NULL DEFAULT 1,
    `next_queue_position` INTEGER NOT NULL DEFAULT 1,
    `average_service_minutes` SMALLINT NOT NULL DEFAULT 5,
    `max_waiting_count` INTEGER NOT NULL DEFAULT 300,
    `allow_reregister_after_complete` BOOLEAN NOT NULL DEFAULT true,
    `allow_reregister_after_cancel` BOOLEAN NOT NULL DEFAULT true,
    `kiosk_reset_seconds` SMALLINT NOT NULL DEFAULT 5,
    `send_cancel_message` BOOLEAN NOT NULL DEFAULT false,
    `max_messages_per_event` INTEGER NOT NULL DEFAULT 3000,
    `max_recalls_per_entry` SMALLINT NOT NULL DEFAULT 3,
    `logo_path` VARCHAR(255) NULL,
    `background_path` VARCHAR(255) NULL,
    `primary_color` CHAR(7) NOT NULL DEFAULT '#1D4ED8',
    `notice_text` VARCHAR(500) NOT NULL DEFAULT '',
    `consent_version` VARCHAR(20) NOT NULL DEFAULT '',
    `consent_text` TEXT NULL,
    `retention_days` SMALLINT NOT NULL DEFAULT 30,
    `closed_at` DATETIME(3) NULL,
    `purged_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `events_public_id_key`(`public_id`),
    UNIQUE INDEX `events_active_marker_key`(`active_marker`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `queue_entries` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `ticket_number` INTEGER NOT NULL,
    `queue_position` INTEGER NOT NULL,
    `phone_encrypted` VARBINARY(128) NULL,
    `phone_key_version` TINYINT NOT NULL DEFAULT 1,
    `phone_hash` BINARY(32) NULL,
    `phone_last4` CHAR(4) NULL,
    `active_dedup_key` BINARY(32) NULL,
    `public_token_hash` BINARY(32) NOT NULL,
    `public_token_encrypted` VARBINARY(128) NULL,
    `client_request_id` CHAR(36) NULL,
    `registration_source` ENUM('KIOSK', 'MOBILE', 'ADMIN') NOT NULL,
    `status` ENUM('WAITING', 'CALLED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'WAITING',
    `call_count` SMALLINT NOT NULL DEFAULT 0,
    `registered_at` DATETIME(3) NOT NULL,
    `called_at` DATETIME(3) NULL,
    `last_called_at` DATETIME(3) NULL,
    `started_at` DATETIME(3) NULL,
    `completed_at` DATETIME(3) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` ENUM('VISITOR', 'NO_SHOW', 'ADMIN', 'EVENT_CLOSED') NULL,
    `cancel_note` VARCHAR(200) NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `uq_token`(`public_token_hash`),
    INDEX `ix_queue`(`event_id`, `status`, `queue_position`),
    INDEX `ix_phone`(`event_id`, `phone_hash`),
    UNIQUE INDEX `uq_ticket`(`event_id`, `ticket_number`),
    UNIQUE INDEX `uq_active_phone`(`event_id`, `active_dedup_key`),
    UNIQUE INDEX `uq_position`(`event_id`, `queue_position`),
    UNIQUE INDEX `uq_request`(`event_id`, `client_request_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `queue_histories` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `queue_entry_id` INTEGER NOT NULL,
    `action` ENUM('REGISTER', 'CALL', 'RECALL', 'START', 'COMPLETE', 'MOVE_TO_END', 'CANCEL', 'PHONE_UPDATE', 'RESEND_LINK') NOT NULL,
    `from_status` ENUM('WAITING', 'CALLED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED') NULL,
    `to_status` ENUM('WAITING', 'CALLED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED') NULL,
    `actor_type` ENUM('VISITOR', 'ADMIN', 'SYSTEM') NOT NULL,
    `admin_user_id` INTEGER NULL,
    `detail` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `queue_histories_queue_entry_id_created_at_idx`(`queue_entry_id`, `created_at`),
    INDEX `queue_histories_event_id_created_at_idx`(`event_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `message_outbox` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `queue_entry_id` INTEGER NOT NULL,
    `message_type` ENUM('REGISTERED', 'CALLED', 'RECALLED', 'CANCELLED') NOT NULL,
    `idempotency_key` VARCHAR(64) NOT NULL,
    `trigger` ENUM('AUTO', 'MANUAL') NOT NULL,
    `requested_by` INTEGER NULL,
    `status` ENUM('PENDING', 'PROCESSING', 'ACCEPTED', 'ALIMTALK_SUCCESS', 'ALIMTALK_FAILED', 'SMS_PENDING', 'SMS_SUCCESS', 'SMS_FAILED', 'UNKNOWN', 'FAILED', 'SKIPPED') NOT NULL DEFAULT 'PENDING',
    `status_rank` TINYINT NOT NULL DEFAULT 0,
    `expect_call_count` SMALLINT NULL,
    `expect_phone_hash` BINARY(32) NULL,
    `channel` ENUM('ALIMTALK', 'SMS', 'LMS') NOT NULL DEFAULT 'ALIMTALK',
    `fallback_mode` ENUM('PROVIDER', 'SELF', 'NONE') NOT NULL DEFAULT 'NONE',
    `provider` VARCHAR(30) NOT NULL,
    `provider_message_id` VARCHAR(100) NULL,
    `provider_fallback_id` VARCHAR(100) NULL,
    `attempt_count` SMALLINT NOT NULL DEFAULT 0,
    `next_attempt_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `locked_by` VARCHAR(64) NULL,
    `lease_until` DATETIME(3) NULL,
    `request_sent_at` DATETIME(3) NULL,
    `last_error_code` VARCHAR(64) NULL,
    `needs_review` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `finalized_at` DATETIME(3) NULL,

    UNIQUE INDEX `message_outbox_idempotency_key_key`(`idempotency_key`),
    INDEX `message_outbox_status_next_attempt_at_idx`(`status`, `next_attempt_at`),
    INDEX `message_outbox_event_id_created_at_idx`(`event_id`, `created_at`),
    INDEX `message_outbox_queue_entry_id_idx`(`queue_entry_id`),
    INDEX `message_outbox_provider_provider_message_id_idx`(`provider`, `provider_message_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `message_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `outbox_id` INTEGER NULL,
    `provider` VARCHAR(30) NOT NULL,
    `kind` ENUM('REQUEST', 'RESPONSE', 'WEBHOOK', 'POLL', 'INTERNAL') NOT NULL,
    `channel` ENUM('ALIMTALK', 'SMS', 'LMS') NULL,
    `provider_status_code` VARCHAR(64) NULL,
    `mapped_status` ENUM('PENDING', 'PROCESSING', 'ACCEPTED', 'ALIMTALK_SUCCESS', 'ALIMTALK_FAILED', 'SMS_PENDING', 'SMS_SUCCESS', 'SMS_FAILED', 'UNKNOWN', 'FAILED', 'SKIPPED') NULL,
    `webhook_event_id` VARCHAR(128) NULL,
    `payload_masked` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `message_logs_outbox_id_created_at_idx`(`outbox_id`, `created_at`),
    UNIQUE INDEX `uq_webhook_event`(`provider`, `webhook_event_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `message_templates` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `message_type` ENUM('REGISTERED', 'CALLED', 'RECALLED', 'CANCELLED') NOT NULL,
    `provider` VARCHAR(30) NOT NULL,
    `alimtalk_template_code` VARCHAR(100) NULL,
    `alimtalk_body_approved` TEXT NULL,
    `variable_mapping` JSON NULL,
    `buttons` JSON NULL,
    `sms_text` TEXT NOT NULL,
    `is_enabled` BOOLEAN NOT NULL DEFAULT true,
    `updated_by` INTEGER NULL,
    `updated_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `message_templates_event_id_message_type_provider_key`(`event_id`, `message_type`, `provider`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `admin_users` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `username` VARCHAR(50) NOT NULL,
    `display_name` VARCHAR(50) NOT NULL,
    `password_hash` VARCHAR(255) NOT NULL,
    `role` ENUM('SUPER_ADMIN', 'OPERATOR') NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `failed_login_count` SMALLINT NOT NULL DEFAULT 0,
    `locked_until` DATETIME(3) NULL,
    `last_login_at` DATETIME(3) NULL,
    `password_changed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `admin_users_username_key`(`username`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `admin_sessions` (
    `id` CHAR(64) NOT NULL,
    `admin_user_id` INTEGER NULL,
    `data` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `idle_expires_at` DATETIME(3) NOT NULL,
    `absolute_expires_at` DATETIME(3) NOT NULL,
    `ip_hash` CHAR(64) NULL,
    `user_agent` VARCHAR(255) NULL,

    INDEX `admin_sessions_admin_user_id_idx`(`admin_user_id`),
    INDEX `admin_sessions_idle_expires_at_idx`(`idle_expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `consent_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `event_id` INTEGER NOT NULL,
    `queue_entry_id` INTEGER NOT NULL,
    `consent_version` VARCHAR(20) NOT NULL,
    `consent_text_sha256` CHAR(64) NOT NULL,
    `registration_source` ENUM('KIOSK', 'MOBILE', 'ADMIN') NOT NULL,
    `agreed_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `consent_logs_queue_entry_id_key`(`queue_entry_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `admin_user_id` INTEGER NULL,
    `action` VARCHAR(50) NOT NULL,
    `target_type` VARCHAR(50) NULL,
    `target_id` VARCHAR(64) NULL,
    `detail` JSON NULL,
    `ip_hash` CHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `audit_logs_created_at_idx`(`created_at`),
    INDEX `audit_logs_admin_user_id_created_at_idx`(`admin_user_id`, `created_at`),
    INDEX `audit_logs_action_created_at_idx`(`action`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `system_settings` (
    `key` VARCHAR(100) NOT NULL,
    `value` JSON NOT NULL,
    `updated_by` INTEGER NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `queue_entries` ADD CONSTRAINT `queue_entries_event_id_fkey` FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `queue_histories` ADD CONSTRAINT `queue_histories_event_id_fkey` FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `queue_histories` ADD CONSTRAINT `queue_histories_queue_entry_id_fkey` FOREIGN KEY (`queue_entry_id`) REFERENCES `queue_entries`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `queue_histories` ADD CONSTRAINT `queue_histories_admin_user_id_fkey` FOREIGN KEY (`admin_user_id`) REFERENCES `admin_users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_outbox` ADD CONSTRAINT `message_outbox_event_id_fkey` FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_outbox` ADD CONSTRAINT `message_outbox_queue_entry_id_fkey` FOREIGN KEY (`queue_entry_id`) REFERENCES `queue_entries`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_outbox` ADD CONSTRAINT `message_outbox_requested_by_fkey` FOREIGN KEY (`requested_by`) REFERENCES `admin_users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_logs` ADD CONSTRAINT `message_logs_outbox_id_fkey` FOREIGN KEY (`outbox_id`) REFERENCES `message_outbox`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_templates` ADD CONSTRAINT `message_templates_event_id_fkey` FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `message_templates` ADD CONSTRAINT `message_templates_updated_by_fkey` FOREIGN KEY (`updated_by`) REFERENCES `admin_users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `admin_sessions` ADD CONSTRAINT `admin_sessions_admin_user_id_fkey` FOREIGN KEY (`admin_user_id`) REFERENCES `admin_users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consent_logs` ADD CONSTRAINT `consent_logs_event_id_fkey` FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consent_logs` ADD CONSTRAINT `consent_logs_queue_entry_id_fkey` FOREIGN KEY (`queue_entry_id`) REFERENCES `queue_entries`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_admin_user_id_fkey` FOREIGN KEY (`admin_user_id`) REFERENCES `admin_users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
