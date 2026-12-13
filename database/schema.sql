-- مخطط D1 المستخرج من Worker الحالي. Worker ينشئ الجداول أيضاً عند الحاجة.

CREATE TABLE IF NOT EXISTS roles (
    key TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    permissions TEXT NOT NULL DEFAULT '[]',
    is_builtin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

CREATE TABLE IF NOT EXISTS user_permissions (
    user_id INTEGER PRIMARY KEY,
    granted TEXT NOT NULL DEFAULT '[]',
    revoked TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT DEFAULT (datetime('now'))
  );

CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      username TEXT,
      password_hash TEXT NOT NULL,
      role TEXT DEFAULT 'admin',
      status TEXT DEFAULT 'active',
      must_change_password INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

CREATE TABLE IF NOT EXISTS auth_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

CREATE TABLE IF NOT EXISTS admin_invites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT UNIQUE NOT NULL,
      intended_username TEXT DEFAULT '',
      created_by INTEGER,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by_user_id INTEGER,
      revoked_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

CREATE TABLE IF NOT EXISTS login_attempts (
      key_hash TEXT PRIMARY KEY,
      failures INTEGER NOT NULL DEFAULT 0,
      window_start INTEGER NOT NULL,
      locked_until INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      icon TEXT DEFAULT '📚',
      created_at TEXT DEFAULT (datetime('now'))
    );

CREATE TABLE IF NOT EXISTS materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      author TEXT DEFAULT 'الشيخ محمد أحمد الهادي الكرار',
      category_id INTEGER,
      category_name TEXT DEFAULT 'عام',
      content_type TEXT DEFAULT 'audio',
      audio_url TEXT,
      document_url TEXT,
      archive_url TEXT,
      storage_key TEXT,
      duration INTEGER DEFAULT 0,
      body TEXT DEFAULT '[]',
      keywords TEXT DEFAULT '[]',
      status TEXT DEFAULT 'published',
      published_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now'))
    );

CREATE TABLE IF NOT EXISTS mushaf_playlist_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playlist_key TEXT NOT NULL DEFAULT 'baqarah-recitation',
        material_id INTEGER NOT NULL,
        surah_number INTEGER NOT NULL DEFAULT 2,
        start_ayah INTEGER NOT NULL,
        end_ayah INTEGER NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        UNIQUE (playlist_key, material_id)
      );

CREATE TABLE IF NOT EXISTS lectures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      mosque TEXT DEFAULT '',
      lecture_date TEXT,
      lecture_time TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      status TEXT DEFAULT 'scheduled',
      created_at TEXT DEFAULT (datetime('now'))
    );

CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question TEXT NOT NULL,
      asker_name TEXT DEFAULT 'زائر',
      answer TEXT DEFAULT '',
      status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')),
      answered_at TEXT,
      answer_audio_url TEXT
    );

CREATE TABLE IF NOT EXISTS public_question_rate_limits (
      ip_hash TEXT PRIMARY KEY,
      last_submitted_at INTEGER NOT NULL
    );

CREATE TABLE IF NOT EXISTS sheikh_push_devices (
      registration_token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );

CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      actor TEXT DEFAULT 'admin',
      details TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

CREATE TABLE IF NOT EXISTS app_releases (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      status TEXT NOT NULL DEFAULT 'coming_soon' CHECK (status IN ('coming_soon', 'published')),
      version TEXT NOT NULL DEFAULT '',
      release_notes TEXT NOT NULL DEFAULT '',
      r2_key TEXT NOT NULL DEFAULT '',
      apk_url TEXT NOT NULL DEFAULT '',
      file_size INTEGER NOT NULL DEFAULT 0,
      uploaded_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

-- أعمدة أضيفت بترحيلات تطبيقية لاحقة
ALTER TABLE questions ADD COLUMN category TEXT DEFAULT 'عام';
ALTER TABLE users ADD COLUMN admin_notice_seen TEXT DEFAULT '';
