// One statement per entry: Android's SQLiteDatabase executes a single statement at a time.
// Only SQL that SQLite 3.18 (Android 8.0) understands: no UPSERT, RETURNING or window functions.

const LIVE_PROOF = `CHECK (
  (source = 'demo' AND call_log_id IS NULL AND provider_id IS NULL)
  OR (source = 'live' AND status = 'failed')
  OR (source = 'live' AND status = 'ok' AND call_log_id IS NOT NULL AND provider_id IS NOT NULL AND model IS NOT NULL)
)`;

export const MIGRATIONS = [
  [
    `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`,

    `CREATE TABLE members (
      id TEXT PRIMARY KEY,
      seat INTEGER NOT NULL UNIQUE,
      role_key TEXT NOT NULL UNIQUE,
      name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
      brief_ar TEXT NOT NULL, brief_en TEXT NOT NULL,
      persona TEXT NOT NULL DEFAULT '',
      provider_id TEXT NOT NULL, model TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      is_chair INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL)`,

    `CREATE TABLE tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      constraints TEXT NOT NULL DEFAULT '', success TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL CHECK (language IN ('ar','en')),
      status TEXT NOT NULL CHECK (status IN ('draft','in_session','decided','stopped')) DEFAULT 'draft',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,

    `CREATE TABLE meetings (
      id TEXT PRIMARY KEY,
      number INTEGER NOT NULL UNIQUE,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK (mode IN ('demo','live')),
      status TEXT NOT NULL CHECK (status IN ('running','completed','paused','interrupted','cancelled','failed')),
      stage TEXT NOT NULL, language TEXT NOT NULL,
      stop_code TEXT, rev INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER)`,
    `CREATE INDEX idx_meetings_task ON meetings(task_id)`,

    `CREATE TABLE meeting_members (
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL,
      seat INTEGER NOT NULL, role_key TEXT NOT NULL,
      name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
      brief_ar TEXT NOT NULL, brief_en TEXT NOT NULL, persona TEXT NOT NULL DEFAULT '',
      provider_id TEXT, model TEXT, is_chair INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL CHECK (state IN ('active','unavailable')) DEFAULT 'active',
      reason TEXT, activity TEXT NOT NULL DEFAULT 'idle', wait_until INTEGER,
      PRIMARY KEY (meeting_id, member_id))`,

    `CREATE TABLE rounds (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, stage TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running','completed','stopped')),
      started_at INTEGER NOT NULL, finished_at INTEGER,
      UNIQUE (meeting_id, stage))`,

    `CREATE TABLE call_logs (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL,
      provider_id TEXT NOT NULL, model TEXT, purpose TEXT NOT NULL,
      meeting_id TEXT, member_id TEXT,
      outcome TEXT NOT NULL CHECK (outcome IN ('ok','error','blocked')),
      http_status INTEGER, code TEXT, message TEXT,
      latency_ms INTEGER, tokens_in INTEGER, tokens_out INTEGER,
      cost REAL, provider_request_id TEXT)`,
    `CREATE INDEX idx_logs_at ON call_logs(at)`,

    `CREATE TABLE responses (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('proposal','discussion','objections','rebuttals','review','decision','vote')),
      version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN ('ok','failed')),
      source TEXT NOT NULL CHECK (source IN ('demo','live')),
      content TEXT NOT NULL DEFAULT '', data TEXT, structured INTEGER NOT NULL DEFAULT 0,
      provider_id TEXT, model TEXT, model_reported TEXT, provider_response_id TEXT,
      call_log_id TEXT REFERENCES call_logs(id),
      tokens_in INTEGER, tokens_out INTEGER, latency_ms INTEGER,
      error_code TEXT, error_message TEXT,
      created_at INTEGER NOT NULL,
      ${LIVE_PROOF})`,
    `CREATE INDEX idx_responses_meeting ON responses(meeting_id, created_at)`,

    `CREATE TABLE shares (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      response_id TEXT NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
      to_member_id TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      UNIQUE (response_id, to_member_id))`,

    `CREATE TABLE objections (
      id TEXT PRIMARY KEY, number INTEGER NOT NULL,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      response_id TEXT NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
      from_member_id TEXT NOT NULL, to_member_id TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','blocking')),
      title TEXT NOT NULL, body TEXT NOT NULL, suggestion TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('open','answered','resolved','unresolved')) DEFAULT 'open',
      created_at INTEGER NOT NULL)`,
    `CREATE INDEX idx_objections_meeting ON objections(meeting_id)`,

    `CREATE TABLE rebuttals (
      id TEXT PRIMARY KEY,
      objection_id TEXT NOT NULL UNIQUE REFERENCES objections(id) ON DELETE CASCADE,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      response_id TEXT NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL,
      stance TEXT NOT NULL CHECK (stance IN ('accept','partial','reject')),
      body TEXT NOT NULL, change_made TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,

    `CREATE TABLE objection_reviews (
      id TEXT PRIMARY KEY,
      objection_id TEXT NOT NULL UNIQUE REFERENCES objections(id) ON DELETE CASCADE,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      response_id TEXT NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL,
      verdict TEXT NOT NULL CHECK (verdict IN ('resolved','unresolved')),
      note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,

    `CREATE TABLE decisions (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      response_id TEXT NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
      version INTEGER NOT NULL, author_member_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('demo','live')),
      title TEXT NOT NULL, summary TEXT NOT NULL, rationale TEXT NOT NULL DEFAULT '',
      actions TEXT NOT NULL DEFAULT '[]', risks TEXT NOT NULL DEFAULT '[]',
      conditions TEXT NOT NULL DEFAULT '[]', confidence INTEGER,
      outcome TEXT NOT NULL CHECK (outcome IN ('pending','unanimous','majority','no_consensus')) DEFAULT 'pending',
      is_final INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      UNIQUE (meeting_id, version))`,

    `CREATE TABLE votes (
      id TEXT PRIMARY KEY,
      decision_id TEXT NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
      response_id TEXT NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL,
      vote TEXT NOT NULL CHECK (vote IN ('approve','reservations','reject')),
      reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
      UNIQUE (decision_id, member_id))`,

    `CREATE TABLE providers (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      key_cipher TEXT, key_hint TEXT, key_saved_at INTEGER,
      no_billing_ack_at INTEGER, model TEXT NOT NULL DEFAULT '',
      daily_cap INTEGER,
      test_status TEXT NOT NULL DEFAULT 'untested', test_code TEXT, test_message TEXT, tested_at INTEGER,
      catalogue_at INTEGER, account TEXT, updated_at INTEGER NOT NULL)`,

    `CREATE TABLE models (
      provider_id TEXT NOT NULL, model_id TEXT NOT NULL,
      label TEXT NOT NULL, is_free INTEGER NOT NULL,
      context_length INTEGER, json_mode INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (provider_id, model_id))`,

    `CREATE TABLE usage_daily (
      scope TEXT NOT NULL, day TEXT NOT NULL,
      requests INTEGER NOT NULL DEFAULT 0, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
      reported_limit INTEGER, reported_remaining INTEGER, reported_at INTEGER,
      PRIMARY KEY (scope, day))`,

    `CREATE TABLE circuits (
      scope TEXT PRIMARY KEY, code TEXT NOT NULL,
      opened_at INTEGER NOT NULL, until INTEGER, detail TEXT)`,
  ],
  // 1.2.0: web search before the first round.
  [
    `CREATE TABLE searches (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      query TEXT NOT NULL DEFAULT '',
      author_member_id TEXT, author_log_id TEXT REFERENCES call_logs(id),
      status TEXT NOT NULL CHECK (status IN ('running','ok','failed','skipped')), code TEXT,
      call_log_id TEXT REFERENCES call_logs(id), latency_ms INTEGER, created_at INTEGER NOT NULL,
      CHECK (status <> 'ok' OR call_log_id IS NOT NULL))`,
    `CREATE INDEX idx_searches_meeting ON searches(meeting_id)`,

    `CREATE TABLE sources (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
      number INTEGER NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL,
      score REAL, created_at INTEGER NOT NULL,
      UNIQUE (meeting_id, number), UNIQUE (meeting_id, url))`,
  ],
  // 1.3.0: tasks led by the chair. The user talks with the chair, the chair divides the work, members carry it out.
  // A run of the plan is a meeting of kind 'work', so stopping, resuming, web search and logs work the same way.
  [
    `ALTER TABLE providers ADD COLUMN relay_ack_at INTEGER`,
    `ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'question'`,
    `ALTER TABLE meetings ADD COLUMN kind TEXT NOT NULL DEFAULT 'council'`,
    `ALTER TABLE meetings ADD COLUMN plan TEXT`,
    `ALTER TABLE meetings ADD COLUMN plan_message_id TEXT`,

    `CREATE TABLE briefs (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK (mode IN ('demo','live')),
      error TEXT, rev INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,

    `CREATE TABLE brief_messages (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      author TEXT NOT NULL CHECK (author IN ('user','chair')),
      source TEXT NOT NULL CHECK (source IN ('user','demo','live')),
      content TEXT NOT NULL, plan TEXT,
      member_id TEXT, role_key TEXT, name_ar TEXT, name_en TEXT, is_chair INTEGER NOT NULL DEFAULT 1,
      provider_id TEXT, model TEXT, model_reported TEXT, provider_response_id TEXT,
      call_log_id TEXT REFERENCES call_logs(id),
      tokens_in INTEGER, tokens_out INTEGER, latency_ms INTEGER, created_at INTEGER NOT NULL,
      CHECK ((author = 'user' AND source = 'user' AND call_log_id IS NULL AND model IS NULL)
        OR (author = 'chair' AND source = 'demo' AND call_log_id IS NULL AND provider_id IS NULL)
        OR (author = 'chair' AND source = 'live' AND call_log_id IS NOT NULL AND provider_id IS NOT NULL AND model IS NOT NULL)))`,
    `CREATE INDEX idx_brief_messages ON brief_messages(task_id, created_at)`,

    `CREATE TABLE parts (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      assigned_to TEXT NOT NULL, done_by TEXT,
      title TEXT NOT NULL, instructions TEXT NOT NULL, output TEXT NOT NULL DEFAULT '', needs TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK (status IN ('waiting','working','done')) DEFAULT 'waiting', created_at INTEGER NOT NULL,
      UNIQUE (meeting_id, number))`,

    `CREATE TABLE work_replies (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL, part_id TEXT REFERENCES parts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('work','notes','revision','result')),
      status TEXT NOT NULL CHECK (status IN ('ok','failed')),
      source TEXT NOT NULL CHECK (source IN ('demo','live')),
      content TEXT NOT NULL DEFAULT '', data TEXT,
      provider_id TEXT, model TEXT, model_reported TEXT, provider_response_id TEXT,
      call_log_id TEXT REFERENCES call_logs(id),
      tokens_in INTEGER, tokens_out INTEGER, latency_ms INTEGER,
      error_code TEXT, error_message TEXT, created_at INTEGER NOT NULL,
      ${LIVE_PROOF})`,
    `CREATE INDEX idx_work_replies ON work_replies(meeting_id, created_at)`,
  ],
  // 1.4.0: one conversation holds questions, debates, work and direct replies. A debate knows which message asked for it.
  [
    `ALTER TABLE tasks ADD COLUMN label TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE meetings ADD COLUMN message_id TEXT`,
  ],
  // 1.5.0: keys the owner keeps on the site's host, and conversations with one chosen model ('provider|model').
  [
    `ALTER TABLE providers ADD COLUMN shared INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE tasks ADD COLUMN ai TEXT`,
  ],
  // 1.6.0: only real replies. Text written in advance is removed; what the user wrote stays and can be answered for real.
  [
    `UPDATE tasks SET status = 'draft' WHERE id IN (SELECT task_id FROM meetings WHERE mode = 'demo')`,
    `DELETE FROM meetings WHERE mode = 'demo'`,
    `DELETE FROM brief_messages WHERE source = 'demo'`,
    `DELETE FROM briefs WHERE mode = 'demo'`,
    `DELETE FROM settings WHERE key = 'demoDelayMs'`,
    ...['responses', 'decisions', 'work_replies', 'brief_messages'].map((t) => `CREATE TRIGGER real_${t} BEFORE INSERT ON ${t} WHEN NEW.source = 'demo' BEGIN SELECT RAISE(ABORT, 'REAL_REPLIES_ONLY'); END`),
  ],
  // 1.7.0: file attachments in user messages for work mode analysis.
  [
    `ALTER TABLE brief_messages ADD COLUMN attachments TEXT DEFAULT '[]'`,
  ],
  // 1.8.0: call sessions and speakers for work voice calls.
  [
    `CREATE TABLE call_sessions (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id),
      user_input TEXT NOT NULL,
      language TEXT,
      member_count INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      summary TEXT,
      call_log TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ended_at INTEGER
    )`,
    `CREATE TABLE call_speakers (
      session_id TEXT NOT NULL REFERENCES call_sessions(id),
      member_id TEXT NOT NULL REFERENCES members(id),
      speak_order INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'contribution',
      status TEXT NOT NULL DEFAULT 'pending',
      context_input TEXT,
      response_text TEXT,
      audio_data TEXT,
      updated_at INTEGER,
      PRIMARY KEY (session_id, member_id, speak_order)
    )`,
  ],
  // 1.9.0: pages the council browser opened for a reply (shown as sources in chat and in the browser view).
  [
    `ALTER TABLE brief_messages ADD COLUMN browsed TEXT DEFAULT '[]'`,
  ],
];

export function migrate(db) {
  let version = db.getVersion();
  while (version < MIGRATIONS.length) {
    const step = MIGRATIONS[version];
    db.tx(() => { for (const sql of step) db.run(sql); db.setVersion(version + 1); });
    version = db.getVersion();
  }
  return version;
}
