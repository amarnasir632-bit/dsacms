-- Additive migration for private Sheikh contact requests and FCM device tokens.
-- Apply once to the existing DSACMS Supabase PostgreSQL project.

CREATE TABLE IF NOT EXISTS contact_requests (
  id BIGSERIAL PRIMARY KEY,
  submission_key UUID NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  phone_e164 VARCHAR(16) NOT NULL,
  question TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'new',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  viewed_at TIMESTAMPTZ,
  contacted_at TIMESTAMPTZ,
  ignored_at TIMESTAMPTZ,
  CONSTRAINT contact_requests_status_check
    CHECK (status IN ('new', 'viewed', 'contacted', 'ignored')),
  CONSTRAINT contact_requests_phone_e164_check
    CHECK (phone_e164 ~ '^\+249[1-9][0-9]{8}$')
);

CREATE INDEX IF NOT EXISTS contact_requests_status_created_idx
  ON contact_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS contact_requests_created_idx
  ON contact_requests (created_at DESC);

CREATE TABLE IF NOT EXISTS sheikh_push_devices (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  registration_token TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sheikh_push_devices_user_id_idx
  ON sheikh_push_devices (user_id);

-- Store only a keyed, short-lived IP digest for shared Vercel rate limiting.
CREATE TABLE IF NOT EXISTS contact_request_rate_limits (
  client_hash CHAR(64) PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  request_count SMALLINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS contact_request_rate_limits_updated_idx
  ON contact_request_rate_limits (updated_at);

ALTER TABLE contact_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE sheikh_push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_request_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE contact_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE sheikh_push_devices FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE contact_request_rate_limits FROM PUBLIC, anon, authenticated;
