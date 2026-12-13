CREATE TABLE IF NOT EXISTS categories (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL UNIQUE,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS materials (
  id BIGSERIAL PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  author VARCHAR(255),
  category_id BIGINT REFERENCES categories(id) ON DELETE SET NULL,
  audio_url TEXT,
  document_url TEXT,
  content_type VARCHAR(20) NOT NULL DEFAULT 'audio',
  body JSONB NOT NULL DEFAULT '[]'::jsonb,
  keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'published',
  storage_key TEXT,
  archive_status VARCHAR(30) NOT NULL DEFAULT 'UPLOADED_TO_R2',
  archive_url TEXT,
  archive_attempts INTEGER NOT NULL DEFAULT 0,
  archive_last_error TEXT,
  archive_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT materials_has_media CHECK (
    audio_url IS NOT NULL OR document_url IS NOT NULL OR content_type = 'article'
  ),
  CONSTRAINT materials_content_type_check CHECK (content_type IN ('audio', 'article', 'book')),
  CONSTRAINT materials_status_check CHECK (status IN ('published', 'draft', 'archived'))
);

ALTER TABLE materials
  ADD COLUMN IF NOT EXISTS storage_key TEXT,
  ADD COLUMN IF NOT EXISTS archive_status VARCHAR(30) NOT NULL DEFAULT 'UPLOADED_TO_R2',
  ADD COLUMN IF NOT EXISTS archive_url TEXT,
  ADD COLUMN IF NOT EXISTS archive_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS archive_last_error TEXT,
  ADD COLUMN IF NOT EXISTS archive_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE materials DROP CONSTRAINT IF EXISTS materials_archive_status_check;
ALTER TABLE materials ADD CONSTRAINT materials_archive_status_check CHECK (
  archive_status IN (
    'UPLOADING', 'UPLOADED_TO_R2', 'ARCHIVE_QUEUED',
    'ARCHIVING', 'ARCHIVED', 'ARCHIVE_FAILED'
  )
);

CREATE INDEX IF NOT EXISTS materials_category_id_idx
  ON materials(category_id);

CREATE INDEX IF NOT EXISTS materials_created_at_idx
  ON materials(created_at DESC);

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  username VARCHAR(100) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  role VARCHAR(30) NOT NULL DEFAULT 'viewer',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_role_check CHECK (role IN ('admin', 'manager', 'viewer', 'SHEIKH'))
);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'manager', 'viewer', 'SHEIKH'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS questions (
  id BIGSERIAL PRIMARY KEY,
  asker_name VARCHAR(255) DEFAULT 'فاعل خير',
  category VARCHAR(80) NOT NULL DEFAULT 'عام',
  question_text TEXT NOT NULL,
  answer_text TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  sheikh_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT questions_status_check CHECK (status IN ('PENDING', 'ANSWERED', 'REJECTED'))
);

ALTER TABLE questions ADD COLUMN IF NOT EXISTS category VARCHAR(80) NOT NULL DEFAULT 'عام';

CREATE INDEX IF NOT EXISTS questions_status_created_at_idx
  ON questions(status, created_at DESC);

CREATE TABLE IF NOT EXISTS lectures (
  id BIGSERIAL PRIMARY KEY,
  lecture_date DATE NOT NULL,
  lecture_time VARCHAR(80) NOT NULL,
  title VARCHAR(300) NOT NULL,
  mosque VARCHAR(300) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE lectures ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS lectures_date_time_idx ON lectures(lecture_date, lecture_time);
