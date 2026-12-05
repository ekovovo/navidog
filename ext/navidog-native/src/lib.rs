//! Native Rust bridge (`navidog-native`) exposing connection config/keyring,
//! async multi-dialect database sessions, SQL tooling, and schema diffing to TSX.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, RwLock};

use navidog_core::{
    ConfigStore, ConnectionConfig, ConnectionGroup, CredentialKind, CredentialStore, Dialect,
    KeyringStore, QueryStore, SqlHistoryEntry, SqlSnippet, parse_connection_uri,
};
use navidog_db::{
    CellValue, ConnectSecrets, Driver, GridDataset, MaintenanceAction, ObjectKind, ResultColumn,
    RowChange, Session, TableMetadata, TableReadRequest, build_row_change_sql, get_dataset,
    insert_dataset, remove_dataset,
};
use navidog_mysql::MySqlDriver;
use navidog_postgres::PostgresDriver;
use navidog_schema::{TableDraft, diff_table_draft};
use navidog_sql::{CompletionCatalog, complete_sql, format_sql, split_statements, statement_at_offset};
use navidog_sqlite::SqliteDriver;
use nsh_core::prelude::*;
use serde::Serialize;
use uuid::Uuid;

#[native_module("navidog-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<NavidogConfig>()
        .module::<NavidogDb>()
        .module::<NavidogDataset>()
        .module::<NavidogSql>()
        .module::<NavidogSchema>();
}

struct ActiveSession {
    name: String,
    dialect: Dialect,
    session: Arc<dyn Session>,
}

fn session_registry() -> &'static RwLock<HashMap<String, ActiveSession>> {
    static REGISTRY: OnceLock<RwLock<HashMap<String, ActiveSession>>> = OnceLock::new();
    REGISTRY.get_or_init(|| RwLock::new(HashMap::new()))
}

fn app_data_root() -> PathBuf {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        if let Ok(explicit) = std::env::var("NAVIDOG_DATA_DIR") {
            if !explicit.is_empty() {
                return PathBuf::from(explicit);
            }
        }
        #[cfg(target_os = "macos")]
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("Navidog");
        }
        #[cfg(target_os = "windows")]
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return PathBuf::from(appdata).join("Navidog");
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
                if !xdg.is_empty() {
                    return PathBuf::from(xdg).join("navidog");
                }
            }
            if let Some(home) = std::env::var_os("HOME") {
                return PathBuf::from(home)
                    .join(".local")
                    .join("share")
                    .join("navidog");
            }
        }
        std::env::temp_dir().join("navidog")
    })
    .clone()
}

fn credential_vault() -> &'static KeyringStore {
    static VAULT: OnceLock<KeyringStore> = OnceLock::new();
    VAULT.get_or_init(|| KeyringStore::new(app_data_root()))
}

fn open_credential_store(_root: &std::path::Path) -> &'static KeyringStore {
    credential_vault()
}

fn get_active(connection_id: &str) -> Result<(String, Dialect, Arc<dyn Session>), String> {
    let map = session_registry()
        .read()
        .map_err(|_| "session registry lock poisoned".to_owned())?;
    map.get(connection_id)
        .map(|s| (s.name.clone(), s.dialect, Arc::clone(&s.session)))
        .ok_or_else(|| format!("connection '{connection_id}' is not connected"))
}

fn get_session(connection_id: &str) -> Result<Arc<dyn Session>, String> {
    get_active(connection_id).map(|(_, _, s)| s)
}

fn parse_dialect(raw: &str) -> Result<Dialect, String> {
    match raw.to_ascii_lowercase().as_str() {
        "mysql" => Ok(Dialect::MySql),
        "mariadb" => Ok(Dialect::MariaDb),
        "postgres" | "postgresql" | "pg" => Ok(Dialect::Postgres),
        "sqlite" | "sqlite3" => Ok(Dialect::Sqlite),
        other => Err(format!("unknown dialect '{other}'")),
    }
}

fn parse_object_kind(raw: &str) -> Result<ObjectKind, String> {
    match raw.to_ascii_lowercase().as_str() {
        "table" | "tables" => Ok(ObjectKind::Table),
        "view" | "views" => Ok(ObjectKind::View),
        "function" | "functions" => Ok(ObjectKind::Function),
        "procedure" | "procedures" => Ok(ObjectKind::Procedure),
        "trigger" | "triggers" => Ok(ObjectKind::Trigger),
        "event" | "events" => Ok(ObjectKind::Event),
        other => Err(format!("unknown object kind '{other}'")),
    }
}

fn parse_maintenance_action(raw: &str) -> Result<MaintenanceAction, String> {
    match raw.to_ascii_lowercase().as_str() {
        "analyze" => Ok(MaintenanceAction::Analyze),
        "optimize" => Ok(MaintenanceAction::Optimize),
        "check" => Ok(MaintenanceAction::Check),
        "repair" => Ok(MaintenanceAction::Repair),
        "vacuum" => Ok(MaintenanceAction::Vacuum),
        "reindex" => Ok(MaintenanceAction::Reindex),
        "integritycheck" | "integrity_check" => Ok(MaintenanceAction::IntegrityCheck),
        other => Err(format!("unknown maintenance action '{other}'")),
    }
}

async fn open_driver_session(
    config: &ConnectionConfig,
    secrets: &ConnectSecrets,
) -> anyhow::Result<Arc<dyn Session>> {
    let boxed: Box<dyn Session> = match config.dialect {
        Dialect::Sqlite => SqliteDriver.connect(config, secrets).await?,
        Dialect::MySql | Dialect::MariaDb => MySqlDriver.connect(config, secrets).await?,
        Dialect::Postgres => PostgresDriver.connect(config, secrets).await?,
    };
    Ok(Arc::from(boxed))
}

async fn run_bg<T, F>(fut: F) -> Result<T, String>
where
    T: Send + 'static,
    F: std::future::Future<Output = Result<T, String>> + Send + 'static,
{
    background(fut)
        .await
        .map_err(|e| format!("background task failed: {e}"))?
}

fn to_json<T: Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| format!("JSON serialization error: {e}"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StoreSnapshot {
    groups: Vec<ConnectionGroup>,
    connections: Vec<ConnectionConfig>,
    snippets: Vec<SqlSnippet>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionStatusResult {
    ok: bool,
    version: String,
    latency_ms: u64,
    dialect: Dialect,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ParsedUriResult {
    config: ConnectionConfig,
    password: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PageDatasetMeta {
    dataset_id: u64,
    columns: Vec<ResultColumn>,
    row_count: usize,
    total_rows: Option<u64>,
    elapsed_ms: u64,
    executed_sql: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct QueryResultDatasetMeta {
    dataset_id: Option<u64>,
    statement: String,
    columns: Vec<ResultColumn>,
    row_count: usize,
    affected_rows: u64,
    elapsed_ms: u64,
    message: String,
    editable_table: Option<String>,
    editable_schema: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct QueryExecutionMeta {
    results: Vec<QueryResultDatasetMeta>,
    total_elapsed_ms: u64,
}

/// Persistent connection configs, groups, OS keyring secrets, snippets, and SQL history.
#[module]
pub struct NavidogConfig;

#[module]
impl NavidogConfig {
    /// Loads saved connections, groups, and snippets as JSON.
    pub fn load_store() -> Result<String, String> {
        let store = ConfigStore::new(app_data_root());
        let snapshot = StoreSnapshot {
            groups: store.load_groups().map_err(|e| e.to_string())?,
            connections: store.load_connections().map_err(|e| e.to_string())?,
            snippets: store.load_snippets().map_err(|e| e.to_string())?,
        };
        to_json(&snapshot)
    }

    /// Creates or updates a connection and optionally saves its secrets in OS keyring.
    pub fn save_connection(
        config_json: String,
        db_password: Option<String>,
        ssh_secret: Option<String>,
    ) -> Result<String, String> {
        let root = app_data_root();
        let store = ConfigStore::new(&root);
        let mut cfg: ConnectionConfig =
            serde_json::from_str(&config_json).map_err(|e| format!("invalid connection JSON: {e}"))?;
        if cfg.id.trim().is_empty() {
            cfg.id = Uuid::new_v4().to_string();
        }

        let creds = open_credential_store(&root);
        if cfg.save_password {
            if let Some(pwd) = db_password.filter(|s| !s.is_empty()) {
                creds
                    .set_secret(&cfg.id, CredentialKind::DbPassword, &pwd)
                    .map_err(|e| e.to_string())?;
            }
        } else {
            let _ = creds.delete_secret(&cfg.id, CredentialKind::DbPassword);
        }

        if cfg.ssh.enabled && cfg.ssh.save_secret {
            if let Some(sec) = ssh_secret.filter(|s| !s.is_empty()) {
                creds
                    .set_secret(&cfg.id, CredentialKind::SshPassword, &sec)
                    .map_err(|e| e.to_string())?;
            }
        } else if !cfg.ssh.save_secret {
            let _ = creds.delete_secret(&cfg.id, CredentialKind::SshPassword);
        }

        let saved = cfg.clone();
        store.upsert_connection(cfg).map_err(|e| e.to_string())?;
        to_json(&saved)
    }

    /// Removes a connection and clears its stored credentials.
    pub fn delete_connection(id: String) -> Result<bool, String> {
        let root = app_data_root();
        let store = ConfigStore::new(&root);
        let before = store.load_connections().map_err(|e| e.to_string())?.len();
        let after = store.delete_connection(&id).map_err(|e| e.to_string())?.len();
        let creds = open_credential_store(&root);
        let _ = creds.delete_all_for_connection(&id);
        if let Ok(mut reg) = session_registry().write() {
            reg.remove(&id);
        }
        Ok(after < before)
    }

    /// Creates or updates a connection group (rejecting cyclic `parent_id` chains).
    pub fn save_group(group_json: String) -> Result<String, String> {
        let store = ConfigStore::new(app_data_root());
        let mut group: ConnectionGroup =
            serde_json::from_str(&group_json).map_err(|e| format!("invalid group JSON: {e}"))?;
        if group.id.trim().is_empty() {
            group.id = Uuid::new_v4().to_string();
        }
        let mut groups = store.load_groups().map_err(|e| e.to_string())?;
        // Guard against self-parenting or cycles when nesting groups.
        if let Some(ref pid) = group.parent_id {
            if pid == &group.id {
                return Err("a group cannot be moved into itself".to_owned());
            }
            let mut cursor = Some(pid.as_str());
            let mut steps = 0usize;
            while let Some(cur) = cursor {
                if cur == group.id {
                    return Err("cannot create a cyclic group hierarchy".to_owned());
                }
                if steps > groups.len() {
                    break;
                }
                steps += 1;
                cursor = groups
                    .iter()
                    .find(|g| g.id == cur)
                    .and_then(|g| g.parent_id.as_deref());
            }
        }
        let saved = group.clone();
        if let Some(slot) = groups.iter_mut().find(|g| g.id == group.id) {
            *slot = group;
        } else {
            groups.push(group);
        }
        store.save_groups(&groups).map_err(|e| e.to_string())?;
        to_json(&saved)
    }

    /// Deletes a connection group and promotes its child groups & connections to its parent.
    pub fn delete_group(id: String) -> Result<bool, String> {
        let store = ConfigStore::new(app_data_root());
        let mut groups = store.load_groups().map_err(|e| e.to_string())?;
        let deleted_parent = groups
            .iter()
            .find(|g| g.id == id)
            .and_then(|g| g.parent_id.clone());
        let before = groups.len();
        groups.retain(|g| g.id != id);
        for g in &mut groups {
            if g.parent_id.as_deref() == Some(id.as_str()) {
                g.parent_id = deleted_parent.clone();
            }
        }
        store.save_groups(&groups).map_err(|e| e.to_string())?;
        let mut conns = store.load_connections().map_err(|e| e.to_string())?;
        for c in &mut conns {
            if c.group_id.as_deref() == Some(id.as_str()) {
                c.group_id = deleted_parent.clone();
            }
        }
        store.save_connections(&conns).map_err(|e| e.to_string())?;
        Ok(groups.len() < before)
    }

    /// Parses a MySQL, PostgreSQL, or SQLite URI into a draft connection config.
    pub fn parse_uri(uri: String) -> Result<String, String> {
        let parsed = parse_connection_uri(&uri).map_err(|e| e.to_string())?;
        to_json(&ParsedUriResult {
            config: parsed.config,
            password: parsed.password,
        })
    }

    /// Checks whether a connection has a saved password in the encrypted vault without prompting.
    pub fn has_saved_password(connection_id: String) -> Result<bool, String> {
        credential_vault()
            .has_secret(&connection_id, CredentialKind::DbPassword)
            .map_err(|e| e.to_string())
    }

    /// Returns the secret vault's encryption mode (`"machine"` or `"master"`) and lock status.
    pub fn vault_status() -> Result<String, String> {
        let status = credential_vault().status().map_err(|e| e.to_string())?;
        to_json(&status)
    }

    /// Unlocks a master-password-protected vault once for the current session.
    pub fn unlock_vault(password: String) -> Result<String, String> {
        let status = credential_vault()
            .unlock_master(&password)
            .map_err(|e| e.to_string())?;
        to_json(&status)
    }

    /// Locks the vault in memory (clears cached key).
    pub fn lock_vault() -> Result<String, String> {
        let status = credential_vault().lock().map_err(|e| e.to_string())?;
        to_json(&status)
    }

    /// Sets or changes the single Master Password, re-encrypting all stored secrets atomically.
    pub fn set_master_password(
        new_password: String,
        current_password: Option<String>,
    ) -> Result<String, String> {
        let status = credential_vault()
            .set_master_password(&new_password, current_password.as_deref())
            .map_err(|e| e.to_string())?;
        to_json(&status)
    }

    /// Removes the Master Password and switches back to the single per-machine keychain key.
    pub fn clear_master_password(current_password: Option<String>) -> Result<String, String> {
        let status = credential_vault()
            .clear_master_password(current_password.as_deref())
            .map_err(|e| e.to_string())?;
        to_json(&status)
    }

    /// Lists recent SQL execution history entries.
    pub fn list_history(limit: u32) -> Result<String, String> {
        let store = ConfigStore::new(app_data_root());
        let mut entries = store.load_history().map_err(|e| e.to_string())?;
        entries.truncate(limit as usize);
        to_json(&entries)
    }

    /// Clears all SQL execution history.
    pub fn clear_history() -> Result<(), String> {
        let store = ConfigStore::new(app_data_root());
        store.clear_history().map_err(|e| e.to_string())
    }

    /// Saves or updates a reusable SQL snippet.
    pub fn save_snippet(snippet_json: String) -> Result<String, String> {
        let store = ConfigStore::new(app_data_root());
        let mut snippet: SqlSnippet =
            serde_json::from_str(&snippet_json).map_err(|e| format!("invalid snippet JSON: {e}"))?;
        if snippet.id.trim().is_empty() {
            snippet.id = Uuid::new_v4().to_string();
        }
        let saved = snippet.clone();
        let mut snippets = store.load_snippets().map_err(|e| e.to_string())?;
        if let Some(slot) = snippets.iter_mut().find(|s| s.id == snippet.id) {
            *slot = snippet;
        } else {
            snippets.push(snippet);
        }
        store.save_snippets(&snippets).map_err(|e| e.to_string())?;
        to_json(&saved)
    }

    /// Removes a saved SQL snippet.
    pub fn delete_snippet(id: String) -> Result<bool, String> {
        let store = ConfigStore::new(app_data_root());
        let mut snippets = store.load_snippets().map_err(|e| e.to_string())?;
        let before = snippets.len();
        snippets.retain(|s| s.id != id);
        store.save_snippets(&snippets).map_err(|e| e.to_string())?;
        Ok(snippets.len() < before)
    }

    /// Lists saved `.sql` query files under `profiles/<connection>/<database>[/<schema>]/`.
    pub fn list_saved_queries(
        connection_id: String,
        database: String,
        schema: Option<String>,
    ) -> Result<String, String> {
        let store = QueryStore::new(app_data_root());
        to_json(&store.list(&connection_id, &database, schema.as_deref()))
    }

    /// Reads the SQL contents of a saved `.sql` query file.
    pub fn read_saved_query(
        connection_id: String,
        database: String,
        schema: Option<String>,
        name: String,
    ) -> Result<String, String> {
        let store = QueryStore::new(app_data_root());
        store
            .read(&connection_id, &database, schema.as_deref(), &name)
            .map_err(|e| e.to_string())
    }

    /// Writes a `.sql` query file atomically under the connection's profile folder.
    pub fn save_saved_query(
        connection_id: String,
        database: String,
        schema: Option<String>,
        name: String,
        sql: String,
    ) -> Result<String, String> {
        let store = QueryStore::new(app_data_root());
        let saved = store
            .write(&connection_id, &database, schema.as_deref(), &name, &sql)
            .map_err(|e| e.to_string())?;
        to_json(&saved)
    }

    /// Deletes a saved `.sql` query file.
    pub fn delete_saved_query(
        connection_id: String,
        database: String,
        schema: Option<String>,
        name: String,
    ) -> Result<(), String> {
        let store = QueryStore::new(app_data_root());
        store
            .delete(&connection_id, &database, schema.as_deref(), &name)
            .map_err(|e| e.to_string())
    }

    /// Renames a saved `.sql` query file in place.
    pub fn rename_saved_query(
        connection_id: String,
        database: String,
        schema: Option<String>,
        old_name: String,
        new_name: String,
    ) -> Result<String, String> {
        let store = QueryStore::new(app_data_root());
        let renamed = store
            .rename(
                &connection_id,
                &database,
                schema.as_deref(),
                &old_name,
                &new_name,
            )
            .map_err(|e| e.to_string())?;
        to_json(&renamed)
    }

    /// Duplicates a saved `.sql` query file to `<name>_copyN.sql`.
    pub fn duplicate_saved_query(
        connection_id: String,
        database: String,
        schema: Option<String>,
        name: String,
    ) -> Result<String, String> {
        let store = QueryStore::new(app_data_root());
        let copy = store
            .duplicate(&connection_id, &database, schema.as_deref(), &name)
            .map_err(|e| e.to_string())?;
        to_json(&copy)
    }
}

/// Async multi-dialect database session, metadata, query, mutation, and maintenance API.
#[module]
pub struct NavidogDb;

#[module]
impl NavidogDb {
    /// Tests a connection config without persisting it to the active pool.
    pub async fn test_connection(
        config_json: String,
        db_password: Option<String>,
        ssh_secret: Option<String>,
    ) -> Result<String, String> {
        let root = app_data_root();
        run_bg(async move {
            let cfg: ConnectionConfig = serde_json::from_str(&config_json)
                .map_err(|e| format!("invalid connection JSON: {e}"))?;
            let creds = open_credential_store(&root);
            let resolved_pwd = match db_password.filter(|s| !s.is_empty()) {
                Some(p) => Some(p),
                None if cfg.save_password && !cfg.id.is_empty() => creds
                    .get_secret(&cfg.id, CredentialKind::DbPassword)
                    .ok()
                    .flatten(),
                None => None,
            };
            let resolved_ssh = match ssh_secret.filter(|s| !s.is_empty()) {
                Some(s) => Some(s),
                None if cfg.ssh.save_secret && !cfg.id.is_empty() => creds
                    .get_secret(&cfg.id, CredentialKind::SshPassword)
                    .ok()
                    .flatten(),
                None => None,
            };
            let session = open_driver_session(
                &cfg,
                &ConnectSecrets {
                    db_password: resolved_pwd,
                    ssh_secret: resolved_ssh,
                },
            )
            .await
            .map_err(|e| format!("{e:#}"))?;
            let latency_ms = session.ping().await.map_err(|e| format!("{e:#}"))?;
            let version = session
                .server_version()
                .await
                .unwrap_or_else(|_| cfg.dialect.display_name().to_owned());
            to_json(&ConnectionStatusResult {
                ok: true,
                version,
                latency_ms,
                dialect: cfg.dialect,
            })
        })
        .await
    }

    /// Opens and registers an active session for a saved connection ID.
    pub async fn connect(
        connection_id: String,
        db_password: Option<String>,
        ssh_secret: Option<String>,
    ) -> Result<String, String> {
        let root = app_data_root();
        run_bg(async move {
            let store = ConfigStore::new(&root);
            let cfg = store
                .load_connections()
                .map_err(|e| e.to_string())?
                .into_iter()
                .find(|c| c.id == connection_id)
                .ok_or_else(|| format!("connection '{connection_id}' not found"))?;
            let creds = open_credential_store(&root);
            let resolved_pwd = match db_password.filter(|s| !s.is_empty()) {
                Some(p) => Some(p),
                None if cfg.save_password => creds
                    .get_secret(&cfg.id, CredentialKind::DbPassword)
                    .ok()
                    .flatten(),
                None => None,
            };
            let resolved_ssh = match ssh_secret.filter(|s| !s.is_empty()) {
                Some(s) => Some(s),
                None if cfg.ssh.save_secret => creds
                    .get_secret(&cfg.id, CredentialKind::SshPassword)
                    .ok()
                    .flatten(),
                None => None,
            };

            let session = open_driver_session(
                &cfg,
                &ConnectSecrets {
                    db_password: resolved_pwd,
                    ssh_secret: resolved_ssh,
                },
            )
            .await
            .map_err(|e| format!("{e:#}"))?;
            let latency_ms = session.ping().await.map_err(|e| format!("{e:#}"))?;
            let version = session
                .server_version()
                .await
                .unwrap_or_else(|_| cfg.dialect.display_name().to_owned());

            {
                let mut reg = session_registry()
                    .write()
                    .map_err(|_| "session registry lock poisoned".to_owned())?;
                reg.insert(
                    connection_id,
                    ActiveSession {
                        name: cfg.name.clone(),
                        dialect: cfg.dialect,
                        session,
                    },
                );
            }

            to_json(&ConnectionStatusResult {
                ok: true,
                version,
                latency_ms,
                dialect: cfg.dialect,
            })
        })
        .await
    }

    /// Closes an active session.
    pub fn disconnect(connection_id: String) -> Result<bool, String> {
        let mut reg = session_registry()
            .write()
            .map_err(|_| "session registry lock poisoned".to_owned())?;
        Ok(reg.remove(&connection_id).is_some())
    }

    /// Returns whether a connection currently has an active session.
    pub fn is_connected(connection_id: String) -> bool {
        session_registry()
            .read()
            .map(|r| r.contains_key(&connection_id))
            .unwrap_or(false)
    }

    /// Lists databases available on the connected server.
    pub async fn list_databases(connection_id: String) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            let dbs = session.list_databases().await.map_err(|e| format!("{e:#}"))?;
            to_json(&dbs)
        })
        .await
    }

    /// Lists schemas inside a database (PostgreSQL / SQLite).
    pub async fn list_schemas(
        connection_id: String,
        database: Option<String>,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            let schemas = session
                .list_schemas(database.as_deref())
                .await
                .map_err(|e| format!("{e:#}"))?;
            to_json(&schemas)
        })
        .await
    }

    /// Lists objects (tables, views, functions, procedures, triggers, events).
    pub async fn list_objects(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        kind: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        let obj_kind = parse_object_kind(&kind)?;
        run_bg(async move {
            let items = session
                .list_objects(database.as_deref(), schema.as_deref(), obj_kind)
                .await
                .map_err(|e| format!("{e:#}"))?;
            to_json(&items)
        })
        .await
    }

    /// Returns complete metadata (columns, indexes, FKs, checks, triggers) for a table.
    pub async fn describe_table(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        table: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            let meta = session
                .describe_table(database.as_deref(), schema.as_deref(), &table)
                .await
                .map_err(|e| format!("{e:#}"))?;
            to_json(&meta)
        })
        .await
    }

    /// Fetches the formatted DDL statement for an object.
    pub async fn object_ddl(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        kind: String,
        name: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        let obj_kind = parse_object_kind(&kind)?;
        run_bg(async move {
            session
                .object_ddl(database.as_deref(), schema.as_deref(), obj_kind, &name)
                .await
                .map_err(|e| format!("{e:#}"))
        })
        .await
    }

    /// Reads a paginated, filtered, multi-sorted page into the in-process Rust dataset store
    /// and returns lightweight metadata (no row payload crosses JSON/JS).
    pub async fn read_page(
        connection_id: String,
        request_json: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        let req: TableReadRequest =
            serde_json::from_str(&request_json).map_err(|e| format!("invalid page request: {e}"))?;
        run_bg(async move {
            let page = session.read_page(&req).await.map_err(|e| format!("{e:#}"))?;
            let row_count = page.rows.len();
            let columns = page.columns.clone();
            let dataset_id = insert_dataset(GridDataset::new(page.columns, page.rows));
            to_json(&PageDatasetMeta {
                dataset_id,
                columns,
                row_count,
                total_rows: page.total_rows,
                elapsed_ms: page.elapsed_ms,
                executed_sql: page.executed_sql,
            })
        })
        .await
    }

    /// Previews dialect-accurate SQL statements for staged Table Viewer edits without executing.
    pub fn preview_changes(
        dialect: String,
        schema: Option<String>,
        table: String,
        changes_json: String,
    ) -> Result<String, String> {
        let d = parse_dialect(&dialect)?;
        let changes: Vec<RowChange> =
            serde_json::from_str(&changes_json).map_err(|e| format!("invalid row changes: {e}"))?;
        let stmts = build_row_change_sql(d, schema.as_deref(), &table, &changes)
            .map_err(|e| format!("{e:#}"))?;
        to_json(&stmts)
    }

    /// Previews dialect-accurate SQL statements directly from a Rust `GridDataset`.
    pub fn preview_dataset_changes(
        dataset_id: u64,
        dialect: String,
        schema: Option<String>,
        table: String,
    ) -> Result<String, String> {
        let d = parse_dialect(&dialect)?;
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let changes = ds
            .read()
            .map_err(|_| "dataset lock poisoned".to_owned())?
            .build_row_changes();
        let stmts = build_row_change_sql(d, schema.as_deref(), &table, &changes)
            .map_err(|e| format!("{e:#}"))?;
        to_json(&stmts)
    }

    /// Applies staged Table Viewer edits inside a single database transaction.
    pub async fn apply_changes(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        table: String,
        changes_json: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        let changes: Vec<RowChange> =
            serde_json::from_str(&changes_json).map_err(|e| format!("invalid row changes: {e}"))?;
        run_bg(async move {
            let executed = session
                .apply_changes(database.as_deref(), schema.as_deref(), &table, &changes)
                .await
                .map_err(|e| format!("{e:#}"))?;
            to_json(&executed)
        })
        .await
    }

    /// Applies staged edits directly from a Rust `GridDataset` inside a single transaction.
    pub async fn apply_dataset_changes(
        connection_id: String,
        dataset_id: u64,
        database: Option<String>,
        schema: Option<String>,
        table: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let changes = ds
            .read()
            .map_err(|_| "dataset lock poisoned".to_owned())?
            .build_row_changes();
        run_bg(async move {
            let executed = session
                .apply_changes(database.as_deref(), schema.as_deref(), &table, &changes)
                .await
                .map_err(|e| format!("{e:#}"))?;
            // Fold committed changes into base_rows immediately so a subsequent refresh
            // failure can never replay already-committed inserts/updates/deletes.
            if let Ok(mut guard) = ds.write() {
                guard.mark_changes_applied();
            }
            to_json(&executed)
        })
        .await
    }

    /// Executes one or more SQL statements, stores result sets in the Rust dataset store,
    /// and logs the run in SQL history.
    pub async fn execute_sql(
        connection_id: String,
        database: Option<String>,
        sql: String,
    ) -> Result<String, String> {
        let (conn_name, dialect, session) = get_active(&connection_id)?;
        let root = app_data_root();
        let conn_id_for_log = connection_id.clone();
        let db_for_log = database.clone();
        let sql_for_log = sql.clone();
        run_bg(async move {
            let res = session.execute_sql(database.as_deref(), &sql).await;
            let store = ConfigStore::new(&root);
            match res {
                Ok(mut exec) => {
                    // Enrich single-table SELECT results with target table + primary key info for inline editing.
                    for r in &mut exec.results {
                        if r.columns.is_empty() {
                            continue;
                        }
                        if let Some((schema, table)) =
                            navidog_sql::editable_source_table(dialect, &r.statement)
                        {
                            r.editable_table = Some(table.clone());
                            r.editable_schema = schema.clone();
                            if let Ok(meta) = session
                                .describe_table(db_for_log.as_deref(), schema.as_deref(), &table)
                                .await
                            {
                                for col in &mut r.columns {
                                    if let Some(cm) = meta
                                        .columns
                                        .iter()
                                        .find(|c| c.name.eq_ignore_ascii_case(&col.name))
                                    {
                                        if cm.primary_key {
                                            col.primary_key = true;
                                        }
                                        if col.data_type.is_empty() {
                                            col.data_type = cm.data_type.clone();
                                        }
                                        if col.comment.is_none() {
                                            col.comment = cm.comment.clone();
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let total_rows: u64 = exec.results.iter().map(|r| r.affected_rows).sum();
                    let _ = store.append_history(
                        SqlHistoryEntry::success(
                            conn_id_for_log,
                            conn_name,
                            db_for_log,
                            dialect,
                            sql_for_log,
                            exec.total_elapsed_ms,
                            Some(total_rows),
                        ),
                        500,
                    );
                    let meta_results: Vec<QueryResultDatasetMeta> = exec
                        .results
                        .into_iter()
                        .map(|r| {
                            let row_count = r.rows.len();
                            let columns = r.columns.clone();
                            let dataset_id = if !r.columns.is_empty() {
                                Some(insert_dataset(GridDataset::new(r.columns, r.rows)))
                            } else {
                                None
                            };
                            QueryResultDatasetMeta {
                                dataset_id,
                                statement: r.statement,
                                columns,
                                row_count,
                                affected_rows: r.affected_rows,
                                elapsed_ms: r.elapsed_ms,
                                message: r.message,
                                editable_table: r.editable_table,
                                editable_schema: r.editable_schema,
                            }
                        })
                        .collect();
                    to_json(&QueryExecutionMeta {
                        results: meta_results,
                        total_elapsed_ms: exec.total_elapsed_ms,
                    })
                }
                Err(err) => {
                    let msg = format!("{err:#}");
                    let _ = store.append_history(
                        SqlHistoryEntry::failure(
                            conn_id_for_log,
                            conn_name,
                            db_for_log,
                            dialect,
                            sql_for_log,
                            0,
                            msg.clone(),
                        ),
                        500,
                    );
                    Err(msg)
                }
            }
        })
        .await
    }

    /// Runs `EXPLAIN` / `EXPLAIN QUERY PLAN` for a SQL statement and stores the plan in the dataset store.
    pub async fn explain_sql(
        connection_id: String,
        database: Option<String>,
        sql: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            let plan = session
                .explain_sql(database.as_deref(), &sql)
                .await
                .map_err(|e| format!("{e:#}"))?;
            let row_count = plan.rows.len();
            let columns = plan.columns.clone();
            let dataset_id = if !plan.columns.is_empty() {
                Some(insert_dataset(GridDataset::new(plan.columns, plan.rows)))
            } else {
                None
            };
            to_json(&QueryResultDatasetMeta {
                dataset_id,
                statement: plan.statement,
                columns,
                row_count,
                affected_rows: plan.affected_rows,
                elapsed_ms: plan.elapsed_ms,
                message: plan.message,
                editable_table: plan.editable_table,
                editable_schema: plan.editable_schema,
            })
        })
        .await
    }

    /// Begins an explicit transaction on the connection session.
    pub async fn begin_tx(connection_id: String) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        run_bg(async move { session.begin_tx().await.map_err(|e| format!("{e:#}")) }).await
    }

    /// Commits the active explicit transaction.
    pub async fn commit_tx(connection_id: String) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        run_bg(async move { session.commit_tx().await.map_err(|e| format!("{e:#}")) }).await
    }

    /// Rolls back the active explicit transaction.
    pub async fn rollback_tx(connection_id: String) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        run_bg(async move { session.rollback_tx().await.map_err(|e| format!("{e:#}")) }).await
    }

    /// Runs a dialect-specific table maintenance action.
    pub async fn maintain_table(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        table: String,
        action: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        let act = parse_maintenance_action(&action)?;
        run_bg(async move {
            let out = session
                .maintain_table(database.as_deref(), schema.as_deref(), &table, act)
                .await
                .map_err(|e| format!("{e:#}"))?;
            to_json(&out)
        })
        .await
    }

    /// Creates a new database on the connected server.
    pub async fn create_database(
        connection_id: String,
        name: String,
        charset: Option<String>,
        collation: Option<String>,
    ) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            session
                .create_database(&name, charset.as_deref(), collation.as_deref())
                .await
                .map_err(|e| format!("{e:#}"))
        })
        .await
    }

    /// Creates a new schema inside a database.
    pub async fn create_schema(
        connection_id: String,
        database: Option<String>,
        name: String,
        owner: Option<String>,
    ) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            session
                .create_schema(database.as_deref(), &name, owner.as_deref())
                .await
                .map_err(|e| format!("{e:#}"))
        })
        .await
    }

    /// Drops an object (table, view, function, procedure, trigger, event).
    pub async fn drop_object(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        kind: String,
        name: String,
    ) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        let obj_kind = parse_object_kind(&kind)?;
        run_bg(async move {
            session
                .drop_object(database.as_deref(), schema.as_deref(), obj_kind, &name)
                .await
                .map_err(|e| format!("{e:#}"))
        })
        .await
    }

    /// Renames a table or view.
    pub async fn rename_object(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        kind: String,
        old_name: String,
        new_name: String,
    ) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        let obj_kind = parse_object_kind(&kind)?;
        run_bg(async move {
            session
                .rename_object(
                    database.as_deref(),
                    schema.as_deref(),
                    obj_kind,
                    &old_name,
                    &new_name,
                )
                .await
                .map_err(|e| format!("{e:#}"))
        })
        .await
    }

    /// Duplicates a table's structure (and optionally copies all rows).
    pub async fn duplicate_table(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        source: String,
        target: String,
        with_data: bool,
    ) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            session
                .duplicate_table(
                    database.as_deref(),
                    schema.as_deref(),
                    &source,
                    &target,
                    with_data,
                )
                .await
                .map_err(|e| format!("{e:#}"))
        })
        .await
    }

    /// Truncates a table.
    pub async fn truncate_table(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        table: String,
    ) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            session
                .truncate_table(database.as_deref(), schema.as_deref(), &table)
                .await
                .map_err(|e| format!("{e:#}"))
        })
        .await
    }

    /// Empties a table via `DELETE FROM`.
    pub async fn empty_table(
        connection_id: String,
        database: Option<String>,
        schema: Option<String>,
        table: String,
    ) -> Result<(), String> {
        let session = get_session(&connection_id)?;
        run_bg(async move {
            session
                .empty_table(database.as_deref(), schema.as_deref(), &table)
                .await
                .map_err(|e| format!("{e:#}"))
        })
        .await
    }
}

/// In-process tabular dataset operations (on-demand cell/row inspection, staged mutations,
/// clipboard matrix copy/paste, and explicit disposal) without shipping full row arrays to JS.
#[module]
pub struct NavidogDataset;

#[module]
impl NavidogDataset {
    /// Frees a dataset handle and its backing rows from Rust memory.
    pub fn dispose(dataset_id: u64) -> bool {
        remove_dataset(dataset_id)
    }

    /// Returns lightweight row count and pending staged-edit counts for a dataset.
    pub fn stats(dataset_id: u64) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let guard = ds
            .read()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        to_json(&guard.stats())
    }

    /// Reads one typed `CellValue` on demand.
    pub fn get_cell(dataset_id: u64, row: u32, col: u32) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let guard = ds
            .read()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        to_json(&guard.cell(row as usize, col as usize))
    }

    /// Reads lossless cell text, kind, and raw bytes (if binary) without JS numeric rounding.
    pub fn get_cell_detail(dataset_id: u64, row: u32, col: u32) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let guard = ds
            .read()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        to_json(&guard.cell_detail(row as usize, col as usize))
    }

    /// Reads one row's values, original values, dirty columns, and delete status (Inspector Row Details).
    pub fn get_row_snapshot(dataset_id: u64, row: u32) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let guard = ds
            .read()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        to_json(&guard.row_snapshot(row as usize))
    }

    /// Sets a single cell to a typed `CellValue` JSON payload and returns updated `DatasetStats`.
    pub fn set_cell(
        dataset_id: u64,
        row: u32,
        col: u32,
        value_json: String,
    ) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let value: CellValue = serde_json::from_str(&value_json)
            .map_err(|e| format!("invalid cell value JSON: {e}"))?;
        let mut guard = ds
            .write()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        guard.set_cell_value(row as usize, col as usize, value);
        to_json(&guard.stats())
    }

    /// Commits raw text input into a single cell (preserving SQL/existing type) and returns `DatasetStats`.
    pub fn set_cell_input(
        dataset_id: u64,
        row: u32,
        col: u32,
        text: String,
    ) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let mut guard = ds
            .write()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        guard.set_cell_from_input(row as usize, col as usize, &text);
        to_json(&guard.stats())
    }

    /// Appends a blank pending insert row and returns updated `DatasetStats`.
    pub fn add_row(dataset_id: u64) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let mut guard = ds
            .write()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        guard.add_empty_row();
        to_json(&guard.stats())
    }

    /// Duplicates an existing row into pending inserts and returns updated `DatasetStats`.
    pub fn duplicate_row(dataset_id: u64, row: u32) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let mut guard = ds
            .write()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        guard.duplicate_row(row as usize);
        to_json(&guard.stats())
    }

    /// Marks or toggles row deletion (and drops pending inserted rows), returning `DatasetStats`.
    pub fn delete_rows(
        dataset_id: u64,
        rows: Vec<u32>,
        toggle: bool,
    ) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let indices: Vec<usize> = rows.into_iter().map(|r| r as usize).collect();
        let mut guard = ds
            .write()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        guard.delete_rows(&indices, toggle);
        to_json(&guard.stats())
    }

    /// Discards all staged edits, pending inserts, and pending deletes, returning `DatasetStats`.
    pub fn discard_changes(dataset_id: u64) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let mut guard = ds
            .write()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        guard.discard_changes();
        to_json(&guard.stats())
    }

    /// Applies a TSV clipboard matrix directly into the dataset in Rust and returns `DatasetStats`.
    pub fn paste_tsv(
        dataset_id: u64,
        text: String,
        anchor_row: u32,
        anchor_col: u32,
        display_to_orig: Vec<u32>,
        treat_null_literal: bool,
    ) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let map: Vec<usize> = display_to_orig.into_iter().map(|c| c as usize).collect();
        let mut guard = ds
            .write()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        guard.apply_tsv_paste(
            &text,
            anchor_row as usize,
            anchor_col as usize,
            &map,
            treat_null_literal,
        );
        to_json(&guard.stats())
    }

    /// Formats a rectangular selection (`tsv`, `csv`, `json`, `insert`) directly from Rust memory.
    pub fn format_selection(
        dataset_id: u64,
        format: String,
        rows: Vec<u32>,
        cols: Vec<u32>,
        dialect: String,
        table: String,
    ) -> Result<String, String> {
        let ds = get_dataset(dataset_id)
            .ok_or_else(|| format!("dataset {dataset_id} not found"))?;
        let row_indices: Vec<usize> = rows.into_iter().map(|r| r as usize).collect();
        let col_indices: Vec<usize> = cols.into_iter().map(|c| c as usize).collect();
        let guard = ds
            .read()
            .map_err(|_| "dataset lock poisoned".to_owned())?;
        Ok(guard.format_selection(&format, &row_indices, &col_indices, &dialect, &table))
    }
}

/// Dialect-aware SQL statement splitting, formatting, and context-aware completion.
#[module]
pub struct NavidogSql;

#[module]
impl NavidogSql {
    /// Splits a SQL script into individual statements with byte offsets.
    pub fn split_statements(dialect: String, sql: String) -> Result<String, String> {
        let d = parse_dialect(&dialect)?;
        to_json(&split_statements(d, &sql))
    }

    /// Returns the statement enclosing `offset`, or `null` if none.
    pub fn statement_at_offset(
        dialect: String,
        sql: String,
        offset: u32,
    ) -> Result<String, String> {
        let d = parse_dialect(&dialect)?;
        to_json(&statement_at_offset(d, &sql, offset as usize))
    }

    /// Formats a SQL script with normalized keyword casing and clause line breaks.
    pub fn format(dialect: String, sql: String) -> Result<String, String> {
        let d = parse_dialect(&dialect)?;
        Ok(format_sql(d, &sql))
    }

    /// Computes context-aware SQL completion candidates at `offset`.
    pub fn complete(
        dialect: String,
        sql: String,
        offset: u32,
        catalog_json: String,
    ) -> Result<String, String> {
        let d = parse_dialect(&dialect)?;
        let catalog: CompletionCatalog =
            serde_json::from_str(&catalog_json).unwrap_or_default();
        to_json(&complete_sql(d, &sql, offset as usize, &catalog))
    }
}

/// Table draft DDL diffing and transactional schema application.
#[module]
pub struct NavidogSchema;

#[module]
impl NavidogSchema {
    /// Diffs an optional existing `TableMetadata` against a `TableDraft` and returns a `SchemaDiffPlan`.
    pub fn diff_table(
        before_json: Option<String>,
        after_json: String,
    ) -> Result<String, String> {
        let before: Option<TableMetadata> = match before_json.filter(|s| !s.trim().is_empty()) {
            Some(raw) => Some(
                serde_json::from_str(&raw)
                    .map_err(|e| format!("invalid existing table metadata: {e}"))?,
            ),
            None => None,
        };
        let after: TableDraft = serde_json::from_str(&after_json)
            .map_err(|e| format!("invalid table draft: {e}"))?;
        let plan = diff_table_draft(before.as_ref(), &after).map_err(|e| format!("{e:#}"))?;
        to_json(&plan)
    }

    /// Applies a `TableDraft` diff plan to an active database connection.
    pub async fn apply_table_draft(
        connection_id: String,
        database: Option<String>,
        before_json: Option<String>,
        after_json: String,
    ) -> Result<String, String> {
        let session = get_session(&connection_id)?;
        let before: Option<TableMetadata> = match before_json.filter(|s| !s.trim().is_empty()) {
            Some(raw) => Some(
                serde_json::from_str(&raw)
                    .map_err(|e| format!("invalid existing table metadata: {e}"))?,
            ),
            None => None,
        };
        let after: TableDraft = serde_json::from_str(&after_json)
            .map_err(|e| format!("invalid table draft: {e}"))?;
        let plan = diff_table_draft(before.as_ref(), &after).map_err(|e| format!("{e:#}"))?;
        run_bg(async move {
            if plan.statements.is_empty() {
                return to_json(&plan);
            }
            let script = plan.statements.join("\n");
            session
                .execute_sql(database.as_deref(), &script)
                .await
                .map_err(|e| format!("{e:#}"))?;
            to_json(&plan)
        })
        .await
    }
}
