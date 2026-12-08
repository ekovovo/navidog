use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use native_tls::{Certificate, TlsConnector};
use navidog_core::{ConnectionConfig, Dialect, SslMode};
use navidog_db::{
    CellValue, CheckConstraintInfo, ColumnInfo, ConnectSecrets, DatabaseInfo, Driver,
    ForeignKeyInfo, IndexInfo, MaintenanceAction, MaintenanceOutput, ObjectKind, ObjectSummary,
    PageResult, QueryExecution, QueryResultSet, ResultColumn, RowChange, SchemaInfo, Session,
    SshTunnel, TableMetadata, TableReadRequest, build_order_by, build_row_change_sql,
    build_where_clause, quote_ident, quote_table,
};
use postgres_native_tls::MakeTlsConnector;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_postgres::types::{Kind, Type};
use tokio_postgres::{Client, NoTls, SimpleQueryMessage};

/// PostgreSQL async driver with optional SSH bastion tunnel, native TLS, and per-database sessions.
pub struct PostgresDriver;

#[derive(Clone)]
struct PgConnectSpec {
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    ssl_mode: SslMode,
    ca_cert_path: Option<String>,
}

const MAX_CACHED_PG_CLIENTS: usize = 6;

struct PgClientEntry {
    client: Arc<Client>,
    task: JoinHandle<()>,
}

/// Bounded LRU pool of per-database PostgreSQL clients.
/// Uses a synchronous mutex (never held across `.await`) so `Drop` always aborts all tasks reliably.
struct PgClientPool {
    entries: HashMap<String, PgClientEntry>,
    lru: VecDeque<String>,
    max_clients: usize,
}

impl PgClientPool {
    fn new(max_clients: usize) -> Self {
        Self {
            entries: HashMap::new(),
            lru: VecDeque::new(),
            max_clients: max_clients.max(1),
        }
    }

    fn touch(&mut self, db: &str) {
        if let Some(pos) = self.lru.iter().position(|k| k == db) {
            self.lru.remove(pos);
        }
        self.lru.push_back(db.to_owned());
    }

    fn get_live(&mut self, db: &str, protected_dbs: &HashSet<String>) -> Option<Arc<Client>> {
        let is_live = self
            .entries
            .get(db)
            .is_some_and(|e| !e.client.is_closed());
        if is_live {
            self.touch(db);
            let client = self.entries.get(db).map(|e| Arc::clone(&e.client));
            self.evict_excess(db, protected_dbs);
            return client;
        }
        if let Some(dead) = self.entries.remove(db) {
            dead.task.abort();
            self.lru.retain(|k| k != db);
        }
        None
    }

    fn evict_excess(&mut self, keep_db: &str, protected_dbs: &HashSet<String>) {
        while self.entries.len() > self.max_clients {
            let victim_idx = self.lru.iter().position(|k| {
                k != keep_db
                    && !protected_dbs.contains(k.as_str())
                    && self
                        .entries
                        .get(k)
                        .is_some_and(|e| Arc::strong_count(&e.client) == 1)
            });
            let Some(idx) = victim_idx else {
                break;
            };
            if let Some(victim_db) = self.lru.remove(idx)
                && let Some(evicted) = self.entries.remove(&victim_db)
            {
                evicted.task.abort();
            }
        }
    }

    /// Inserts a newly established client unless another caller already raced and installed a live one.
    /// Returns the winning `Arc<Client>` and aborts any evicted or duplicate connection task.
    fn insert_or_reuse(
        &mut self,
        db: String,
        entry: PgClientEntry,
        protected_dbs: &HashSet<String>,
    ) -> Arc<Client> {
        if let Some(existing) = self.entries.get(&db)
            && !existing.client.is_closed()
        {
            entry.task.abort();
            let client = Arc::clone(&existing.client);
            self.touch(&db);
            self.evict_excess(&db, protected_dbs);
            return client;
        }
        let client = Arc::clone(&entry.client);
        if let Some(old) = self.entries.insert(db.clone(), entry) {
            old.task.abort();
        }
        self.touch(&db);
        self.evict_excess(&db, protected_dbs);
        client
    }

    fn abort_all(&mut self) {
        self.lru.clear();
        for (_, entry) in self.entries.drain() {
            entry.task.abort();
        }
    }
}

async fn connect_pg_client(spec: &PgConnectSpec, dbname: &str) -> Result<PgClientEntry> {
    let mut pg = tokio_postgres::Config::new();
    pg.host(&spec.host)
        .port(spec.port)
        .user(&spec.username)
        .dbname(dbname);
    if let Some(pwd) = spec.password.as_deref() {
        pg.password(pwd);
    }

    let (client, conn_task) = match spec.ssl_mode {
        SslMode::Disable => {
            let (client, connection) = pg
                .connect(NoTls)
                .await
                .with_context(|| format!("PostgreSQL connection to database '{dbname}' failed"))?;
            let task = tokio::spawn(async move {
                let _ = connection.await;
            });
            (client, task)
        }
        SslMode::Prefer | SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => {
            let mut builder = TlsConnector::builder();
            if matches!(spec.ssl_mode, SslMode::Prefer | SslMode::Require) {
                builder.danger_accept_invalid_certs(true);
            }
            if !matches!(spec.ssl_mode, SslMode::VerifyFull) {
                builder.danger_accept_invalid_hostnames(true);
            }
            if let Some(ca_path) = spec.ca_cert_path.as_deref().filter(|s| !s.is_empty()) {
                let pem = std::fs::read(ca_path)
                    .with_context(|| format!("failed to read SSL CA cert {ca_path}"))?;
                builder.add_root_certificate(Certificate::from_pem(&pem)?);
            }
            let tls = MakeTlsConnector::new(builder.build()?);
            match pg.connect(tls).await {
                Ok((client, connection)) => {
                    let task = tokio::spawn(async move {
                        let _ = connection.await;
                    });
                    (client, task)
                }
                Err(tls_err) if spec.ssl_mode == SslMode::Prefer => {
                    let (client, connection) = pg.connect(NoTls).await.with_context(|| {
                        format!(
                            "PostgreSQL TLS failed ({tls_err}) and plaintext fallback failed for '{dbname}'"
                        )
                    })?;
                    let task = tokio::spawn(async move {
                        let _ = connection.await;
                    });
                    (client, task)
                }
                Err(err) => {
                    return Err(err).with_context(|| {
                        format!("PostgreSQL TLS connection to database '{dbname}' failed")
                    });
                }
            }
        }
    };

    Ok(PgClientEntry {
        client: Arc::new(client),
        task: conn_task,
    })
}

#[async_trait]
impl Driver for PostgresDriver {
    async fn connect(
        &self,
        config: &ConnectionConfig,
        secrets: &ConnectSecrets,
    ) -> Result<Box<dyn Session>> {
        let (host, port, tunnel) = if config.ssh.enabled {
            let tunnel = SshTunnel::start(
                &config.ssh,
                secrets.ssh_secret.as_deref(),
                config.host.clone(),
                config.port,
            )
            .await?;
            let local_port = tunnel.local_port();
            ("127.0.0.1".to_owned(), local_port, Some(tunnel))
        } else {
            (config.host.clone(), config.port, None)
        };

        let default_database = config
            .database
            .clone()
            .filter(|d| !d.trim().is_empty())
            .unwrap_or_else(|| "postgres".to_owned());

        let spec = PgConnectSpec {
            host,
            port,
            username: config.username.clone(),
            password: secrets.db_password.clone(),
            ssl_mode: config.ssl.mode,
            ca_cert_path: config.ssl.ca_cert_path.clone(),
        };

        let initial = connect_pg_client(&spec, &default_database).await?;
        let mut pool = PgClientPool::new(MAX_CACHED_PG_CLIENTS);
        let empty_protected = HashSet::new();
        pool.insert_or_reuse(default_database.clone(), initial, &empty_protected);

        Ok(Box::new(PostgresSession {
            spec,
            default_database: default_database.clone(),
            clients: StdMutex::new(pool),
            connect_gate: Mutex::new(()),
            last_database: Mutex::new(default_database),
            active_tx_dbs: StdMutex::new(HashSet::new()),
            tx_gate: Mutex::new(()),
            _tunnel: tunnel,
        }))
    }
}

pub struct PostgresSession {
    spec: PgConnectSpec,
    default_database: String,
    /// PostgreSQL connections are bound to a single database; LRU-cache clients per database
    /// while sharing the underlying SSH tunnel and TLS configuration.
    clients: StdMutex<PgClientPool>,
    /// Serializes concurrent cache-miss connects so parallel requests for the same database
    /// reuse a single newly opened connection instead of racing.
    connect_gate: Mutex<()>,
    /// Most recently targeted database (used as default for `begin_tx`).
    last_database: Mutex<String>,
    /// Databases currently holding an open explicit transaction; protected from LRU eviction
    /// independently of `last_database` so queries or transactions on other databases cannot unprotect them.
    active_tx_dbs: StdMutex<HashSet<String>>,
    /// Serializes transaction-control statements (`BEGIN`/`COMMIT`/`ROLLBACK`/`ABORT`) and their
    /// `active_tx_dbs` state updates so overlapping calls cannot clear a newly opened transaction.
    tx_gate: Mutex<()>,
    _tunnel: Option<SshTunnel>,
}

impl PostgresSession {
    fn resolve_database<'a>(&'a self, database: Option<&'a str>) -> &'a str {
        database
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .unwrap_or(&self.default_database)
    }

    async fn resolve_tx_target_db(&self) -> String {
        let last_db = self.last_database.lock().await.clone();
        let active = self
            .active_tx_dbs
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if active.contains(&last_db) {
            return last_db;
        }
        if active.len() == 1
            && let Some(only) = active.iter().next()
        {
            return only.clone();
        }
        last_db
    }

    async fn client_for(&self, database: Option<&str>) -> Result<Arc<Client>> {
        let db = self.resolve_database(database).to_owned();
        {
            let protected = self
                .active_tx_dbs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if let Some(client) = self
                .clients
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_live(&db, &protected)
            {
                return Ok(client);
            }
        }

        let _gate = self.connect_gate.lock().await;
        {
            let protected = self
                .active_tx_dbs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if let Some(client) = self
                .clients
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_live(&db, &protected)
            {
                return Ok(client);
            }
        }

        let entry = connect_pg_client(&self.spec, &db).await?;
        let protected = self
            .active_tx_dbs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let client = self
            .clients
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert_or_reuse(db, entry, &protected);
        Ok(client)
    }
}

impl Drop for PostgresSession {
    fn drop(&mut self) {
        self.clients
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .abort_all();
    }
}

fn pg_type_display_name(ty: &Type) -> String {
    match ty.kind() {
        Kind::Array(inner) => format!("{}[]", inner.name()),
        _ => ty.name().to_owned(),
    }
}

fn decode_pg_bytea_hex(s: &str) -> Option<Vec<u8>> {
    let hex = s.strip_prefix("\\x")?;
    if !hex.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    let bytes = hex.as_bytes();
    for pair in bytes.chunks_exact(2) {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    Some(out)
}

/// Converts a PostgreSQL simple-query text value into a typed `CellValue`.
///
/// Using PostgreSQL's simple query protocol delegates formatting of every built-in and
/// user-defined type (`timestamptz`, `numeric`, `uuid`, `inet`, `interval`, enums, arrays,
/// ranges, PostGIS, etc.) to the server's own `typoutput` function so values are never lost
/// to binary `FromSql` mismatches.
fn pg_simple_cell(raw: Option<&str>, data_type: Option<&str>) -> CellValue {
    let Some(s) = raw else {
        return CellValue::Null;
    };
    let ty = data_type.unwrap_or("").trim().to_ascii_lowercase();
    match ty.as_str() {
        "bool" | "boolean" => match s {
            "t" | "true" => CellValue::Bool(true),
            "f" | "false" => CellValue::Bool(false),
            _ => CellValue::Text(s.to_owned()),
        },
        "int2" | "int4" | "int8" | "smallint" | "integer" | "bigint" => s
            .parse::<i64>()
            .map(CellValue::Int)
            .unwrap_or_else(|_| CellValue::Text(s.to_owned())),
        "float4" | "float8" | "real" | "double precision" => s
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .map(CellValue::Float)
            .unwrap_or_else(|| CellValue::Text(s.to_owned())),
        "json" | "jsonb" => CellValue::Json(s.to_owned()),
        "bytea" => decode_pg_bytea_hex(s)
            .map(CellValue::Bytes)
            .unwrap_or_else(|| CellValue::Text(s.to_owned())),
        // Preserve exact string representation for numeric/decimal, timestamps, dates,
        // intervals, uuid, inet, arrays, enums, custom types, and text.
        _ => CellValue::Text(s.to_owned()),
    }
}

fn split_pg_statements(sql: &str) -> Vec<String> {
    navidog_sql::split_statements(Dialect::Postgres, sql)
        .into_iter()
        .map(|s| s.text)
        .collect()
}

/// Strips leading whitespace and SQL comments (`--` and PostgreSQL nested `/* /* */ */`)
/// and returns the remaining slice.
fn strip_leading_pg_comments(sql: &str) -> &str {
    let mut s = sql.trim_start();
    loop {
        if let Some(rest) = s.strip_prefix("--") {
            s = rest.split_once('\n').map(|(_, r)| r).unwrap_or("").trim_start();
        } else if let Some(rest) = s.strip_prefix("/*") {
            let bytes = rest.as_bytes();
            let mut depth = 1usize;
            let mut i = 0;
            while i < bytes.len() && depth > 0 {
                if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                } else if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            s = if depth == 0 {
                rest[i..].trim_start()
            } else {
                ""
            };
        } else {
            break;
        }
    }
    s
}

/// Extracts up to `max_words` leading uppercase ASCII SQL words, skipping whitespace and comments
/// (including newlines and PostgreSQL nested block comments).
fn leading_pg_words(sql: &str, max_words: usize) -> Vec<String> {
    let mut out = Vec::with_capacity(max_words);
    let mut s = sql;
    while out.len() < max_words {
        s = strip_leading_pg_comments(s);
        let word_len = s
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
            .count();
        if word_len == 0 {
            break;
        }
        out.push(s[..word_len].to_ascii_uppercase());
        s = &s[word_len..];
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PgTxAction {
    None,
    /// Statement starts (or chains into) an open transaction that must be protected from eviction.
    Begin,
    /// Statement ends the active transaction so the client may return to normal LRU eviction.
    End,
}

/// Classifies PostgreSQL transaction-control statements while respecting nested comments,
/// multi-line savepoint rollbacks (`ROLLBACK [WORK|TRANSACTION] TO [SAVEPOINT]`),
/// 2PC (`COMMIT/ROLLBACK PREPARED`), and chained transactions (`AND CHAIN` vs `AND NO CHAIN`).
fn classify_pg_tx_stmt(sql: &str) -> PgTxAction {
    let words = leading_pg_words(sql, 6);
    let Some(first) = words.first().map(String::as_str) else {
        return PgTxAction::None;
    };
    let has_and_chain = words.windows(2).any(|w| w[0] == "AND" && w[1] == "CHAIN");
    match first {
        "BEGIN" | "START" => PgTxAction::Begin,
        "COMMIT" | "END" => {
            if words.get(1).map(String::as_str) == Some("PREPARED") {
                PgTxAction::None
            } else if has_and_chain {
                PgTxAction::Begin
            } else {
                PgTxAction::End
            }
        }
        "ROLLBACK" => {
            let w1 = words.get(1).map(String::as_str);
            let w2 = words.get(2).map(String::as_str);
            if w1 == Some("PREPARED")
                || w1 == Some("TO")
                || (matches!(w1, Some("WORK" | "TRANSACTION")) && w2 == Some("TO"))
            {
                PgTxAction::None
            } else if has_and_chain {
                PgTxAction::Begin
            } else {
                PgTxAction::End
            }
        }
        "ABORT" => {
            if has_and_chain {
                PgTxAction::Begin
            } else {
                PgTxAction::End
            }
        }
        _ => PgTxAction::None,
    }
}

/// Returns true when a PostgreSQL statement may return rows with typed columns worth preparing.
/// Utility/DDL/transaction control statements cannot be prepared or never return data rows.
fn should_prepare_pg_statement(sql: &str) -> bool {
    let s = strip_leading_pg_comments(sql);
    if s.is_empty() {
        return false;
    }
    let first: String = s
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect::<String>()
        .to_ascii_uppercase();
    !matches!(
        first.as_str(),
        "CREATE"
            | "ALTER"
            | "DROP"
            | "SET"
            | "RESET"
            | "BEGIN"
            | "START"
            | "COMMIT"
            | "END"
            | "ROLLBACK"
            | "ABORT"
            | "SAVEPOINT"
            | "RELEASE"
            | "TRUNCATE"
            | "VACUUM"
            | "ANALYZE"
            | "REINDEX"
            | "GRANT"
            | "REVOKE"
            | "COMMENT"
            | "CLUSTER"
            | "DISCARD"
            | "LOCK"
            | "LISTEN"
            | "UNLISTEN"
            | "NOTIFY"
    )
}

#[async_trait]
impl Session for PostgresSession {
    async fn ping(&self) -> Result<u64> {
        let start = Instant::now();
        let client = self.client_for(None).await?;
        let _ = client.simple_query("SELECT 1").await?;
        Ok(start.elapsed().as_millis() as u64)
    }

    async fn server_version(&self) -> Result<String> {
        let client = self.client_for(None).await?;
        let row = client.query_one("SELECT version()", &[]).await?;
        Ok(row.get(0))
    }

    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>> {
        let client = self.client_for(None).await?;
        let rows = client
            .query(
                "SELECT datname, pg_encoding_to_char(encoding), datcollate \
                 FROM pg_database WHERE datistemplate = false ORDER BY datname",
                &[],
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| DatabaseInfo {
                name: r.get(0),
                charset: r.get(1),
                collation: r.get(2),
            })
            .collect())
    }

    async fn list_schemas(&self, database: Option<&str>) -> Result<Vec<SchemaInfo>> {
        let client = self.client_for(database).await?;
        let rows = client
            .query(
                "SELECT nspname, pg_get_userbyid(nspowner) \
                 FROM pg_namespace \
                 WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema' \
                 ORDER BY nspname",
                &[],
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| SchemaInfo {
                name: r.get(0),
                owner: r.get(1),
            })
            .collect())
    }

    async fn list_objects(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
    ) -> Result<Vec<ObjectSummary>> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        match kind {
            ObjectKind::Table => {
                let rows = client
                    .query(
                        "SELECT c.relname, \
                                GREATEST(c.reltuples::bigint, 0), \
                                pg_total_relation_size(c.oid), \
                                obj_description(c.oid, 'pg_class') \
                         FROM pg_class c \
                         JOIN pg_namespace n ON n.oid = c.relnamespace \
                         WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') \
                         ORDER BY c.relname",
                        &[&sc],
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| ObjectSummary {
                        name: r.get(0),
                        kind: ObjectKind::Table,
                        schema: Some(sc.to_owned()),
                        row_count: r.get::<_, Option<i64>>(1).map(|v| v.max(0) as u64),
                        data_length: r.get::<_, Option<i64>>(2).map(|v| v.max(0) as u64),
                        engine: Some("PostgreSQL".to_owned()),
                        comment: r.get(3),
                        updated_at: None,
                    })
                    .collect())
            }
            ObjectKind::View => {
                let rows = client
                    .query(
                        "SELECT c.relname, obj_description(c.oid, 'pg_class') \
                         FROM pg_class c \
                         JOIN pg_namespace n ON n.oid = c.relnamespace \
                         WHERE n.nspname = $1 AND c.relkind IN ('v', 'm') \
                         ORDER BY c.relname",
                        &[&sc],
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| ObjectSummary {
                        name: r.get(0),
                        kind: ObjectKind::View,
                        schema: Some(sc.to_owned()),
                        row_count: None,
                        data_length: None,
                        engine: None,
                        comment: r.get(1),
                        updated_at: None,
                    })
                    .collect())
            }
            ObjectKind::Function | ObjectKind::Procedure => {
                let prokind = if kind == ObjectKind::Function { "f" } else { "p" };
                let rows = client
                    .query(
                        "SELECT p.proname, obj_description(p.oid, 'pg_proc') \
                         FROM pg_proc p \
                         JOIN pg_namespace n ON n.oid = p.pronamespace \
                         WHERE n.nspname = $1 AND p.prokind::text = $2 \
                         ORDER BY p.proname",
                        &[&sc, &prokind],
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| ObjectSummary {
                        name: r.get(0),
                        kind,
                        schema: Some(sc.to_owned()),
                        row_count: None,
                        data_length: None,
                        engine: None,
                        comment: r.get(1),
                        updated_at: None,
                    })
                    .collect())
            }
            ObjectKind::Trigger => {
                let rows = client
                    .query(
                        "SELECT DISTINCT trigger_name FROM information_schema.triggers \
                         WHERE trigger_schema = $1 ORDER BY trigger_name",
                        &[&sc],
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|r| ObjectSummary {
                        name: r.get(0),
                        kind: ObjectKind::Trigger,
                        schema: Some(sc.to_owned()),
                        row_count: None,
                        data_length: None,
                        engine: None,
                        comment: None,
                        updated_at: None,
                    })
                    .collect())
            }
            ObjectKind::Event => Ok(Vec::new()),
        }
    }

    async fn describe_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<TableMetadata> {
        let db_name = self.resolve_database(database).to_owned();
        let client = self.client_for(Some(&db_name)).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");

        let pk_rows = client
            .query(
                "SELECT a.attname \
                 FROM pg_index i \
                 JOIN pg_class c ON c.oid = i.indrelid \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) \
                 WHERE n.nspname = $1 AND c.relname = $2 AND i.indisprimary",
                &[&sc, &table],
            )
            .await?;
        let pk_cols: std::collections::HashSet<String> =
            pk_rows.into_iter().map(|r| r.get::<_, String>(0)).collect();

        let col_rows = client
            .query(
                "SELECT a.attname, \
                        pg_catalog.format_type(a.atttypid, a.atttypmod), \
                        NOT a.attnotnull, \
                        pg_get_expr(d.adbin, d.adrelid), \
                        col_description(a.attrelid, a.attnum), \
                        a.attnum::int, \
                        a.attidentity::text \
                 FROM pg_attribute a \
                 JOIN pg_class c ON c.oid = a.attrelid \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
                 WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped \
                 ORDER BY a.attnum",
                &[&sc, &table],
            )
            .await?;

        let columns: Vec<ColumnInfo> = col_rows
            .into_iter()
            .map(|r| {
                let name: String = r.get(0);
                let default_value: Option<String> = r.get(3);
                let identity: String = r.get(6);
                let auto_increment = identity == "a"
                    || identity == "d"
                    || default_value
                        .as_deref()
                        .map(|d| d.starts_with("nextval("))
                        .unwrap_or(false);
                ColumnInfo {
                    primary_key: pk_cols.contains(&name),
                    name,
                    data_type: r.get(1),
                    nullable: r.get(2),
                    auto_increment,
                    default_value,
                    comment: r.get(4),
                    ordinal: r.get::<_, i32>(5) as u32,
                }
            })
            .collect();

        let idx_rows = client
            .query(
                "SELECT ic.relname, i.indisunique, i.indisprimary, am.amname, \
                        ARRAY(SELECT a.attname FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) \
                              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum \
                              ORDER BY k.ord) \
                 FROM pg_index i \
                 JOIN pg_class tc ON tc.oid = i.indrelid \
                 JOIN pg_namespace tn ON tn.oid = tc.relnamespace \
                 JOIN pg_class ic ON ic.oid = i.indexrelid \
                 JOIN pg_am am ON am.oid = ic.relam \
                 WHERE tn.nspname = $1 AND tc.relname = $2 \
                 ORDER BY ic.relname",
                &[&sc, &table],
            )
            .await?;

        let indexes = idx_rows
            .into_iter()
            .map(|r| IndexInfo {
                name: r.get(0),
                unique: r.get(1),
                primary: r.get(2),
                method: Some(r.get(3)),
                columns: r.get(4),
            })
            .collect();

        let fk_rows = client
            .query(
                "SELECT con.conname, \
                        rn.nspname, \
                        rc.relname, \
                        ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) \
                              JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum \
                              ORDER BY k.ord), \
                        ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord) \
                              JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum \
                              ORDER BY k.ord) \
                 FROM pg_constraint con \
                 JOIN pg_class tc ON tc.oid = con.conrelid \
                 JOIN pg_namespace tn ON tn.oid = tc.relnamespace \
                 JOIN pg_class rc ON rc.oid = con.confrelid \
                 JOIN pg_namespace rn ON rn.oid = rc.relnamespace \
                 WHERE tn.nspname = $1 AND tc.relname = $2 AND con.contype = 'f' \
                 ORDER BY con.conname",
                &[&sc, &table],
            )
            .await?;

        let foreign_keys = fk_rows
            .into_iter()
            .map(|r| ForeignKeyInfo {
                name: r.get(0),
                ref_schema: Some(r.get(1)),
                ref_table: r.get(2),
                columns: r.get(3),
                ref_columns: r.get(4),
                on_update: None,
                on_delete: None,
            })
            .collect();

        let chk_rows = client
            .query(
                "SELECT con.conname, pg_get_constraintdef(con.oid) \
                 FROM pg_constraint con \
                 JOIN pg_class tc ON tc.oid = con.conrelid \
                 JOIN pg_namespace tn ON tn.oid = tc.relnamespace \
                 WHERE tn.nspname = $1 AND tc.relname = $2 AND con.contype = 'c' \
                 ORDER BY con.conname",
                &[&sc, &table],
            )
            .await?;
        let checks = chk_rows
            .into_iter()
            .map(|r| CheckConstraintInfo {
                name: r.get(0),
                expression: r.get(1),
            })
            .collect();

        let trig_rows = client
            .query(
                "SELECT tgname, pg_get_triggerdef(t.oid) \
                 FROM pg_trigger t \
                 JOIN pg_class c ON c.oid = t.tgrelid \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relname = $2 AND NOT t.tgisinternal \
                 ORDER BY tgname",
                &[&sc, &table],
            )
            .await?;
        let triggers = trig_rows
            .into_iter()
            .map(|r| navidog_db::TriggerInfo {
                name: r.get(0),
                timing: String::new(),
                event: String::new(),
                body: r.get(1),
            })
            .collect();

        let comment: Option<String> = client
            .query_opt(
                "SELECT obj_description(c.oid, 'pg_class') \
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relname = $2",
                &[&sc, &table],
            )
            .await?
            .and_then(|r| r.get(0));

        Ok(TableMetadata {
            dialect: Dialect::Postgres,
            database: Some(db_name),
            schema: Some(sc.to_owned()),
            name: table.to_owned(),
            engine: Some("PostgreSQL".to_owned()),
            charset: Some("UTF8".to_owned()),
            collation: None,
            comment,
            columns,
            indexes,
            foreign_keys,
            checks,
            triggers,
        })
    }

    async fn object_ddl(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<String> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        match kind {
            ObjectKind::View => {
                let row = client
                    .query_opt(
                        "SELECT pg_get_viewdef(c.oid, true) \
                         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                         WHERE n.nspname = $1 AND c.relname = $2",
                        &[&sc, &name],
                    )
                    .await?;
                Ok(row
                    .map(|r| {
                        format!(
                            "CREATE OR REPLACE VIEW {} AS\n{};",
                            quote_table(Dialect::Postgres, Some(sc), name),
                            r.get::<_, String>(0)
                        )
                    })
                    .unwrap_or_default())
            }
            ObjectKind::Function | ObjectKind::Procedure => {
                let row = client
                    .query_opt(
                        "SELECT pg_get_functiondef(p.oid) \
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
                         WHERE n.nspname = $1 AND p.proname = $2 LIMIT 1",
                        &[&sc, &name],
                    )
                    .await?;
                Ok(row.map(|r| r.get(0)).unwrap_or_default())
            }
            ObjectKind::Table => {
                let meta = self.describe_table(database, Some(sc), name).await?;
                let mut lines = Vec::new();
                for col in &meta.columns {
                    let mut def = format!(
                        "  {} {}",
                        quote_ident(Dialect::Postgres, &col.name),
                        col.data_type
                    );
                    if !col.nullable {
                        def.push_str(" NOT NULL");
                    }
                    if let Some(d) = &col.default_value {
                        def.push_str(&format!(" DEFAULT {d}"));
                    }
                    lines.push(def);
                }
                let pks: Vec<String> = meta
                    .columns
                    .iter()
                    .filter(|c| c.primary_key)
                    .map(|c| quote_ident(Dialect::Postgres, &c.name))
                    .collect();
                if !pks.is_empty() {
                    lines.push(format!("  PRIMARY KEY ({})", pks.join(", ")));
                }
                Ok(format!(
                    "CREATE TABLE {} (\n{}\n);",
                    quote_table(Dialect::Postgres, Some(sc), name),
                    lines.join(",\n")
                ))
            }
            ObjectKind::Trigger => {
                let row = client
                    .query_opt(
                        "SELECT pg_get_triggerdef(t.oid) \
                         FROM pg_trigger t \
                         JOIN pg_class c ON c.oid = t.tgrelid \
                         JOIN pg_namespace n ON n.oid = c.relnamespace \
                         WHERE n.nspname = $1 AND t.tgname = $2 LIMIT 1",
                        &[&sc, &name],
                    )
                    .await?;
                Ok(row.map(|r| r.get(0)).unwrap_or_default())
            }
            ObjectKind::Event => Ok(String::new()),
        }
    }

    async fn read_page(&self, req: &TableReadRequest) -> Result<PageResult> {
        self.read_page_with_meta(req, None).await
    }

    async fn read_page_with_meta(
        &self,
        req: &TableReadRequest,
        cached_meta: Option<&TableMetadata>,
    ) -> Result<PageResult> {
        let start = Instant::now();
        let db = req.database.as_deref();
        let client = self.client_for(db).await?;
        let sc = req.schema.as_deref().filter(|s| !s.is_empty()).unwrap_or("public");
        let owned_meta;
        let meta = match cached_meta {
            Some(m) => Some(m),
            None => {
                owned_meta = self.describe_table(db, Some(sc), &req.table).await.ok();
                owned_meta.as_ref()
            }
        };
        let fk_cols: std::collections::HashSet<String> = meta
            .as_ref()
            .map(|m| {
                m.foreign_keys
                    .iter()
                    .flat_map(|fk| fk.columns.iter().cloned())
                    .collect()
            })
            .unwrap_or_default();

        let target = quote_table(Dialect::Postgres, Some(sc), &req.table);
        let where_sql = build_where_clause(
            Dialect::Postgres,
            req.raw_where.as_deref(),
            &req.filters,
            req.filter_combinator,
        );
        let order_sql = build_order_by(Dialect::Postgres, &req.sorts);
        let page_size = req.page_size.clamp(1, 50_000);
        let offset = req.page.saturating_mul(page_size);

        let mut select_sql = format!("SELECT * FROM {target}");
        let mut count_sql = format!("SELECT COUNT(*) FROM {target}");
        if let Some(w) = &where_sql {
            select_sql.push_str(&format!(" WHERE {w}"));
            count_sql.push_str(&format!(" WHERE {w}"));
        }
        if let Some(o) = &order_sql {
            select_sql.push_str(&format!(" ORDER BY {o}"));
        }
        select_sql.push_str(&format!(" LIMIT {page_size} OFFSET {offset}"));

        let total_rows = client
            .query_one(&count_sql, &[])
            .await
            .ok()
            .map(|r| r.get::<_, i64>(0).max(0) as u64);

        let msgs = client.simple_query(&select_sql).await?;
        let mut columns: Vec<ResultColumn> = Vec::new();
        let mut rows: Vec<Vec<CellValue>> = Vec::new();

        for msg in msgs {
            match msg {
                SimpleQueryMessage::RowDescription(desc) => {
                    columns = desc
                        .iter()
                        .map(|c| {
                            let name = c.name().to_owned();
                            let col_meta = meta
                                .as_ref()
                                .and_then(|m| m.columns.iter().find(|mc| mc.name == name));
                            ResultColumn {
                                primary_key: col_meta.map(|m| m.primary_key).unwrap_or(false),
                                foreign_key: fk_cols.contains(&name),
                                nullable: col_meta.map(|m| m.nullable).unwrap_or(true),
                                data_type: col_meta
                                    .map(|m| m.data_type.clone())
                                    .unwrap_or_default(),
                                comment: col_meta.and_then(|m| m.comment.clone()),
                                name,
                            }
                        })
                        .collect();
                }
                SimpleQueryMessage::Row(r) => {
                    let row_cells = (0..r.len())
                        .map(|i| {
                            pg_simple_cell(r.get(i), columns.get(i).map(|c| c.data_type.as_str()))
                        })
                        .collect();
                    rows.push(row_cells);
                }
                _ => {}
            }
        }

        if columns.is_empty()
            && let Some(m) = &meta
        {
            columns = m
                .columns
                .iter()
                .map(|c| ResultColumn {
                    name: c.name.clone(),
                    data_type: c.data_type.clone(),
                    primary_key: c.primary_key,
                    foreign_key: fk_cols.contains(&c.name),
                    nullable: c.nullable,
                    comment: c.comment.clone(),
                })
                .collect();
        }

        Ok(PageResult {
            columns,
            rows,
            total_rows,
            elapsed_ms: start.elapsed().as_millis() as u64,
            executed_sql: select_sql,
        })
    }

    async fn apply_changes(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        changes: &[RowChange],
    ) -> Result<Vec<String>> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let stmts = build_row_change_sql(Dialect::Postgres, Some(sc), table, changes)?;
        client.batch_execute("BEGIN;").await?;
        for sql in &stmts {
            if let Err(err) = client.batch_execute(sql).await {
                let _ = client.batch_execute("ROLLBACK;").await;
                return Err(err).with_context(|| format!("failed executing: {sql}"));
            }
        }
        client.batch_execute("COMMIT;").await?;
        Ok(stmts)
    }

    async fn execute_sql(&self, database: Option<&str>, sql: &str) -> Result<QueryExecution> {
        let total_start = Instant::now();
        let db_name = self.resolve_database(database).to_owned();
        let client = self.client_for(Some(&db_name)).await?;
        *self.last_database.lock().await = db_name.clone();

        let statements = split_pg_statements(sql);
        let mut results = Vec::new();

        for stmt_sql in statements {
            let start = Instant::now();
            let tx_action = classify_pg_tx_stmt(&stmt_sql);
            let _tx_guard = if tx_action != PgTxAction::None {
                Some(self.tx_gate.lock().await)
            } else {
                None
            };
            let mut claimed_tx = false;
            if tx_action == PgTxAction::Begin {
                claimed_tx = self
                    .active_tx_dbs
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(db_name.clone());
            }
            // Prepare only to enrich column type metadata when PostgreSQL supports it;
            // skip the round-trip for utility/DDL/tx statements that cannot be prepared or return no rows.
            let prepared_types: Option<Vec<String>> = if should_prepare_pg_statement(&stmt_sql) {
                client
                    .prepare(&stmt_sql)
                    .await
                    .ok()
                    .filter(|s| !s.columns().is_empty())
                    .map(|s| {
                        s.columns()
                            .iter()
                            .map(|c| pg_type_display_name(c.type_()))
                            .collect()
                    })
            } else {
                None
            };

            let msgs = match client.simple_query(&stmt_sql).await {
                Ok(msgs) => msgs,
                Err(err) => {
                    if claimed_tx {
                        self.active_tx_dbs
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .remove(&db_name);
                    }
                    return Err(err.into());
                }
            };
            if tx_action == PgTxAction::End {
                self.active_tx_dbs
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&db_name);
            }
            drop(_tx_guard);
            let mut cur_cols: Vec<ResultColumn> = Vec::new();
            let mut cur_rows: Vec<Vec<CellValue>> = Vec::new();
            let mut produced_any = false;

            for msg in msgs {
                match msg {
                    SimpleQueryMessage::RowDescription(desc) => {
                        cur_cols = desc
                            .iter()
                            .enumerate()
                            .map(|(idx, c)| ResultColumn {
                                name: c.name().to_owned(),
                                data_type: prepared_types
                                    .as_ref()
                                    .and_then(|tys| tys.get(idx))
                                    .cloned()
                                    .unwrap_or_default(),
                                primary_key: false,
                                foreign_key: false,
                                nullable: true,
                                comment: None,
                            })
                            .collect();
                        cur_rows.clear();
                    }
                    SimpleQueryMessage::Row(r) => {
                        let cells = (0..r.len())
                            .map(|i| {
                                pg_simple_cell(
                                    r.get(i),
                                    cur_cols.get(i).map(|c| c.data_type.as_str()),
                                )
                            })
                            .collect();
                        cur_rows.push(cells);
                    }
                    SimpleQueryMessage::CommandComplete(affected) => {
                        produced_any = true;
                        let elapsed_ms = start.elapsed().as_millis() as u64;
                        if !cur_cols.is_empty() {
                            let count = cur_rows.len() as u64;
                            results.push(QueryResultSet {
                                statement: stmt_sql.clone(),
                                columns: std::mem::take(&mut cur_cols),
                                rows: std::mem::take(&mut cur_rows),
                                affected_rows: count,
                                elapsed_ms,
                                message: format!("{count} row(s) returned"),
                                editable_table: None,
                                editable_schema: None,
                            });
                        } else {
                            results.push(QueryResultSet {
                                statement: stmt_sql.clone(),
                                columns: Vec::new(),
                                rows: Vec::new(),
                                affected_rows: affected,
                                elapsed_ms,
                                message: if affected > 0 {
                                    format!("{affected} row(s) affected")
                                } else {
                                    "Command completed".to_owned()
                                },
                                editable_table: None,
                                editable_schema: None,
                            });
                        }
                    }
                    _ => {}
                }
            }

            if !produced_any {
                results.push(QueryResultSet {
                    statement: stmt_sql,
                    columns: cur_cols,
                    rows: cur_rows,
                    affected_rows: 0,
                    elapsed_ms: start.elapsed().as_millis() as u64,
                    message: "Command completed".to_owned(),
                    editable_table: None,
                    editable_schema: None,
                });
            }
        }

        Ok(QueryExecution {
            results,
            total_elapsed_ms: total_start.elapsed().as_millis() as u64,
        })
    }

    async fn explain_sql(&self, database: Option<&str>, sql: &str) -> Result<QueryResultSet> {
        let explain = format!(
            "EXPLAIN (ANALYZE false, FORMAT TEXT) {}",
            sql.trim().trim_end_matches(';')
        );
        let exec = self.execute_sql(database, &explain).await?;
        exec.results
            .into_iter()
            .next()
            .ok_or_else(|| anyhow!("EXPLAIN produced no output"))
    }

    async fn begin_tx(&self) -> Result<()> {
        let _tx_guard = self.tx_gate.lock().await;
        let db = self.last_database.lock().await.clone();
        // Protect the transaction database before connecting or issuing BEGIN so no concurrent
        // pool insertion can evict this client during transaction startup.
        let inserted = self
            .active_tx_dbs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(db.clone());
        let res: Result<()> = async {
            let client = self.client_for(Some(&db)).await?;
            client.batch_execute("BEGIN;").await?;
            Ok(())
        }
        .await;
        if res.is_err() && inserted {
            self.active_tx_dbs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&db);
        }
        res
    }

    async fn commit_tx(&self) -> Result<()> {
        let _tx_guard = self.tx_gate.lock().await;
        let db = self.resolve_tx_target_db().await;
        let client = self.client_for(Some(&db)).await?;
        client.batch_execute("COMMIT;").await?;
        self.active_tx_dbs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&db);
        Ok(())
    }

    async fn rollback_tx(&self) -> Result<()> {
        let _tx_guard = self.tx_gate.lock().await;
        let db = self.resolve_tx_target_db().await;
        let client = self.client_for(Some(&db)).await?;
        let res = client.batch_execute("ROLLBACK;").await;
        self.active_tx_dbs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&db);
        res?;
        Ok(())
    }

    async fn maintain_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        action: MaintenanceAction,
    ) -> Result<MaintenanceOutput> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let target = quote_table(Dialect::Postgres, Some(sc), table);
        let sql = match action {
            MaintenanceAction::Analyze => format!("ANALYZE {target};"),
            MaintenanceAction::Vacuum | MaintenanceAction::Optimize => {
                format!("VACUUM (ANALYZE) {target};")
            }
            MaintenanceAction::Reindex => format!("REINDEX TABLE {target};"),
            MaintenanceAction::Check
            | MaintenanceAction::Repair
            | MaintenanceAction::IntegrityCheck => {
                bail!("{action:?} is not supported directly by PostgreSQL")
            }
        };
        let start = Instant::now();
        client.batch_execute(&sql).await?;
        Ok(MaintenanceOutput {
            action,
            sql,
            succeeded: true,
            lines: vec!["OK".to_owned()],
            elapsed_ms: start.elapsed().as_millis() as u64,
        })
    }

    async fn create_database(
        &self,
        name: &str,
        charset: Option<&str>,
        collation: Option<&str>,
    ) -> Result<()> {
        let client = self.client_for(None).await?;
        let mut sql = format!("CREATE DATABASE {}", quote_ident(Dialect::Postgres, name));
        if let Some(enc) = charset.filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" ENCODING '{enc}'"));
        }
        if let Some(col) = collation.filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" LC_COLLATE '{col}'"));
        }
        client.batch_execute(&sql).await?;
        Ok(())
    }

    async fn create_schema(
        &self,
        database: Option<&str>,
        name: &str,
        owner: Option<&str>,
    ) -> Result<()> {
        let client = self.client_for(database).await?;
        let mut sql = format!("CREATE SCHEMA {}", quote_ident(Dialect::Postgres, name));
        if let Some(o) = owner.filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" AUTHORIZATION {}", quote_ident(Dialect::Postgres, o)));
        }
        client.batch_execute(&sql).await?;
        Ok(())
    }

    async fn drop_object(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<()> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let target = quote_table(Dialect::Postgres, Some(sc), name);
        let kw = match kind {
            ObjectKind::Table => "TABLE",
            ObjectKind::View => "VIEW",
            ObjectKind::Function => "FUNCTION",
            ObjectKind::Procedure => "PROCEDURE",
            _ => bail!("unsupported PostgreSQL drop object kind {kind:?}"),
        };
        client
            .batch_execute(&format!("DROP {kw} IF EXISTS {target};"))
            .await?;
        Ok(())
    }

    async fn rename_object(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        old_name: &str,
        new_name: &str,
    ) -> Result<()> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let src = quote_table(Dialect::Postgres, Some(sc), old_name);
        let dst = quote_ident(Dialect::Postgres, new_name);
        let kw = match kind {
            ObjectKind::Table => "TABLE",
            ObjectKind::View => "VIEW",
            _ => bail!("PostgreSQL direct rename only supported for tables and views"),
        };
        client
            .batch_execute(&format!("ALTER {kw} {src} RENAME TO {dst};"))
            .await?;
        Ok(())
    }

    async fn duplicate_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        source: &str,
        target: &str,
        with_data: bool,
    ) -> Result<()> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let src = quote_table(Dialect::Postgres, Some(sc), source);
        let dst = quote_table(Dialect::Postgres, Some(sc), target);
        client
            .batch_execute(&format!(
                "CREATE TABLE {dst} (LIKE {src} INCLUDING ALL);"
            ))
            .await?;
        if with_data {
            client
                .batch_execute(&format!("INSERT INTO {dst} SELECT * FROM {src};"))
                .await?;
        }
        Ok(())
    }

    async fn truncate_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let target = quote_table(Dialect::Postgres, Some(sc), table);
        client
            .batch_execute(&format!("TRUNCATE TABLE {target};"))
            .await?;
        Ok(())
    }

    async fn empty_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()> {
        let client = self.client_for(database).await?;
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let target = quote_table(Dialect::Postgres, Some(sc), table);
        client
            .batch_execute(&format!("DELETE FROM {target};"))
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_pg_script_with_dollar_quoted_functions() {
        let sql = r#"
            CREATE FUNCTION f() RETURNS int AS $$
            BEGIN
                RETURN 1;
            END;
            $$ LANGUAGE plpgsql;
            SELECT f();
        "#;
        let stmts = split_pg_statements(sql);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains("RETURN 1;"));
        assert_eq!(stmts[1], "SELECT f()");
    }

    #[test]
    fn decodes_pg_simple_query_types_without_losing_values() {
        assert_eq!(
            pg_simple_cell(Some("2026-01-15 08:30:00+00"), Some("timestamp with time zone")),
            CellValue::Text("2026-01-15 08:30:00+00".to_owned())
        );
        assert_eq!(
            pg_simple_cell(Some("12345.67"), Some("numeric(10,2)")),
            CellValue::Text("12345.67".to_owned())
        );
        assert_eq!(
            pg_simple_cell(Some("t"), Some("boolean")),
            CellValue::Bool(true)
        );
        assert_eq!(
            pg_simple_cell(Some("42"), Some("bigint")),
            CellValue::Int(42)
        );
        assert_eq!(
            pg_simple_cell(Some(r#"{"a":1}"#), Some("jsonb")),
            CellValue::Json(r#"{"a":1}"#.to_owned())
        );
        assert_eq!(
            pg_simple_cell(Some("\\xdeadbeef"), Some("bytea")),
            CellValue::Bytes(vec![0xde, 0xad, 0xbe, 0xef])
        );
        assert_eq!(pg_simple_cell(None, Some("timestamptz")), CellValue::Null);
    }

    #[tokio::test]
    #[ignore = "requires Docker PostgreSQL instance from docker-compose.yml on localhost:15432"]
    async fn live_postgres_integration() {
        let mut cfg = ConnectionConfig::new("Docker PG", Dialect::Postgres);
        cfg.host = "127.0.0.1".into();
        cfg.port = 15432;
        cfg.username = "navidog".into();
        cfg.database = Some("navidog_test".into());
        let session = PostgresDriver
            .connect(
                &cfg,
                &ConnectSecrets {
                    db_password: Some("navidog_password".into()),
                    ssh_secret: None,
                },
            )
            .await
            .unwrap();
        assert!(session.ping().await.is_ok());
        let schemas = session.list_schemas(Some("navidog_test")).await.unwrap();
        assert!(schemas.iter().any(|s| s.name == "public"));

        // Verify database isolation and rich PostgreSQL type decoding via simple_query.
        session
            .execute_sql(
                Some("navidog_test"),
                "DROP TABLE IF EXISTS public.navidog_it; \
                 CREATE TABLE public.navidog_it (\
                   id SERIAL PRIMARY KEY, \
                   name TEXT NOT NULL, \
                   amount NUMERIC(10,2) NOT NULL, \
                   created_at TIMESTAMPTZ NOT NULL DEFAULT '2026-01-15 08:30:00+00', \
                   ref_id UUID NOT NULL DEFAULT 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', \
                   client_ip INET NOT NULL DEFAULT '192.168.1.10', \
                   dob DATE NOT NULL DEFAULT '2000-05-01', \
                   span INTERVAL NOT NULL DEFAULT '2 days 03:00:00', \
                   tags TEXT[] NOT NULL DEFAULT ARRAY['vip','beta'], \
                   meta JSONB NOT NULL DEFAULT '{\"k\":1}'::jsonb, \
                   raw BYTEA NOT NULL DEFAULT '\\xdeadbeef'::bytea\
                 ); \
                 INSERT INTO public.navidog_it (name, amount) VALUES ('alpha', 19.95), ('beta', 0.50);",
            )
            .await
            .unwrap();

        let pg_tables = session
            .list_objects(Some("postgres"), Some("public"), ObjectKind::Table)
            .await
            .unwrap();
        assert!(
            !pg_tables.iter().any(|t| t.name == "navidog_it"),
            "postgres database must not show tables from navidog_test"
        );

        let meta = session
            .describe_table(Some("navidog_test"), Some("public"), "navidog_it")
            .await
            .unwrap();
        assert_eq!(meta.columns.len(), 11);
        assert_eq!(meta.database.as_deref(), Some("navidog_test"));

        let page = session
            .read_page(&TableReadRequest {
                database: Some("navidog_test".into()),
                schema: Some("public".into()),
                table: "navidog_it".into(),
                page: 0,
                page_size: 10,
                raw_where: None,
                filters: vec![],
                filter_combinator: navidog_db::FilterCombinator::And,
                sorts: vec![],
            })
            .await
            .unwrap();
        assert_eq!(page.rows.len(), 2);
        assert_eq!(page.rows[0][2], CellValue::Text("19.95".into()));
        assert!(matches!(&page.rows[0][3], CellValue::Text(ts) if ts.contains("2026-01-15")));
        assert_eq!(
            page.rows[0][4],
            CellValue::Text("a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11".into())
        );
        assert_eq!(page.rows[0][5], CellValue::Text("192.168.1.10".into()));
        assert_eq!(page.rows[0][6], CellValue::Text("2000-05-01".into()));
        assert!(matches!(&page.rows[0][7], CellValue::Text(s) if s.contains("2 days")));
        assert_eq!(page.rows[0][8], CellValue::Text("{vip,beta}".into()));
        assert_eq!(page.rows[0][9], CellValue::Json("{\"k\": 1}".into()));
        assert_eq!(page.rows[0][10], CellValue::Bytes(vec![0xde, 0xad, 0xbe, 0xef]));

        let maint = session
            .maintain_table(
                Some("navidog_test"),
                Some("public"),
                "navidog_it",
                MaintenanceAction::Analyze,
            )
            .await
            .unwrap();
        assert!(maint.succeeded);
        session
            .drop_object(
                Some("navidog_test"),
                Some("public"),
                ObjectKind::Table,
                "navidog_it",
            )
            .await
            .unwrap();
    }

    #[test]
    fn skips_speculative_prepare_for_ddl_and_tx_statements() {
        assert!(should_prepare_pg_statement("SELECT * FROM users"));
        assert!(should_prepare_pg_statement("(SELECT 1) UNION (SELECT 2)"));
        assert!(should_prepare_pg_statement("-- lead comment\nWITH cte AS (SELECT 1) SELECT * FROM cte"));
        assert!(should_prepare_pg_statement("/* block */ INSERT INTO t VALUES (1) RETURNING id"));
        assert!(!should_prepare_pg_statement("   -- only a comment\n"));
        assert!(!should_prepare_pg_statement("CREATE TABLE t (id INT)"));
        assert!(!should_prepare_pg_statement("-- tx\nBEGIN"));
        assert!(!should_prepare_pg_statement("SET search_path TO public"));
        assert!(!should_prepare_pg_statement("ALTER TABLE t ADD COLUMN x INT"));
        assert!(!should_prepare_pg_statement(
            "/* outer /* inner */ tail */ BEGIN"
        ));
        assert!(!should_prepare_pg_statement("ABORT;"));
    }

    #[test]
    fn classifies_pg_transaction_statements_with_nested_comments_savepoints_and_chaining() {
        assert_eq!(
            classify_pg_tx_stmt("/* outer /* inner */ tail */ BEGIN;"),
            PgTxAction::Begin
        );
        assert_eq!(
            classify_pg_tx_stmt("START TRANSACTION ISOLATION LEVEL SERIALIZABLE"),
            PgTxAction::Begin
        );
        assert_eq!(classify_pg_tx_stmt("COMMIT;"), PgTxAction::End);
        assert_eq!(classify_pg_tx_stmt("END WORK;"), PgTxAction::End);
        assert_eq!(classify_pg_tx_stmt("ABORT;"), PgTxAction::End);
        assert_eq!(classify_pg_tx_stmt("COMMIT AND NO CHAIN;"), PgTxAction::End);
        assert_eq!(
            classify_pg_tx_stmt("COMMIT /* chained */ AND CHAIN;"),
            PgTxAction::Begin
        );
        assert_eq!(
            classify_pg_tx_stmt("ROLLBACK TRANSACTION AND CHAIN;"),
            PgTxAction::Begin
        );
        assert_eq!(
            classify_pg_tx_stmt("ABORT AND CHAIN;"),
            PgTxAction::Begin
        );
        assert_eq!(
            classify_pg_tx_stmt("ROLLBACK\n  TO SAVEPOINT sp1;"),
            PgTxAction::None
        );
        assert_eq!(
            classify_pg_tx_stmt("ROLLBACK WORK /* keep tx */\n TO sp1;"),
            PgTxAction::None
        );
        assert_eq!(
            classify_pg_tx_stmt("COMMIT PREPARED 'tx_1';"),
            PgTxAction::None
        );
        assert_eq!(
            classify_pg_tx_stmt("ROLLBACK PREPARED 'tx_1';"),
            PgTxAction::None
        );
    }
}
