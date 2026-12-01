-- AIBrand centralized PostgreSQL schema

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    client_id TEXT,
    user_id TEXT,
    heartbeat DOUBLE PRECISION,
    data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_status_client ON jobs (status, client_id);
CREATE INDEX IF NOT EXISTS idx_jobs_user_created ON jobs (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS job_logs (
    seq BIGSERIAL PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    at TEXT,
    sheet TEXT,
    message TEXT
);
CREATE INDEX IF NOT EXISTS idx_job_logs_job_seq ON job_logs (job_id, seq);

CREATE TABLE IF NOT EXISTS video_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    profile_media_id TEXT NOT NULL,
    context_media_ids TEXT,
    cost BIGINT NOT NULL,
    status TEXT NOT NULL,
    blob_key TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    job_type TEXT NOT NULL DEFAULT 'generate',
    source_video_blob_key TEXT,
    reference_video_url TEXT,
    template_id TEXT,
    produced_template_json JSONB
);
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS job_type TEXT NOT NULL DEFAULT 'generate';
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS source_video_blob_key TEXT;
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS reference_video_url TEXT;
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS template_id TEXT;
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS produced_template_json JSONB;
CREATE INDEX IF NOT EXISTS idx_video_jobs_status_created ON video_jobs (status, created_at);
CREATE INDEX IF NOT EXISTS idx_video_jobs_user_status ON video_jobs (user_id, status);

CREATE TABLE IF NOT EXISTS video_templates (
    id TEXT PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    author_id TEXT,
    visibility TEXT NOT NULL DEFAULT 'public',
    config_json JSONB NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_video_templates_vis_created ON video_templates (visibility, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_video_templates_author ON video_templates (author_id);

CREATE TABLE IF NOT EXISTS user_credits (
    user_id TEXT PRIMARY KEY,
    balance BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS credit_ledger (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    delta BIGINT NOT NULL,
    reason TEXT NOT NULL,
    job_id TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_id ON credit_ledger (user_id, id DESC);

CREATE TABLE IF NOT EXISTS user_media (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    blob_key TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes BIGINT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_media_user_kind ON user_media (user_id, kind);

CREATE TABLE IF NOT EXISTS user_profiles (
    user_id TEXT PRIMARY KEY,
    gender TEXT NOT NULL DEFAULT 'male',
    age INTEGER NOT NULL DEFAULT 28,
    name TEXT,
    voice_tone TEXT DEFAULT 'natural',
    brand_json TEXT,
    assistant_chat_json TEXT,
    language TEXT NOT NULL DEFAULT 'vi',
    updated_at TEXT NOT NULL
);
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS brand_json TEXT;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS assistant_chat_json TEXT;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'vi';

CREATE TABLE IF NOT EXISTS topics (
    user_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, slug)
);

CREATE TABLE IF NOT EXISTS profiles (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    topic_slug TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    handle TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, topic_slug, url)
);
CREATE INDEX IF NOT EXISTS idx_profiles_user_topic ON profiles (user_id, topic_slug);

CREATE TABLE IF NOT EXISTS profile_cache (
    handle TEXT PRIMARY KEY,
    profile_url TEXT,
    reels_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ok',
    reel_count INTEGER NOT NULL DEFAULT 0,
    fetched_at DOUBLE PRECISION NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS videos (
    id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    video_id TEXT NOT NULL,
    url TEXT NOT NULL UNIQUE,
    author_handle TEXT NOT NULL,
    title TEXT,
    sound_id TEXT,
    sound_name TEXT,
    duration_sec INTEGER,
    current_pool INTEGER DEFAULT 1,
    published_at TIMESTAMP WITH TIME ZONE,
    first_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_scraped_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    transcript TEXT,
    transcribed_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_videos_author ON videos (author_handle);

CREATE TABLE IF NOT EXISTS metric_snapshots (
    id BIGSERIAL PRIMARY KEY,
    video_id TEXT NOT NULL,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    views BIGINT NOT NULL DEFAULT 0,
    likes BIGINT NOT NULL DEFAULT 0,
    comments BIGINT NOT NULL DEFAULT 0,
    shares BIGINT NOT NULL DEFAULT 0,
    pool_level INTEGER NOT NULL,
    velocity_per_hour DOUBLE PRECISION DEFAULT 0.0,
    acceleration DOUBLE PRECISION DEFAULT 0.0,
    comment_ratio DOUBLE PRECISION DEFAULT 0.0,
    engagement_rate DOUBLE PRECISION DEFAULT 0.0
);
CREATE INDEX IF NOT EXISTS idx_snapshots_video ON metric_snapshots (video_id, timestamp);

CREATE TABLE IF NOT EXISTS facebook_user_mappings (
    psid TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    fb_name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fb_mappings_user_id ON facebook_user_mappings (user_id);

CREATE TABLE IF NOT EXISTS saved_reels (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    reel_url TEXT NOT NULL,
    original_url TEXT,
    platform TEXT NOT NULL,
    share_type TEXT NOT NULL,
    sender_psid TEXT NOT NULL,
    sender_name TEXT,
    message_text TEXT,
    topic TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, reel_url)
);
ALTER TABLE saved_reels ADD COLUMN IF NOT EXISTS topic TEXT;
CREATE INDEX IF NOT EXISTS idx_saved_reels_user_created ON saved_reels (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS account_link_codes (
    code TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_link_codes_user ON account_link_codes (user_id);

CREATE TABLE IF NOT EXISTS cost_events (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    action TEXT NOT NULL,
    sub_action TEXT,
    job_id TEXT,
    sheet_slug TEXT,
    provider TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    run_id TEXT,
    run_url TEXT,
    http_status INTEGER,
    cache_hit BOOLEAN NOT NULL DEFAULT FALSE,
    wasted BOOLEAN NOT NULL DEFAULT FALSE,
    cost_micro BIGINT NOT NULL DEFAULT 0,
    charge_usd TEXT NOT NULL DEFAULT '0.000000',
    charge_clause TEXT,
    duration_ms DOUBLE PRECISION DEFAULT 0.0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cost_events_user_created ON cost_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cost_events_action_created ON cost_events (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cost_events_job_id ON cost_events (job_id);

CREATE TABLE IF NOT EXISTS dm_processed_messages (
    message_id TEXT PRIMARY KEY,
    processed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    topic_slug TEXT NOT NULL,
    topic_name TEXT NOT NULL DEFAULT '',
    notify_time TEXT NOT NULL,
    timezone_offset_min INTEGER NOT NULL DEFAULT 420,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    last_run_date TEXT,
    last_job_id TEXT,
    last_notified_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, topic_slug)
);
ALTER TABLE daily_notifications ADD COLUMN IF NOT EXISTS topic_slug TEXT NOT NULL DEFAULT '';
ALTER TABLE daily_notifications DROP COLUMN IF EXISTS channel_url;
ALTER TABLE daily_notifications DROP COLUMN IF EXISTS channel_name;
CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_notifications_user_topic ON daily_notifications (user_id, topic_slug);
CREATE INDEX IF NOT EXISTS idx_daily_notifications_enabled ON daily_notifications (enabled);
CREATE INDEX IF NOT EXISTS idx_daily_notifications_user ON daily_notifications (user_id);
