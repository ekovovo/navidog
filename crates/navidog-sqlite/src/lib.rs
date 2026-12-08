use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use navidog_core::{ConnectionConfig, Dialect};
use navidog_db::{
    CellValue, CheckConstraintInfo, ColumnInfo, ConnectSecrets, DatabaseInfo, Driver,
    ForeignKeyInfo, IndexInfo, MaintenanceAction, MaintenanceOutput, ObjectKind, ObjectSummary,
    PageResult, QueryExecution, QueryResultSet, ResultColumn, RowChange, SchemaInfo, Session,
    TableMetadata, TableReadRequest, TriggerInfo, build_order_by, build_row_change_sql,
    build_where_clause, quote_ident, quote_table,
};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};

/// SQLite driver backed by bundled `rusqlite` executed on Tokio's blocking pool.
pub struct SqliteDriver;

#[async_trait]
impl Driver for SqliteDriver {
    async fn connect(
        &self,
        config: &ConnectionConfig,
        _secrets: &ConnectSecrets,
    ) -> Result<Box<dyn Session>> {
        let path = config
            .sqlite_path
            .clone()
            .filter(|p| !p.trim().is_empty())
            .unwrap_or_else(|| ":memory:".to_owned());

        let conn = tokio::task::spawn_blocking(move || -> Result<Connection> {
            let conn = if path == ":memory:" {
                Connection::open_in_memory()?
            } else {
                Connection::open_with_flags(
                    &path,
                    OpenFlags::SQLITE_OPEN_READ_WRITE
                        | OpenFlags::SQLITE_OPEN_CREATE
                        | OpenFlags::SQLITE_OPEN_URI,
                )
                .with_context(|| format!("failed to open SQLite database at {path}"))?
            };
            conn.busy_timeout(std::time::Duration::from_secs(5))?;
            conn.execute_batch("PRAGMA foreign_keys = ON;")?;
            Ok(conn)
        })
        .await??;

        Ok(Box::new(SqliteSession {
            conn: Arc::new(Mutex::new(conn)),
        }))
    }
}

pub struct SqliteSession {
    conn: Arc<Mutex<Connection>>,
}

impl SqliteSession {
    async fn with_conn<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    {
        let conn = Arc::clone(&self.conn);
        tokio::task::spawn_blocking(move || {
            let mut guard = conn
                .lock()
                .map_err(|_| anyhow!("SQLite connection mutex poisoned"))?;
            f(&mut guard)
        })
        .await?
    }
}

fn value_ref_to_cell(v: ValueRef<'_>) -> CellValue {
    match v {
        ValueRef::Null => CellValue::Null,
        ValueRef::Integer(i) => CellValue::Int(i),
        ValueRef::Real(f) => CellValue::Float(f),
        ValueRef::Text(bytes) => CellValue::Text(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Blob(bytes) => CellValue::Bytes(bytes.to_vec()),
    }
}

fn split_simple_statements(sql: &str) -> Vec<String> {
    navidog_sql::split_statements(Dialect::Sqlite, sql)
        .into_iter()
        .map(|s| s.text)
        .collect()
}

fn describe_table_sync(conn: &Connection, schema: Option<&str>, table: &str) -> Result<TableMetadata> {
    let sc = schema.filter(|s| !s.is_empty()).unwrap_or("main");
    let sc_q = quote_ident(Dialect::Sqlite, sc);
    let tbl_q = quote_ident(Dialect::Sqlite, table);

    let mut columns = Vec::new();
    {
        let mut stmt = conn.prepare(&format!("PRAGMA {sc_q}.table_info({tbl_q})"))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let cid: u32 = row.get(0)?;
            let name: String = row.get(1)?;
            let data_type: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
            let notnull: i64 = row.get(3)?;
            let default_value: Option<String> = row.get(4)?;
            let pk: i64 = row.get(5)?;
            columns.push(ColumnInfo {
                name,
                data_type,
                nullable: notnull == 0 && pk == 0,
                primary_key: pk > 0,
                auto_increment: false,
                default_value,
                comment: None,
                ordinal: cid,
            });
        }
    }

    let create_sql: Option<String> = conn
        .query_row(
            &format!("SELECT sql FROM {sc_q}.sqlite_master WHERE type='table' AND name=?1"),
            [table],
            |r| r.get(0),
        )
        .ok()
        .flatten();

    if let Some(ddl) = &create_sql {
        let upper = ddl.to_ascii_uppercase();
        if upper.contains("AUTOINCREMENT") {
            for col in &mut columns {
                if col.primary_key && col.data_type.eq_ignore_ascii_case("INTEGER") {
                    col.auto_increment = true;
                }
            }
        }
    }

    let mut indexes = Vec::new();
    {
        let mut stmt = conn.prepare(&format!("PRAGMA {sc_q}.index_list({tbl_q})"))?;
        let idx_rows: Vec<(String, i64, String)> = stmt
            .query_map([], |r| Ok((r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<std::result::Result<_, _>>()?;
        for (name, unique, origin) in idx_rows {
            let idx_q = quote_ident(Dialect::Sqlite, &name);
            let mut info_stmt = conn.prepare(&format!("PRAGMA {sc_q}.index_info({idx_q})"))?;
            let cols: Vec<String> = info_stmt
                .query_map([], |r| r.get::<_, Option<String>>(2))?
                .filter_map(|r| r.ok().flatten())
                .collect();
            indexes.push(IndexInfo {
                name,
                columns: cols,
                unique: unique != 0,
                primary: origin == "pk",
                method: Some("BTREE".to_owned()),
            });
        }
    }

    let mut fk_map: std::collections::BTreeMap<i64, ForeignKeyInfo> =
        std::collections::BTreeMap::new();
    {
        let mut stmt = conn.prepare(&format!("PRAGMA {sc_q}.foreign_key_list({tbl_q})"))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let ref_table: String = row.get(2)?;
            let from_col: String = row.get(3)?;
            let to_col: Option<String> = row.get(4)?;
            let on_update: Option<String> = row.get(5)?;
            let on_delete: Option<String> = row.get(6)?;
            let entry = fk_map.entry(id).or_insert_with(|| ForeignKeyInfo {
                name: format!("fk_{table}_{id}"),
                columns: Vec::new(),
                ref_schema: None,
                ref_table,
                ref_columns: Vec::new(),
                on_update,
                on_delete,
            });
            entry.columns.push(from_col);
            if let Some(tc) = to_col {
                entry.ref_columns.push(tc);
            }
        }
    }

    let mut triggers = Vec::new();
    {
        let mut stmt = conn.prepare(&format!(
            "SELECT name, sql FROM {sc_q}.sqlite_master WHERE type='trigger' AND tbl_name=?1 ORDER BY name"
        ))?;
        let mut rows = stmt.query([table])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(0)?;
            let body: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            triggers.push(TriggerInfo {
                name,
                timing: String::new(),
                event: String::new(),
                body,
            });
        }
    }

    let checks: Vec<CheckConstraintInfo> = Vec::new();

    Ok(TableMetadata {
        dialect: Dialect::Sqlite,
        database: Some(sc.to_owned()),
        schema: Some(sc.to_owned()),
        name: table.to_owned(),
        engine: Some("SQLite".to_owned()),
        charset: Some("UTF-8".to_owned()),
        collation: None,
        comment: None,
        columns,
        indexes,
        foreign_keys: fk_map.into_values().collect(),
        checks,
        triggers,
    })
}

#[async_trait]
impl Session for SqliteSession {
    async fn ping(&self) -> Result<u64> {
        self.with_conn(|conn| {
            let start = Instant::now();
            let _: i64 = conn.query_row("SELECT 1", [], |r| r.get(0))?;
            Ok(start.elapsed().as_millis() as u64)
        })
        .await
    }

    async fn server_version(&self) -> Result<String> {
        self.with_conn(|conn| {
            let ver: String = conn.query_row("SELECT sqlite_version()", [], |r| r.get(0))?;
            Ok(format!("SQLite {ver}"))
        })
        .await
    }

    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare("PRAGMA database_list")?;
            let rows = stmt.query_map([], |r| {
                Ok(DatabaseInfo {
                    name: r.get(1)?,
                    charset: Some("UTF-8".to_owned()),
                    collation: None,
                })
            })?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
        .await
    }

    async fn list_schemas(&self, _database: Option<&str>) -> Result<Vec<SchemaInfo>> {
        Ok(vec![SchemaInfo {
            name: "main".to_owned(),
            owner: None,
        }])
    }

    async fn list_objects(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
    ) -> Result<Vec<ObjectSummary>> {
        let sc = schema
            .or(database)
            .filter(|s| !s.is_empty())
            .unwrap_or("main")
            .to_owned();
        let obj_type = match kind {
            ObjectKind::Table => "table",
            ObjectKind::View => "view",
            ObjectKind::Trigger => "trigger",
            ObjectKind::Function | ObjectKind::Procedure | ObjectKind::Event => {
                return Ok(Vec::new());
            }
        };

        self.with_conn(move |conn| {
            let sc_q = quote_ident(Dialect::Sqlite, &sc);
            let mut stmt = conn.prepare(&format!(
                "SELECT name FROM {sc_q}.sqlite_master WHERE type = ?1 AND name NOT LIKE 'sqlite_%' ORDER BY name"
            ))?;
            let names: Vec<String> = stmt
                .query_map([obj_type], |r| r.get(0))?
                .collect::<std::result::Result<_, _>>()?;
            let mut out = Vec::with_capacity(names.len());
            for name in names {
                let row_count = if kind == ObjectKind::Table {
                    let tbl_q = quote_table(Dialect::Sqlite, Some(&sc), &name);
                    conn.query_row(&format!("SELECT COUNT(*) FROM {tbl_q}"), [], |r| {
                        r.get::<_, i64>(0)
                    })
                    .ok()
                    .map(|c| c.max(0) as u64)
                } else {
                    None
                };
                out.push(ObjectSummary {
                    name,
                    kind,
                    schema: Some(sc.clone()),
                    row_count,
                    data_length: None,
                    engine: Some("SQLite".to_owned()),
                    comment: None,
                    updated_at: None,
                });
            }
            Ok(out)
        })
        .await
    }

    async fn describe_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<TableMetadata> {
        let sc = schema.or(database).map(str::to_owned);
        let tbl = table.to_owned();
        self.with_conn(move |conn| describe_table_sync(conn, sc.as_deref(), &tbl))
            .await
    }

    async fn object_ddl(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<String> {
        let sc = schema
            .or(database)
            .filter(|s| !s.is_empty())
            .unwrap_or("main")
            .to_owned();
        let obj_type = match kind {
            ObjectKind::Table => "table",
            ObjectKind::View => "view",
            ObjectKind::Trigger => "trigger",
            _ => return Ok(String::new()),
        };
        let name = name.to_owned();

        self.with_conn(move |conn| {
            let sc_q = quote_ident(Dialect::Sqlite, &sc);
            let sql: Option<String> = conn.query_row(
                &format!("SELECT sql FROM {sc_q}.sqlite_master WHERE type = ?1 AND name = ?2"),
                [obj_type, &name],
                |r| r.get(0),
            )?;
            Ok(sql.unwrap_or_default())
        })
        .await
    }

    async fn read_page(&self, req: &TableReadRequest) -> Result<PageResult> {
        self.read_page_with_meta(req, None).await
    }

    async fn read_page_with_meta(
        &self,
        req: &TableReadRequest,
        cached_meta: Option<&TableMetadata>,
    ) -> Result<PageResult> {
        let req = req.clone();
        let cached_meta = cached_meta.cloned();
        self.with_conn(move |conn| {
            let start = Instant::now();
            let sc = req.schema.as_deref().or(req.database.as_deref());
            let meta = match cached_meta {
                Some(m) => Some(m),
                None => describe_table_sync(conn, sc, &req.table).ok(),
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

            let target = quote_table(Dialect::Sqlite, sc, &req.table);
            let where_sql = build_where_clause(
                Dialect::Sqlite,
                req.raw_where.as_deref(),
                &req.filters,
                req.filter_combinator,
            );
            let order_sql = build_order_by(Dialect::Sqlite, &req.sorts);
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

            let total_rows = conn
                .query_row(&count_sql, [], |r| r.get::<_, i64>(0))
                .ok()
                .map(|c| c.max(0) as u64);

            let mut stmt = conn.prepare(&select_sql)?;
            let col_count = stmt.column_count();
            let columns: Vec<ResultColumn> = (0..col_count)
                .map(|idx| {
                    let name = stmt.column_name(idx).unwrap_or("").to_owned();
                    let col_meta = meta
                        .as_ref()
                        .and_then(|m| m.columns.iter().find(|c| c.name == name));
                    ResultColumn {
                        primary_key: col_meta.map(|c| c.primary_key).unwrap_or(false),
                        foreign_key: fk_cols.contains(&name),
                        nullable: col_meta.map(|c| c.nullable).unwrap_or(true),
                        data_type: col_meta
                            .map(|c| c.data_type.clone())
                            .unwrap_or_default(),
                        comment: col_meta.and_then(|c| c.comment.clone()),
                        name,
                    }
                })
                .collect();

            let mut rows = Vec::new();
            let mut query_rows = stmt.query([])?;
            while let Some(row) = query_rows.next()? {
                let mut cells = Vec::with_capacity(col_count);
                for idx in 0..col_count {
                    cells.push(value_ref_to_cell(row.get_ref(idx)?));
                }
                rows.push(cells);
            }

            Ok(PageResult {
                columns,
                rows,
                total_rows,
                elapsed_ms: start.elapsed().as_millis() as u64,
                executed_sql: select_sql,
            })
        })
        .await
    }

    async fn apply_changes(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        changes: &[RowChange],
    ) -> Result<Vec<String>> {
        let sc = schema
            .filter(|s| !s.is_empty())
            .or_else(|| database.filter(|d| !d.is_empty()));
        let stmts = build_row_change_sql(Dialect::Sqlite, sc, table, changes)?;
        let stmts_run = stmts.clone();
        self.with_conn(move |conn| {
            let tx = conn.transaction()?;
            for sql in &stmts_run {
                tx.execute_batch(sql)
                    .with_context(|| format!("failed executing staged statement: {sql}"))?;
            }
            tx.commit()?;
            Ok(stmts_run)
        })
        .await
    }

    async fn execute_sql(&self, _database: Option<&str>, sql: &str) -> Result<QueryExecution> {
        let statements = split_simple_statements(sql);
        self.with_conn(move |conn| {
            let total_start = Instant::now();
            let mut results = Vec::new();
            for stmt_sql in statements {
                let start = Instant::now();
                let mut stmt = conn
                    .prepare(&stmt_sql)
                    .with_context(|| format!("SQL prepare error in: {stmt_sql}"))?;
                let col_count = stmt.column_count();
                if col_count > 0 {
                    let columns: Vec<ResultColumn> = (0..col_count)
                        .map(|i| ResultColumn {
                            name: stmt.column_name(i).unwrap_or("").to_owned(),
                            data_type: String::new(),
                            primary_key: false,
                            foreign_key: false,
                            nullable: true,
                            comment: None,
                        })
                        .collect();
                    let mut rows = Vec::new();
                    let mut qrows = stmt.query([])?;
                    while let Some(row) = qrows.next()? {
                        let mut cells = Vec::with_capacity(col_count);
                        for idx in 0..col_count {
                            cells.push(value_ref_to_cell(row.get_ref(idx)?));
                        }
                        rows.push(cells);
                    }
                    let count = rows.len() as u64;
                    results.push(QueryResultSet {
                        statement: stmt_sql,
                        columns,
                        rows,
                        affected_rows: count,
                        elapsed_ms: start.elapsed().as_millis() as u64,
                        message: format!("{count} row(s) returned"),
                        editable_table: None,
                        editable_schema: None,
                    });
                } else {
                    let affected = stmt.execute([])? as u64;
                    results.push(QueryResultSet {
                        statement: stmt_sql,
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
        })
        .await
    }

    async fn explain_sql(&self, database: Option<&str>, sql: &str) -> Result<QueryResultSet> {
        let explain_sql = format!("EXPLAIN QUERY PLAN {}", sql.trim().trim_end_matches(';'));
        let exec = self.execute_sql(database, &explain_sql).await?;
        exec.results
            .into_iter()
            .next()
            .ok_or_else(|| anyhow!("EXPLAIN produced no output"))
    }

    async fn begin_tx(&self) -> Result<()> {
        self.with_conn(|conn| {
            conn.execute_batch("BEGIN TRANSACTION;")?;
            Ok(())
        })
        .await
    }

    async fn commit_tx(&self) -> Result<()> {
        self.with_conn(|conn| {
            conn.execute_batch("COMMIT;")?;
            Ok(())
        })
        .await
    }

    async fn rollback_tx(&self) -> Result<()> {
        self.with_conn(|conn| {
            conn.execute_batch("ROLLBACK;")?;
            Ok(())
        })
        .await
    }

    async fn maintain_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        action: MaintenanceAction,
    ) -> Result<MaintenanceOutput> {
        let sc = schema.or(database);
        let target = quote_table(Dialect::Sqlite, sc, table);
        let sql = match action {
            MaintenanceAction::Analyze => format!("ANALYZE {target};"),
            MaintenanceAction::Vacuum => "VACUUM;".to_owned(),
            MaintenanceAction::Reindex => format!("REINDEX {target};"),
            MaintenanceAction::IntegrityCheck | MaintenanceAction::Check => {
                "PRAGMA integrity_check;".to_owned()
            }
            MaintenanceAction::Optimize => "PRAGMA optimize;".to_owned(),
            MaintenanceAction::Repair => bail!("REPAIR is not supported by SQLite"),
        };
        let sql_run = sql.clone();
        self.with_conn(move |conn| {
            let start = Instant::now();
            let mut lines = Vec::new();
            let mut stmt = conn.prepare(&sql_run)?;
            let col_count = stmt.column_count();
            if col_count > 0 {
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let mut parts = Vec::new();
                    for idx in 0..col_count {
                        parts.push(value_ref_to_cell(row.get_ref(idx)?).display_text());
                    }
                    lines.push(parts.join(" | "));
                }
            } else {
                stmt.execute([])?;
                lines.push("OK".to_owned());
            }
            Ok(MaintenanceOutput {
                action,
                sql: sql_run,
                succeeded: true,
                lines,
                elapsed_ms: start.elapsed().as_millis() as u64,
            })
        })
        .await
    }

    async fn create_database(
        &self,
        _name: &str,
        _charset: Option<&str>,
        _collation: Option<&str>,
    ) -> Result<()> {
        bail!("SQLite databases are individual files; create a new SQLite connection instead")
    }

    async fn create_schema(
        &self,
        _database: Option<&str>,
        _name: &str,
        _owner: Option<&str>,
    ) -> Result<()> {
        bail!("SQLite does not support creating schemas inside a file")
    }

    async fn drop_object(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<()> {
        let target = quote_table(Dialect::Sqlite, schema.or(database), name);
        let kw = match kind {
            ObjectKind::Table => "TABLE",
            ObjectKind::View => "VIEW",
            ObjectKind::Trigger => "TRIGGER",
            _ => bail!("unsupported object kind for SQLite drop"),
        };
        let sql = format!("DROP {kw} IF EXISTS {target};");
        self.with_conn(move |conn| {
            conn.execute_batch(&sql)?;
            Ok(())
        })
        .await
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
            bail!("SQLite only supports direct RENAME on tables");
        }
        let target = quote_table(Dialect::Sqlite, schema.or(database), old_name);
        let new_ident = quote_ident(Dialect::Sqlite, new_name);
        let sql = format!("ALTER TABLE {target} RENAME TO {new_ident};");
        self.with_conn(move |conn| {
            conn.execute_batch(&sql)?;
            Ok(())
        })
        .await
    }

    async fn duplicate_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        source: &str,
        target: &str,
        with_data: bool,
    ) -> Result<()> {
        let sc = schema.or(database);
        let src = quote_table(Dialect::Sqlite, sc, source);
        let dst = quote_table(Dialect::Sqlite, sc, target);
        let sql = if with_data {
            format!("CREATE TABLE {dst} AS SELECT * FROM {src};")
        } else {
            format!("CREATE TABLE {dst} AS SELECT * FROM {src} WHERE 1 = 0;")
        };
        self.with_conn(move |conn| {
            conn.execute_batch(&sql)?;
            Ok(())
        })
        .await
    }

    async fn truncate_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()> {
        self.empty_table(database, schema, table).await
    }

    async fn empty_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()> {
        let target = quote_table(Dialect::Sqlite, schema.or(database), table);
        let sql = format!("DELETE FROM {target};");
        self.with_conn(move |conn| {
            conn.execute_batch(&sql)?;
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[tokio::test]
    async fn sqlite_e2e_metadata_pagination_mutations_and_maintenance() {
        let mut cfg = ConnectionConfig::new("Mem", Dialect::Sqlite);
        cfg.sqlite_path = Some(":memory:".into());
        let session = SqliteDriver
            .connect(&cfg, &ConnectSecrets::default())
            .await
            .unwrap();

        assert!(session.server_version().await.unwrap().starts_with("SQLite"));
        session.ping().await.unwrap();

        session
            .execute_sql(
                None,
                r#"
                CREATE TABLE users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    email TEXT UNIQUE
                );
                INSERT INTO users (name, email) VALUES ('Alice', 'alice@example.com');
                INSERT INTO users (name, email) VALUES ('Bob', 'bob@example.com');
                CREATE VIEW active_users AS SELECT id, name FROM users;
                "#,
            )
            .await
            .unwrap();

        let tables = session
            .list_objects(Some("main"), None, ObjectKind::Table)
            .await
            .unwrap();
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].name, "users");
        assert_eq!(tables[0].row_count, Some(2));

        let meta = session
            .describe_table(Some("main"), None, "users")
            .await
            .unwrap();
        assert_eq!(meta.columns.len(), 3);
        assert!(meta.columns[0].primary_key);
        assert!(meta.columns[0].auto_increment);

        let page = session
            .read_page(&TableReadRequest {
                table: "users".into(),
                page: 0,
                page_size: 10,
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(page.total_rows, Some(2));
        assert_eq!(page.rows.len(), 2);

        let mut key = BTreeMap::new();
        key.insert("id".into(), CellValue::Int(1));
        let mut patch = BTreeMap::new();
        patch.insert("name".into(), CellValue::Text("Alicia".into()));
        let mut inserted = BTreeMap::new();
        inserted.insert("name".into(), CellValue::Text("Cara".into()));
        inserted.insert("email".into(), CellValue::Text("cara@example.com".into()));

        session
            .apply_changes(
                None,
                None,
                "users",
                &[
                    RowChange::Update {
                        key,
                        changes: patch,
                    },
                    RowChange::Insert { values: inserted },
                ],
            )
            .await
            .unwrap();

        let after = session
            .read_page(&TableReadRequest {
                table: "users".into(),
                page: 0,
                page_size: 10,
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(after.total_rows, Some(3));

        let explain = session
            .explain_sql(None, "SELECT * FROM users WHERE id = 1")
            .await
            .unwrap();
        assert!(!explain.rows.is_empty());

        let check = session
            .maintain_table(None, None, "users", MaintenanceAction::IntegrityCheck)
            .await
            .unwrap();
        assert!(check.succeeded);
        assert_eq!(check.lines[0], "ok");

        // Empty schema falls back cleanly to database ("main")
        let mut key2 = BTreeMap::new();
        key2.insert("id".into(), CellValue::Int(2));
        let mut patch2 = BTreeMap::new();
        patch2.insert("name".into(), CellValue::Text("Bobby".into()));
        let executed = session
            .apply_changes(
                Some("main"),
                Some(""),
                "users",
                &[RowChange::Update {
                    key: key2,
                    changes: patch2,
                }],
            )
            .await
            .unwrap();
        assert_eq!(
            executed[0],
            "UPDATE \"main\".\"users\" SET \"name\" = 'Bobby' WHERE \"id\" = 2;"
        );
    }
}
