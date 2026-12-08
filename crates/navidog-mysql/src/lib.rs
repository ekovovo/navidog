use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use mysql_async::consts::{ColumnFlags, ColumnType};
use mysql_async::prelude::*;
use mysql_async::{Column, Conn, OptsBuilder, Pool, PoolConstraints, PoolOpts, SslOpts, Value};
use navidog_core::{ConnectionConfig, Dialect, SslMode};
use navidog_db::{
    CellValue, CheckConstraintInfo, ColumnInfo, ConnectSecrets, DatabaseInfo, Driver,
    ForeignKeyInfo, IndexInfo, MaintenanceAction, MaintenanceOutput, ObjectKind, ObjectSummary,
    PageResult, QueryExecution, QueryResultSet, ResultColumn, RowChange, SchemaInfo, Session,
    SshTunnel, TableMetadata, TableReadRequest, TriggerInfo, build_order_by, build_row_change_sql,
    build_where_clause, quote_ident, quote_table,
};
use tokio::sync::Mutex;

/// MySQL / MariaDB async driver with optional SSH bastion tunnel and TLS.
pub struct MySqlDriver;

#[async_trait]
impl Driver for MySqlDriver {
    async fn connect(
        &self,
        config: &ConnectionConfig,
        secrets: &ConnectSecrets,
    ) -> Result<Box<dyn Session>> {
        let dialect = match config.dialect {
            Dialect::MariaDb => Dialect::MariaDb,
            _ => Dialect::MySql,
        };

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

        let mut opts = OptsBuilder::default()
            .ip_or_hostname(host)
            .tcp_port(port)
            .user(if config.username.is_empty() {
                None
            } else {
                Some(config.username.clone())
            })
            .pass(secrets.db_password.clone())
            .db_name(config.database.clone().filter(|d| !d.is_empty()));

        match config.ssl.mode {
            SslMode::Disable => {}
            SslMode::Prefer | SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => {
                let mut ssl = SslOpts::default();
                if matches!(config.ssl.mode, SslMode::Prefer | SslMode::Require) {
                    ssl = ssl.with_danger_accept_invalid_certs(true);
                }
                if !matches!(config.ssl.mode, SslMode::VerifyFull) {
                    ssl = ssl.with_danger_skip_domain_validation(true);
                }
                if let Some(ca) = config.ssl.ca_cert_path.as_deref().filter(|s| !s.is_empty()) {
                    ssl = ssl.with_root_certs(vec![PathBuf::from(ca).into()]);
                }
                opts = opts.ssl_opts(Some(ssl));
            }
        }

        let pool_opts = PoolOpts::default()
            .with_constraints(PoolConstraints::new(1, 8).unwrap());
        opts = opts.pool_opts(pool_opts);

        let pool = Pool::new(opts);
        // Verify connectivity eagerly so test-connection reports errors immediately.
        let mut conn = pool.get_conn().await.context("MySQL connection failed")?;
        let _: Option<i64> = conn.query_first("SELECT 1").await?;
        drop(conn);

        Ok(Box::new(MySqlSession {
            dialect,
            pool,
            default_database: config.database.clone(),
            pinned_tx_conn: Arc::new(Mutex::new(None)),
            _tunnel: tunnel,
        }))
    }
}

pub struct MySqlSession {
    dialect: Dialect,
    pool: Pool,
    default_database: Option<String>,
    pinned_tx_conn: Arc<Mutex<Option<Conn>>>,
    _tunnel: Option<SshTunnel>,
}

impl MySqlSession {
    async fn acquire_conn(&self, database: Option<&str>) -> Result<ConnGuard<'_>> {
        let mut pinned = self.pinned_tx_conn.lock().await;
        if pinned.is_some() {
            if let Some(db) = database.filter(|d| !d.is_empty()) {
                let sql = format!("USE {}", quote_ident(self.dialect, db));
                pinned.as_mut().unwrap().query_drop(sql).await?;
            }
            return Ok(ConnGuard::Pinned(pinned));
        }
        drop(pinned);

        let mut conn = self.pool.get_conn().await?;
        if let Some(db) = database
            .or(self.default_database.as_deref())
            .filter(|d| !d.is_empty())
        {
            let sql = format!("USE {}", quote_ident(self.dialect, db));
            conn.query_drop(sql).await?;
        }
        Ok(ConnGuard::Pooled(conn))
    }

    fn resolve_db<'a>(&'a self, database: Option<&'a str>, schema: Option<&'a str>) -> Result<&'a str> {
        schema
            .or(database)
            .or(self.default_database.as_deref())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("database name is required"))
    }
}

enum ConnGuard<'a> {
    Pooled(Conn),
    Pinned(tokio::sync::MutexGuard<'a, Option<Conn>>),
}

impl ConnGuard<'_> {
    fn conn_mut(&mut self) -> &mut Conn {
        match self {
            ConnGuard::Pooled(c) => c,
            ConnGuard::Pinned(guard) => guard.as_mut().expect("pinned tx conn exists"),
        }
    }
}

fn mysql_sql_type(ty: ColumnType, flags: ColumnFlags, charset: u16) -> String {
    use ColumnType::*;
    // Charset 63 is MySQL's `binary` collation: the column holds raw bytes, not text.
    let binary = charset == 63;
    let text_or = |text: &'static str, bytes: &'static str| if binary { bytes } else { text };
    let name = match ty {
        MYSQL_TYPE_TINY => "tinyint",
        MYSQL_TYPE_SHORT => "smallint",
        MYSQL_TYPE_INT24 => "mediumint",
        MYSQL_TYPE_LONG => "int",
        MYSQL_TYPE_LONGLONG => "bigint",
        MYSQL_TYPE_FLOAT => "float",
        MYSQL_TYPE_DOUBLE => "double",
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => "decimal",
        MYSQL_TYPE_TIMESTAMP | MYSQL_TYPE_TIMESTAMP2 => "timestamp",
        MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => "date",
        MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2 => "time",
        MYSQL_TYPE_DATETIME | MYSQL_TYPE_DATETIME2 => "datetime",
        MYSQL_TYPE_YEAR => "year",
        MYSQL_TYPE_BIT => "bit",
        MYSQL_TYPE_JSON => "json",
        MYSQL_TYPE_GEOMETRY => "geometry",
        MYSQL_TYPE_ENUM => "enum",
        MYSQL_TYPE_SET => "set",
        MYSQL_TYPE_VARCHAR | MYSQL_TYPE_VAR_STRING => text_or("varchar", "varbinary"),
        MYSQL_TYPE_STRING if flags.contains(ColumnFlags::ENUM_FLAG) => "enum",
        MYSQL_TYPE_STRING if flags.contains(ColumnFlags::SET_FLAG) => "set",
        MYSQL_TYPE_STRING => text_or("char", "binary"),
        MYSQL_TYPE_TINY_BLOB => text_or("tinytext", "tinyblob"),
        MYSQL_TYPE_BLOB => text_or("text", "blob"),
        MYSQL_TYPE_MEDIUM_BLOB => text_or("mediumtext", "mediumblob"),
        MYSQL_TYPE_LONG_BLOB => text_or("longtext", "longblob"),
        _ => return format!("{ty:?}"),
    };
    let numeric = matches!(
        ty,
        MYSQL_TYPE_TINY
            | MYSQL_TYPE_SHORT
            | MYSQL_TYPE_INT24
            | MYSQL_TYPE_LONG
            | MYSQL_TYPE_LONGLONG
            | MYSQL_TYPE_FLOAT
            | MYSQL_TYPE_DOUBLE
            | MYSQL_TYPE_DECIMAL
            | MYSQL_TYPE_NEWDECIMAL
    );
    if numeric && flags.contains(ColumnFlags::UNSIGNED_FLAG) {
        format!("{name} unsigned")
    } else {
        name.to_owned()
    }
}

fn text_or_bytes(bytes: Vec<u8>) -> CellValue {
    match String::from_utf8(bytes) {
        Ok(text) => CellValue::Text(text),
        Err(err) => CellValue::Bytes(err.into_bytes()),
    }
}

/// Text-protocol integers arrive as ASCII. `BIGINT UNSIGNED` fits in `u64`.
fn integer_text_cell(bytes: Vec<u8>, unsigned: bool) -> CellValue {
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(err) => return CellValue::Bytes(err.into_bytes()),
    };
    if unsigned {
        if let Ok(value) = text.parse::<u64>() {
            return CellValue::Uint(value);
        }
    } else if let Ok(value) = text.parse::<i64>() {
        return CellValue::Int(value);
    }
    CellValue::Text(text)
}

fn float_text_cell(bytes: Vec<u8>) -> CellValue {
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(err) => return CellValue::Bytes(err.into_bytes()),
    };
    text.parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
        .map(CellValue::Float)
        .unwrap_or(CellValue::Text(text))
}

/// Decodes a text-protocol `Value::Bytes` using the column type.
///
/// Non-string columns report charset 63 (`binary`) even when the payload is an
/// ASCII number or timestamp. Only real binary string/blob types stay as bytes.
fn mysql_bytes_to_cell(bytes: Vec<u8>, col: Option<&Column>) -> CellValue {
    let Some(col) = col else {
        return text_or_bytes(bytes);
    };
    use ColumnType::*;
    match col.column_type() {
        MYSQL_TYPE_BIT => {
            if !bytes.is_empty() && bytes.len() <= 8 {
                let value = bytes
                    .iter()
                    .fold(0u64, |acc, &byte| (acc << 8) | u64::from(byte));
                return CellValue::Uint(value);
            }
            CellValue::Bytes(bytes)
        }
        MYSQL_TYPE_JSON => match String::from_utf8(bytes) {
            Ok(text) => CellValue::Json(text),
            Err(err) => CellValue::Bytes(err.into_bytes()),
        },
        MYSQL_TYPE_GEOMETRY => CellValue::Bytes(bytes),
        MYSQL_TYPE_TINY | MYSQL_TYPE_SHORT | MYSQL_TYPE_INT24 | MYSQL_TYPE_LONG
        | MYSQL_TYPE_LONGLONG | MYSQL_TYPE_YEAR => {
            integer_text_cell(bytes, col.flags().contains(ColumnFlags::UNSIGNED_FLAG))
        }
        MYSQL_TYPE_FLOAT | MYSQL_TYPE_DOUBLE => float_text_cell(bytes),
        MYSQL_TYPE_VARCHAR
        | MYSQL_TYPE_VAR_STRING
        | MYSQL_TYPE_STRING
        | MYSQL_TYPE_TINY_BLOB
        | MYSQL_TYPE_BLOB
        | MYSQL_TYPE_MEDIUM_BLOB
        | MYSQL_TYPE_LONG_BLOB
            if col.character_set() == 63 =>
        {
            CellValue::Bytes(bytes)
        }
        // Decimal and temporal types are already formatted by the server.
        _ => text_or_bytes(bytes),
    }
}

fn mysql_value_to_cell(v: Value, col: Option<&Column>) -> CellValue {
    match v {
        Value::NULL => CellValue::Null,
        Value::Int(i) => CellValue::Int(i),
        Value::UInt(u) => CellValue::Uint(u),
        Value::Float(f) => CellValue::Float(f64::from(f)),
        Value::Double(d) => CellValue::Float(d),
        Value::Bytes(b) => mysql_bytes_to_cell(b, col),
        Value::Date(y, m, d, hh, mm, ss, us) => {
            if hh == 0 && mm == 0 && ss == 0 && us == 0 {
                CellValue::Text(format!("{y:04}-{m:02}-{d:02}"))
            } else if us == 0 {
                CellValue::Text(format!("{y:04}-{m:02}-{d:02} {hh:02}:{mm:02}:{ss:02}"))
            } else {
                CellValue::Text(format!(
                    "{y:04}-{m:02}-{d:02} {hh:02}:{mm:02}:{ss:02}.{us:06}"
                ))
            }
        }
        Value::Time(neg, days, hh, mm, ss, us) => {
            let sign = if neg { "-" } else { "" };
            let total_h = days * 24 + u32::from(hh);
            if us == 0 {
                CellValue::Text(format!("{sign}{total_h:02}:{mm:02}:{ss:02}"))
            } else {
                CellValue::Text(format!("{sign}{total_h:02}:{mm:02}:{ss:02}.{us:06}"))
            }
        }
    }
}

fn mysql_row_to_cells(row: mysql_async::Row) -> Vec<CellValue> {
    let cols = row.columns();
    row.unwrap()
        .into_iter()
        .enumerate()
        .map(|(idx, val)| mysql_value_to_cell(val, cols.get(idx)))
        .collect()
}

fn split_mysql_statements(sql: &str) -> Vec<String> {
    navidog_sql::split_statements(Dialect::MySql, sql)
        .into_iter()
        .map(|s| s.text)
        .collect()
}

#[async_trait]
impl Session for MySqlSession {
    async fn ping(&self) -> Result<u64> {
        let start = Instant::now();
        let mut guard = self.acquire_conn(None).await?;
        let _: Option<i64> = guard.conn_mut().query_first("SELECT 1").await?;
        Ok(start.elapsed().as_millis() as u64)
    }

    async fn server_version(&self) -> Result<String> {
        let mut guard = self.acquire_conn(None).await?;
        let ver: Option<String> = guard.conn_mut().query_first("SELECT VERSION()").await?;
        Ok(ver.unwrap_or_else(|| "MySQL".to_owned()))
    }

    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>> {
        let mut guard = self.acquire_conn(None).await?;
        let rows: Vec<(String, Option<String>, Option<String>)> = guard
            .conn_mut()
            .query(
                "SELECT SCHEMA_NAME, DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME \
                 FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME",
            )
            .await?;
        Ok(rows
            .into_iter()
            .map(|(name, charset, collation)| DatabaseInfo {
                name,
                charset,
                collation,
            })
            .collect())
    }

    async fn list_schemas(&self, _database: Option<&str>) -> Result<Vec<SchemaInfo>> {
        Ok(Vec::new())
    }

    async fn list_objects(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
    ) -> Result<Vec<ObjectSummary>> {
        let db = self.resolve_db(database, schema)?.to_owned();
        let mut guard = self.acquire_conn(Some(&db)).await?;

        match kind {
            ObjectKind::Table => {
                let rows: Vec<(
                    String,
                    Option<u64>,
                    Option<u64>,
                    Option<String>,
                    Option<String>,
                )> = guard
                    .conn_mut()
                    .exec(
                        "SELECT TABLE_NAME, TABLE_ROWS, DATA_LENGTH, ENGINE, TABLE_COMMENT \
                         FROM information_schema.TABLES \
                         WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' \
                         ORDER BY TABLE_NAME",
                        (&db,),
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|(name, row_count, data_length, engine, comment)| ObjectSummary {
                        name,
                        kind: ObjectKind::Table,
                        schema: Some(db.clone()),
                        row_count,
                        data_length,
                        engine,
                        comment: comment.filter(|c| !c.is_empty()),
                        updated_at: None,
                    })
                    .collect())
            }
            ObjectKind::View => {
                let rows: Vec<String> = guard
                    .conn_mut()
                    .exec(
                        "SELECT TABLE_NAME FROM information_schema.VIEWS \
                         WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
                        (&db,),
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|name| ObjectSummary {
                        name,
                        kind: ObjectKind::View,
                        schema: Some(db.clone()),
                        row_count: None,
                        data_length: None,
                        engine: None,
                        comment: None,
                        updated_at: None,
                    })
                    .collect())
            }
            ObjectKind::Function | ObjectKind::Procedure => {
                let rtype = if kind == ObjectKind::Function {
                    "FUNCTION"
                } else {
                    "PROCEDURE"
                };
                let rows: Vec<(String, Option<String>)> = guard
                    .conn_mut()
                    .exec(
                        "SELECT ROUTINE_NAME, ROUTINE_COMMENT FROM information_schema.ROUTINES \
                         WHERE ROUTINE_SCHEMA = ? AND ROUTINE_TYPE = ? ORDER BY ROUTINE_NAME",
                        (&db, rtype),
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|(name, comment)| ObjectSummary {
                        name,
                        kind,
                        schema: Some(db.clone()),
                        row_count: None,
                        data_length: None,
                        engine: None,
                        comment: comment.filter(|c| !c.is_empty()),
                        updated_at: None,
                    })
                    .collect())
            }
            ObjectKind::Trigger => {
                let rows: Vec<String> = guard
                    .conn_mut()
                    .exec(
                        "SELECT TRIGGER_NAME FROM information_schema.TRIGGERS \
                         WHERE TRIGGER_SCHEMA = ? ORDER BY TRIGGER_NAME",
                        (&db,),
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|name| ObjectSummary {
                        name,
                        kind: ObjectKind::Trigger,
                        schema: Some(db.clone()),
                        row_count: None,
                        data_length: None,
                        engine: None,
                        comment: None,
                        updated_at: None,
                    })
                    .collect())
            }
            ObjectKind::Event => {
                let rows: Vec<(String, Option<String>)> = guard
                    .conn_mut()
                    .exec(
                        "SELECT EVENT_NAME, EVENT_COMMENT FROM information_schema.EVENTS \
                         WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME",
                        (&db,),
                    )
                    .await?;
                Ok(rows
                    .into_iter()
                    .map(|(name, comment)| ObjectSummary {
                        name,
                        kind: ObjectKind::Event,
                        schema: Some(db.clone()),
                        row_count: None,
                        data_length: None,
                        engine: None,
                        comment: comment.filter(|c| !c.is_empty()),
                        updated_at: None,
                    })
                    .collect())
            }
        }
    }

    async fn describe_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<TableMetadata> {
        let db = self.resolve_db(database, schema)?.to_owned();
        let mut guard = self.acquire_conn(Some(&db)).await?;

        let tbl_row: Option<(Option<String>, Option<String>, Option<String>)> = guard
            .conn_mut()
            .exec_first(
                "SELECT ENGINE, TABLE_COLLATION, TABLE_COMMENT FROM information_schema.TABLES \
                 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
                (&db, table),
            )
            .await?;

        let col_rows: Vec<(
            String,
            String,
            String,
            String,
            Option<String>,
            String,
            Option<String>,
            u32,
        )> = guard
            .conn_mut()
            .exec(
                "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, EXTRA, COLUMN_COMMENT, ORDINAL_POSITION \
                 FROM information_schema.COLUMNS \
                 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
                (&db, table),
            )
            .await?;

        let columns: Vec<ColumnInfo> = col_rows
            .into_iter()
            .map(
                |(name, data_type, nullable, key, default_value, extra, comment, ordinal)| {
                    ColumnInfo {
                        name,
                        data_type,
                        nullable: nullable.eq_ignore_ascii_case("YES"),
                        primary_key: key.eq_ignore_ascii_case("PRI"),
                        auto_increment: extra.to_ascii_lowercase().contains("auto_increment"),
                        default_value,
                        comment: comment.filter(|c| !c.is_empty()),
                        ordinal,
                    }
                },
            )
            .collect();

        let idx_rows: Vec<(String, i64, String, Option<String>)> = guard
            .conn_mut()
            .exec(
                "SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, INDEX_TYPE \
                 FROM information_schema.STATISTICS \
                 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? \
                 ORDER BY INDEX_NAME, SEQ_IN_INDEX",
                (&db, table),
            )
            .await?;

        let mut idx_map: std::collections::BTreeMap<String, IndexInfo> =
            std::collections::BTreeMap::new();
        for (name, non_unique, col, method) in idx_rows {
            let entry = idx_map.entry(name.clone()).or_insert_with(|| IndexInfo {
                primary: name == "PRIMARY",
                unique: non_unique == 0,
                method,
                name,
                columns: Vec::new(),
            });
            entry.columns.push(col);
        }

        let fk_rows: Vec<(
            String,
            String,
            String,
            String,
            String,
            Option<String>,
            Option<String>,
        )> = guard
            .conn_mut()
            .exec(
                "SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA, \
                        k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, \
                        r.UPDATE_RULE, r.DELETE_RULE \
                 FROM information_schema.KEY_COLUMN_USAGE k \
                 JOIN information_schema.REFERENTIAL_CONSTRAINTS r \
                   ON k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME = r.CONSTRAINT_NAME \
                 WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL \
                 ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION",
                (&db, table),
            )
            .await?;

        let mut fk_map: std::collections::BTreeMap<String, ForeignKeyInfo> =
            std::collections::BTreeMap::new();
        for (name, col, ref_schema, ref_table, ref_col, on_update, on_delete) in fk_rows {
            let entry = fk_map
                .entry(name.clone())
                .or_insert_with(|| ForeignKeyInfo {
                    name,
                    columns: Vec::new(),
                    ref_schema: Some(ref_schema),
                    ref_table,
                    ref_columns: Vec::new(),
                    on_update,
                    on_delete,
                });
            entry.columns.push(col);
            entry.ref_columns.push(ref_col);
        }

        let trig_rows: Vec<(String, String, String, String)> = guard
            .conn_mut()
            .exec(
                "SELECT TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT \
                 FROM information_schema.TRIGGERS \
                 WHERE EVENT_OBJECT_SCHEMA = ? AND EVENT_OBJECT_TABLE = ? ORDER BY TRIGGER_NAME",
                (&db, table),
            )
            .await?;

        let triggers = trig_rows
            .into_iter()
            .map(|(name, timing, event, body)| TriggerInfo {
                name,
                timing,
                event,
                body,
            })
            .collect();

        let (engine, collation, comment) = tbl_row.unwrap_or((None, None, None));

        Ok(TableMetadata {
            dialect: self.dialect,
            database: Some(db.clone()),
            schema: Some(db),
            name: table.to_owned(),
            engine,
            charset: collation
                .as_deref()
                .and_then(|c| c.split('_').next())
                .map(str::to_owned),
            collation,
            comment: comment.filter(|c| !c.is_empty()),
            columns,
            indexes: idx_map.into_values().collect(),
            foreign_keys: fk_map.into_values().collect(),
            checks: Vec::<CheckConstraintInfo>::new(),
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
        let db = self.resolve_db(database, schema)?.to_owned();
        let target = quote_table(self.dialect, Some(&db), name);
        let (sql, col_idx) = match kind {
            ObjectKind::Table => (format!("SHOW CREATE TABLE {target}"), 1),
            ObjectKind::View => (format!("SHOW CREATE VIEW {target}"), 1),
            ObjectKind::Function => (format!("SHOW CREATE FUNCTION {target}"), 2),
            ObjectKind::Procedure => (format!("SHOW CREATE PROCEDURE {target}"), 2),
            ObjectKind::Trigger => (format!("SHOW CREATE TRIGGER {target}"), 2),
            ObjectKind::Event => (format!("SHOW CREATE EVENT {target}"), 3),
        };
        let mut guard = self.acquire_conn(Some(&db)).await?;
        let row: Option<mysql_async::Row> = guard.conn_mut().query_first(sql).await?;
        Ok(row
            .and_then(|r| r.get_opt::<String, usize>(col_idx).and_then(|res| res.ok()))
            .unwrap_or_default())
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
        let db = self
            .resolve_db(req.database.as_deref(), req.schema.as_deref())?
            .to_owned();
        let owned_meta;
        let meta = match cached_meta {
            Some(m) => Some(m),
            None => {
                owned_meta = self.describe_table(Some(&db), None, &req.table).await.ok();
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

        let target = quote_table(self.dialect, Some(&db), &req.table);
        let where_sql = build_where_clause(
            self.dialect,
            req.raw_where.as_deref(),
            &req.filters,
            req.filter_combinator,
        );
        let order_sql = build_order_by(self.dialect, &req.sorts);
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

        let mut guard = self.acquire_conn(Some(&db)).await?;
        let total_rows: Option<u64> = guard.conn_mut().query_first(&count_sql).await.ok().flatten();
        let raw_rows: Vec<mysql_async::Row> = guard.conn_mut().query(&select_sql).await?;

        let columns: Vec<ResultColumn> = if let Some(first) = raw_rows.first() {
            first
                .columns_ref()
                .iter()
                .map(|c| {
                    let name = c.name_str().into_owned();
                    let col_meta = meta
                        .as_ref()
                        .and_then(|m| m.columns.iter().find(|mc| mc.name == name));
                    ResultColumn {
                        primary_key: col_meta.map(|m| m.primary_key).unwrap_or(false),
                        foreign_key: fk_cols.contains(&name),
                        nullable: col_meta.map(|m| m.nullable).unwrap_or(true),
                        data_type: col_meta
                            .map(|m| m.data_type.clone())
                            .unwrap_or_else(|| {
                                mysql_sql_type(c.column_type(), c.flags(), c.character_set())
                            }),
                        comment: col_meta.and_then(|m| m.comment.clone()),
                        name,
                    }
                })
                .collect()
        } else if let Some(m) = &meta {
            m.columns
                .iter()
                .map(|c| ResultColumn {
                    name: c.name.clone(),
                    data_type: c.data_type.clone(),
                    primary_key: c.primary_key,
                    foreign_key: fk_cols.contains(&c.name),
                    nullable: c.nullable,
                    comment: c.comment.clone(),
                })
                .collect()
        } else {
            Vec::new()
        };

        let rows = raw_rows.into_iter().map(mysql_row_to_cells).collect();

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
        let db = self.resolve_db(database, schema)?.to_owned();
        let stmts = build_row_change_sql(self.dialect, Some(&db), table, changes)?;
        let mut guard = self.acquire_conn(Some(&db)).await?;
        guard.conn_mut().query_drop("START TRANSACTION").await?;
        for sql in &stmts {
            if let Err(err) = guard.conn_mut().query_drop(sql).await {
                let _ = guard.conn_mut().query_drop("ROLLBACK").await;
                return Err(err).with_context(|| format!("failed executing: {sql}"));
            }
        }
        guard.conn_mut().query_drop("COMMIT").await?;
        Ok(stmts)
    }

    async fn execute_sql(&self, database: Option<&str>, sql: &str) -> Result<QueryExecution> {
        let total_start = Instant::now();
        let statements = split_mysql_statements(sql);
        let mut guard = self.acquire_conn(database).await?;
        let mut results = Vec::new();

        for stmt in statements {
            let start = Instant::now();
            let mut query_res = guard.conn_mut().query_iter(&stmt).await?;
            let mut produced_any = false;
            while !query_res.is_empty() {
                produced_any = true;
                let columns: Vec<ResultColumn> = query_res
                    .columns_ref()
                    .iter()
                    .map(|c| ResultColumn {
                        name: c.name_str().into_owned(),
                        data_type: mysql_sql_type(c.column_type(), c.flags(), c.character_set()),
                        primary_key: false,
                        foreign_key: false,
                        nullable: true,
                        comment: None,
                    })
                    .collect();
                let raw_rows: Vec<mysql_async::Row> = query_res.collect().await?;
                let affected = query_res.affected_rows();
                let elapsed_ms = start.elapsed().as_millis() as u64;
                if !columns.is_empty() {
                    let rows: Vec<Vec<CellValue>> =
                        raw_rows.into_iter().map(mysql_row_to_cells).collect();
                    let count = rows.len() as u64;
                    results.push(QueryResultSet {
                        statement: stmt.clone(),
                        columns,
                        rows,
                        affected_rows: count,
                        elapsed_ms,
                        message: format!("{count} row(s) returned"),
                        editable_table: None,
                        editable_schema: None,
                    });
                } else {
                    results.push(QueryResultSet {
                        statement: stmt.clone(),
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected_rows: affected,
                        elapsed_ms,
                        message: format!("{affected} row(s) affected"),
                        editable_table: None,
                        editable_schema: None,
                    });
                }
            }
            if !produced_any {
                let affected = guard.conn_mut().affected_rows();
                results.push(QueryResultSet {
                    statement: stmt,
                    columns: Vec::new(),
                    rows: Vec::new(),
                    affected_rows: affected,
                    elapsed_ms: start.elapsed().as_millis() as u64,
                    message: format!("{affected} row(s) affected"),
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
        let explain = format!("EXPLAIN {}", sql.trim().trim_end_matches(';'));
        let exec = self.execute_sql(database, &explain).await?;
        exec.results
            .into_iter()
            .next()
            .ok_or_else(|| anyhow!("EXPLAIN produced no output"))
    }

    async fn begin_tx(&self) -> Result<()> {
        let mut pinned = self.pinned_tx_conn.lock().await;
        if pinned.is_some() {
            bail!("a transaction is already active on this session");
        }
        let mut conn = self.pool.get_conn().await?;
        conn.query_drop("START TRANSACTION").await?;
        *pinned = Some(conn);
        Ok(())
    }

    async fn commit_tx(&self) -> Result<()> {
        let mut pinned = self.pinned_tx_conn.lock().await;
        let Some(mut conn) = pinned.take() else {
            bail!("no active transaction to commit");
        };
        conn.query_drop("COMMIT").await?;
        Ok(())
    }

    async fn rollback_tx(&self) -> Result<()> {
        let mut pinned = self.pinned_tx_conn.lock().await;
        let Some(mut conn) = pinned.take() else {
            bail!("no active transaction to roll back");
        };
        conn.query_drop("ROLLBACK").await?;
        Ok(())
    }

    async fn maintain_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        action: MaintenanceAction,
    ) -> Result<MaintenanceOutput> {
        let db = self.resolve_db(database, schema)?.to_owned();
        let target = quote_table(self.dialect, Some(&db), table);
        let sql = match action {
            MaintenanceAction::Analyze => format!("ANALYZE TABLE {target}"),
            MaintenanceAction::Optimize => format!("OPTIMIZE TABLE {target}"),
            MaintenanceAction::Check | MaintenanceAction::IntegrityCheck => {
                format!("CHECK TABLE {target}")
            }
            MaintenanceAction::Repair => format!("REPAIR TABLE {target}"),
            MaintenanceAction::Vacuum | MaintenanceAction::Reindex => {
                bail!("{action:?} is not supported by MySQL/MariaDB")
            }
        };
        let start = Instant::now();
        let mut guard = self.acquire_conn(Some(&db)).await?;
        let raw_rows: Vec<mysql_async::Row> = guard.conn_mut().query(&sql).await?;
        let lines = raw_rows
            .into_iter()
            .map(|r| {
                r.unwrap()
                    .into_iter()
                    .map(|v| mysql_value_to_cell(v, None).display_text())
                    .collect::<Vec<_>>()
                    .join(" | ")
            })
            .collect();
        Ok(MaintenanceOutput {
            action,
            sql,
            succeeded: true,
            lines,
            elapsed_ms: start.elapsed().as_millis() as u64,
        })
    }

    async fn create_database(
        &self,
        name: &str,
        charset: Option<&str>,
        collation: Option<&str>,
    ) -> Result<()> {
        let mut sql = format!("CREATE DATABASE {}", quote_ident(self.dialect, name));
        if let Some(cs) = charset.filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" CHARACTER SET {cs}"));
        }
        if let Some(col) = collation.filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" COLLATE {col}"));
        }
        let mut guard = self.acquire_conn(None).await?;
        guard.conn_mut().query_drop(sql).await?;
        Ok(())
    }

    async fn create_schema(
        &self,
        _database: Option<&str>,
        name: &str,
        _owner: Option<&str>,
    ) -> Result<()> {
        self.create_database(name, None, None).await
    }

    async fn drop_object(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<()> {
        let db = self.resolve_db(database, schema)?.to_owned();
        let target = quote_table(self.dialect, Some(&db), name);
        let kw = match kind {
            ObjectKind::Table => "TABLE",
            ObjectKind::View => "VIEW",
            ObjectKind::Function => "FUNCTION",
            ObjectKind::Procedure => "PROCEDURE",
            ObjectKind::Trigger => "TRIGGER",
            ObjectKind::Event => "EVENT",
        };
        let mut guard = self.acquire_conn(Some(&db)).await?;
        guard
            .conn_mut()
            .query_drop(format!("DROP {kw} IF EXISTS {target}"))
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
        if kind != ObjectKind::Table {
            bail!("MySQL direct RENAME is only supported for tables");
        }
        let db = self.resolve_db(database, schema)?.to_owned();
        let src = quote_table(self.dialect, Some(&db), old_name);
        let dst = quote_table(self.dialect, Some(&db), new_name);
        let mut guard = self.acquire_conn(Some(&db)).await?;
        guard
            .conn_mut()
            .query_drop(format!("RENAME TABLE {src} TO {dst}"))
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
        let db = self.resolve_db(database, schema)?.to_owned();
        let src = quote_table(self.dialect, Some(&db), source);
        let dst = quote_table(self.dialect, Some(&db), target);
        let mut guard = self.acquire_conn(Some(&db)).await?;
        guard
            .conn_mut()
            .query_drop(format!("CREATE TABLE {dst} LIKE {src}"))
            .await?;
        if with_data {
            guard
                .conn_mut()
                .query_drop(format!("INSERT INTO {dst} SELECT * FROM {src}"))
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
        let db = self.resolve_db(database, schema)?.to_owned();
        let target = quote_table(self.dialect, Some(&db), table);
        let mut guard = self.acquire_conn(Some(&db)).await?;
        guard
            .conn_mut()
            .query_drop(format!("TRUNCATE TABLE {target}"))
            .await?;
        Ok(())
    }

    async fn empty_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()> {
        let db = self.resolve_db(database, schema)?.to_owned();
        let target = quote_table(self.dialect, Some(&db), table);
        let mut guard = self.acquire_conn(Some(&db)).await?;
        guard
            .conn_mut()
            .query_drop(format!("DELETE FROM {target}"))
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_protocol_numeric_and_temporal_values_are_not_hex_bytes() {
        let unsigned = Column::new(ColumnType::MYSQL_TYPE_LONGLONG)
            .with_character_set(63)
            .with_flags(ColumnFlags::UNSIGNED_FLAG);
        assert_eq!(
            mysql_value_to_cell(Value::Bytes(b"4596".to_vec()), Some(&unsigned)),
            CellValue::Uint(4596)
        );
        assert_eq!(
            mysql_value_to_cell(
                Value::Bytes(b"18446744073709551615".to_vec()),
                Some(&unsigned)
            ),
            CellValue::Uint(u64::MAX)
        );

        let signed = Column::new(ColumnType::MYSQL_TYPE_LONGLONG).with_character_set(63);
        assert_eq!(
            mysql_value_to_cell(Value::Bytes(b"-12".to_vec()), Some(&signed)),
            CellValue::Int(-12)
        );

        let decimal = Column::new(ColumnType::MYSQL_TYPE_NEWDECIMAL).with_character_set(63);
        assert_eq!(
            mysql_value_to_cell(Value::Bytes(b"10.50".to_vec()), Some(&decimal)),
            CellValue::Text("10.50".into())
        );

        let datetime = Column::new(ColumnType::MYSQL_TYPE_DATETIME).with_character_set(63);
        assert_eq!(
            mysql_value_to_cell(
                Value::Bytes(b"2026-12-07 23:04:00".to_vec()),
                Some(&datetime)
            ),
            CellValue::Text("2026-12-07 23:04:00".into())
        );

        let varbinary = Column::new(ColumnType::MYSQL_TYPE_VAR_STRING).with_character_set(63);
        assert_eq!(
            mysql_value_to_cell(Value::Bytes(vec![0x00, 0xFF]), Some(&varbinary)),
            CellValue::Bytes(vec![0x00, 0xFF])
        );

        let varchar = Column::new(ColumnType::MYSQL_TYPE_VAR_STRING).with_character_set(45);
        assert_eq!(
            mysql_value_to_cell(Value::Bytes(b"hello".to_vec()), Some(&varchar)),
            CellValue::Text("hello".into())
        );
    }

    #[test]
    fn splits_mysql_script_respecting_backticks_and_quotes() {
        let stmts = split_mysql_statements(
            "SELECT 'a;b' AS `x;y`; -- comment;\nINSERT INTO t VALUES (1); # trailing;",
        );
        assert_eq!(stmts.len(), 2);
        assert_eq!(stmts[0], "SELECT 'a;b' AS `x;y`");
        assert!(stmts[1].contains("INSERT INTO t VALUES (1)"));
    }

    #[tokio::test]
    #[ignore = "requires Docker MySQL instance from docker-compose.yml on localhost:13306"]
    async fn live_mysql_integration() {
        let mut cfg = ConnectionConfig::new("Docker MySQL", Dialect::MySql);
        cfg.host = "127.0.0.1".into();
        cfg.port = 13306;
        cfg.username = "root".into();
        cfg.database = Some("navidog_test".into());
        let session = MySqlDriver
            .connect(
                &cfg,
                &ConnectSecrets {
                    db_password: Some("root_password".into()),
                    ssh_secret: None,
                },
            )
            .await
            .unwrap();
        assert!(session.ping().await.is_ok());
        let dbs = session.list_databases().await.unwrap();
        assert!(dbs.iter().any(|d| d.name == "navidog_test"));

        session
            .execute_sql(
                Some("navidog_test"),
                "DROP TABLE IF EXISTS navidog_it; CREATE TABLE navidog_it (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(64) NOT NULL); INSERT INTO navidog_it (name) VALUES ('alpha'), ('beta');",
            )
            .await
            .unwrap();
        let meta = session
            .describe_table(Some("navidog_test"), None, "navidog_it")
            .await
            .unwrap();
        assert_eq!(meta.columns.len(), 2);
        let page = session
            .read_page(&TableReadRequest {
                database: Some("navidog_test".into()),
                schema: None,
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
        let maint = session
            .maintain_table(Some("navidog_test"), None, "navidog_it", MaintenanceAction::Analyze)
            .await
            .unwrap();
        assert!(maint.succeeded);
        session
            .drop_object(Some("navidog_test"), None, ObjectKind::Table, "navidog_it")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore = "requires Docker MariaDB instance from docker-compose.yml on localhost:13307"]
    async fn live_mariadb_integration() {
        let mut cfg = ConnectionConfig::new("Docker MariaDB", Dialect::MariaDb);
        cfg.host = "127.0.0.1".into();
        cfg.port = 13307;
        cfg.username = "root".into();
        cfg.database = Some("navidog_test".into());
        let session = MySqlDriver
            .connect(
                &cfg,
                &ConnectSecrets {
                    db_password: Some("root_password".into()),
                    ssh_secret: None,
                },
            )
            .await
            .unwrap();
        assert!(session.ping().await.is_ok());
        let dbs = session.list_databases().await.unwrap();
        assert!(dbs.iter().any(|d| d.name == "navidog_test"));
    }
}
