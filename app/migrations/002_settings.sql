-- Server-wide settings the super admin edits in admin > Settings (they
-- used to be env vars). Rows are seeded with defaults by migrate.ts
-- (src/server/lib/settings.ts holds the list), never overwritten.
-- Dovecot reads default_quota_mb directly (services/dovecot).
CREATE TABLE settings (
  name VARCHAR(64) PRIMARY KEY,
  value VARCHAR(255) NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
