import type Database from 'better-sqlite3';

function addColumn(db: Database.Database, tableName: string, columnName: string): void {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName);
  if (!table) return;
  const columns = new Set((db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>).map((column) => column.name));
  if (!columns.has(columnName)) db.exec(`ALTER TABLE ${tableName} ADD ${columnName} TEXT`);
}

function run(db: Database.Database): void {
  addColumn(db, 'schedule_runs', 'trigger_source');
  addColumn(db, 'schedules', 'model_agent_device_id');
  addColumn(db, 'schedules', 'model_group');
  addColumn(db, 'schedules', 'webhook_trigger');
  addColumn(db, 'schedules', 'pr_trigger');
  addColumn(db, 'schedules', 'pre_run_plugin_id');
  addColumn(db, 'schedules', 'pre_run_plugin_on_failure');
  addColumn(db, 'schedules', 'primary_host_key');
  addColumn(db, 'schedules', 'group_delivery');
}

module.exports = { run };
