-- Initial schema. Applied once by src/server/migrate.ts, which records it in
-- schema_migrations. Never edit an applied migration: add 002_*.sql instead.
--
-- Read directly by Postfix (services/postfix/sql/*.cf) and Dovecot
-- (services/dovecot/sql.conf.ext): renaming a column here means updating
-- those queries too.

CREATE TABLE domains (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(253) NOT NULL UNIQUE,
  max_mailboxes INT NULL,
  max_aliases_per_mailbox INT NULL,
  quota_mb INT NULL,
  -- Public half only. The private key lives in the dkim volume
  -- (DKIM_DIR/<domain>.<selector>.key), readable by rspamd, never the DB.
  dkim_selector VARCHAR(63) NULL,
  dkim_public_key TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE mailboxes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  domain_id INT NOT NULL,
  email VARCHAR(320) NOT NULL UNIQUE,
  -- Dovecot scheme-prefixed hash, e.g. {BLF-CRYPT}$2b$12$...
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('user', 'domain_admin', 'super_admin') NOT NULL DEFAULT 'user',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  -- NULL = use the domain's quota_mb, then DEFAULT_MAILBOX_QUOTA_MB.
  quota_mb INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_mailboxes_domain FOREIGN KEY (domain_id)
    REFERENCES domains(id) ON DELETE CASCADE
);

CREATE TABLE aliases (
  id INT AUTO_INCREMENT PRIMARY KEY,
  domain_id INT NOT NULL,
  -- Owner: the mailbox the alias delivers to. Deleting it deletes the alias.
  mailbox_id INT NOT NULL,
  source VARCHAR(320) NOT NULL UNIQUE,
  destination VARCHAR(320) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_aliases_domain FOREIGN KEY (domain_id)
    REFERENCES domains(id) ON DELETE CASCADE,
  CONSTRAINT fk_aliases_mailbox FOREIGN KEY (mailbox_id)
    REFERENCES mailboxes(id) ON DELETE CASCADE
);

-- Web sessions. The cookie holds a random token; only its SHA-256 is
-- stored, so a DB dump yields no usable sessions. No mailbox passwords:
-- the server reaches IMAP/Sieve through the Dovecot master user.
CREATE TABLE sessions (
  token_hash CHAR(64) PRIMARY KEY,
  mailbox_id INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP NOT NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  INDEX idx_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_mailbox FOREIGN KEY (mailbox_id)
    REFERENCES mailboxes(id) ON DELETE CASCADE
);

CREATE TABLE user_settings (
  mailbox_id INT PRIMARY KEY,
  signature TEXT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_user_settings_mailbox FOREIGN KEY (mailbox_id)
    REFERENCES mailboxes(id) ON DELETE CASCADE
);

-- Compiled into one Sieve script per mailbox (src/server/mail/sieve.ts)
-- and installed over ManageSieve on every change.
CREATE TABLE mail_filters (
  id INT AUTO_INCREMENT PRIMARY KEY,
  mailbox_id INT NOT NULL,
  name VARCHAR(255) NOT NULL,
  field ENUM('from', 'to', 'subject') NOT NULL,
  match_type ENUM('contains', 'equals', 'domain') NOT NULL DEFAULT 'contains',
  value VARCHAR(255) NOT NULL,
  action ENUM('move', 'delete', 'mark_read', 'star', 'allow') NOT NULL,
  action_folder VARCHAR(255) NULL,
  position INT NOT NULL DEFAULT 0,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_mail_filters_mailbox (mailbox_id, position),
  CONSTRAINT fk_mail_filters_mailbox FOREIGN KEY (mailbox_id)
    REFERENCES mailboxes(id) ON DELETE CASCADE
);

-- Queued sends (Undo Send window and Send later), delivered by the worker.
-- Attachments live on disk under DATA_DIR/outbox, not in the DB.
CREATE TABLE scheduled_sends (
  id INT AUTO_INCREMENT PRIMARY KEY,
  mailbox_id INT NOT NULL,
  from_address VARCHAR(320) NOT NULL,
  to_addresses TEXT NOT NULL,
  cc_addresses TEXT NULL,
  bcc_addresses TEXT NULL,
  subject VARCHAR(998) NOT NULL DEFAULT '',
  body MEDIUMTEXT NOT NULL,
  html MEDIUMTEXT NULL,
  in_reply_to VARCHAR(998) NULL,
  message_references TEXT NULL,
  send_at TIMESTAMP NOT NULL,
  -- pending -> sending -> sent; on error back to pending (with backoff)
  -- until attempts reaches SCHEDULED_SEND_MAX_ATTEMPTS, then failed.
  status ENUM('pending', 'sending', 'sent', 'failed', 'canceled') NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  locked_at TIMESTAMP NULL,
  last_error TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at TIMESTAMP NULL,
  INDEX idx_scheduled_sends_due (status, send_at),
  CONSTRAINT fk_scheduled_sends_mailbox FOREIGN KEY (mailbox_id)
    REFERENCES mailboxes(id) ON DELETE CASCADE
);

CREATE TABLE scheduled_send_attachments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  scheduled_send_id INT NOT NULL,
  filename VARCHAR(255) NOT NULL,
  content_type VARCHAR(255) NOT NULL,
  size_bytes INT NOT NULL,
  storage_key VARCHAR(255) NOT NULL,
  CONSTRAINT fk_ssa_send FOREIGN KEY (scheduled_send_id)
    REFERENCES scheduled_sends(id) ON DELETE CASCADE
);

-- Optional containers the super admin switches on/off. The app only
-- writes `enabled`; the mailctl sidecar (the one container with Docker
-- access) reconciles the real containers and reports back status/detail.
CREATE TABLE optional_services (
  name VARCHAR(32) PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(32) NOT NULL DEFAULT 'stopped',
  detail VARCHAR(500) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

INSERT INTO optional_services (name) VALUES ('redis'), ('clamav');

-- Heartbeats from background processes (worker, mailctl), shown in admin.
CREATE TABLE heartbeats (
  name VARCHAR(32) PRIMARY KEY,
  seen_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  detail VARCHAR(500) NULL
);
