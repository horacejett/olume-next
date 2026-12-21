// 复用 scheduler-host/storage.db.test.ts 的 SQLite 测试投影；不修改生产 schema/migration。
export const SCHEDULER_DDL = [
  `
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'desktop',
      status TEXT NOT NULL DEFAULT 'active',
      workspace_kind TEXT NOT NULL DEFAULT 'project',
      working_dir TEXT,
      user_send_at INTEGER,
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL,
      total_cost_amount REAL NOT NULL DEFAULT 0,
      total_cost_currency TEXT,
      total_cost_is_approximate INTEGER NOT NULL DEFAULT 0
    )
  `,
  `
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      tool_use_id TEXT,
      agent_meta TEXT,
      created_at INTEGER NOT NULL,
      rewind_at INTEGER
    )
  `,
  `
    CREATE TABLE schedules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      job_type TEXT NOT NULL DEFAULT 'prompt',
      job_config TEXT,
      execution_mode TEXT NOT NULL DEFAULT 'agent',
      script_config TEXT,
      source TEXT DEFAULT 'user',
      project_config_id TEXT,
      legacy_session_fallback INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'cron',
      cron_expr TEXT NOT NULL,
      timezone TEXT NOT NULL,
      recurring INTEGER NOT NULL DEFAULT 1,
      manual INTEGER NOT NULL DEFAULT 0,
      interval_ms INTEGER,
      agent_kind TEXT NOT NULL,
      model_agent_kind TEXT,
      model TEXT,
      provider_id TEXT,
      agent_device_id TEXT,
      effort TEXT,
      fast_mode INTEGER NOT NULL DEFAULT 0,
      working_dir TEXT,
      workspace_kind TEXT NOT NULL DEFAULT 'project',
      use_worktree INTEGER NOT NULL DEFAULT 0,
      target_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
      persistent_session INTEGER NOT NULL DEFAULT 0,
      silent_when_idle INTEGER NOT NULL DEFAULT 0,
      pre_run_hook_command TEXT,
      pre_run_hook_timeout_ms INTEGER,
      skip_log_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
      notify_desktop INTEGER NOT NULL DEFAULT 1,
      notify_feishu INTEGER NOT NULL DEFAULT 0,
      notify_wecom_group INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      model_agent_device_id TEXT,
      model_group TEXT,
      webhook_trigger TEXT,
      pr_trigger TEXT,
      pre_run_plugin_id TEXT,
      pre_run_plugin_on_failure TEXT,
      primary_host_key TEXT,
      group_delivery TEXT,
      schedule_revision INTEGER NOT NULL DEFAULT 0,
      last_fired_at INTEGER,
      last_finished_at INTEGER,
      next_fire_at INTEGER,
      expire_at INTEGER
    )
  `,
  'CREATE INDEX idx_schedules_active_next ON schedules(status, next_fire_at)',
  'CREATE INDEX idx_schedules_target_session ON schedules(target_session_id)',
  `
    CREATE TABLE schedule_runs (
      id TEXT PRIMARY KEY,
      schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
      session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
      fired_at INTEGER NOT NULL,
      finished_at INTEGER,
      status TEXT NOT NULL,
      error_msg TEXT,
      cost_usd REAL NOT NULL DEFAULT 0,
      estimated_value_usd REAL NOT NULL DEFAULT 0,
      cost_amount REAL NOT NULL DEFAULT 0,
      estimated_value_amount REAL NOT NULL DEFAULT 0,
      cost_currency TEXT,
      cost_is_approximate INTEGER NOT NULL DEFAULT 0,
      cost_attribution TEXT NOT NULL DEFAULT 'legacy',
      result_text TEXT,
      trigger_source TEXT,
      pre_run_hook_result TEXT,
      read_at INTEGER,
      heartbeat_at INTEGER
    )
  `,
  'CREATE INDEX idx_schedule_runs_schedule ON schedule_runs(schedule_id, fired_at)',
  `
    CREATE TABLE schedule_session_latest_runs (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL UNIQUE REFERENCES schedule_runs(id) ON DELETE CASCADE,
      fired_at INTEGER NOT NULL
    )
  `,
  `
    CREATE TRIGGER schedule_session_latest_run_insert
    AFTER INSERT ON schedule_runs
    WHEN NEW.session_id IS NOT NULL
    BEGIN
      INSERT INTO schedule_session_latest_runs (session_id, run_id, fired_at)
      VALUES (NEW.session_id, NEW.id, NEW.fired_at)
      ON CONFLICT(session_id) DO UPDATE SET
        run_id = excluded.run_id,
        fired_at = excluded.fired_at
      WHERE excluded.fired_at > schedule_session_latest_runs.fired_at
        OR (excluded.fired_at = schedule_session_latest_runs.fired_at
          AND excluded.run_id > schedule_session_latest_runs.run_id);
    END
  `,
  `
    CREATE TRIGGER schedule_session_latest_run_delete
    AFTER DELETE ON schedule_runs
    WHEN OLD.session_id IS NOT NULL
    BEGIN
      DELETE FROM schedule_session_latest_runs
      WHERE session_id = OLD.session_id AND run_id = OLD.id;
      INSERT INTO schedule_session_latest_runs (session_id, run_id, fired_at)
      SELECT OLD.session_id, id, fired_at
      FROM schedule_runs
      WHERE session_id = OLD.session_id
      ORDER BY fired_at DESC, id DESC
      LIMIT 1
      ON CONFLICT(session_id) DO UPDATE SET
        run_id = excluded.run_id,
        fired_at = excluded.fired_at;
    END
  `,
  `
    CREATE TRIGGER schedule_session_latest_run_update
    AFTER UPDATE OF session_id, fired_at ON schedule_runs
    BEGIN
      DELETE FROM schedule_session_latest_runs
      WHERE session_id = OLD.session_id AND run_id = OLD.id;
      INSERT INTO schedule_session_latest_runs (session_id, run_id, fired_at)
      SELECT OLD.session_id, id, fired_at
      FROM schedule_runs
      WHERE OLD.session_id IS NOT NULL AND session_id = OLD.session_id
      ORDER BY fired_at DESC, id DESC
      LIMIT 1
      ON CONFLICT(session_id) DO UPDATE SET
        run_id = excluded.run_id,
        fired_at = excluded.fired_at;
      INSERT INTO schedule_session_latest_runs (session_id, run_id, fired_at)
      SELECT NEW.session_id, NEW.id, NEW.fired_at
      WHERE NEW.session_id IS NOT NULL
      ON CONFLICT(session_id) DO UPDATE SET
        run_id = excluded.run_id,
        fired_at = excluded.fired_at
      WHERE excluded.fired_at > schedule_session_latest_runs.fired_at
        OR (excluded.fired_at = schedule_session_latest_runs.fired_at
          AND excluded.run_id > schedule_session_latest_runs.run_id);
    END
  `,
];
