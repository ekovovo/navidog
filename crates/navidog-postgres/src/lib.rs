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
use tokio::task::JoinHandle;
use tokio_postgres::types::Type;
use tokio_postgres::{Client, NoTls, Row};

/// PostgreSQL async driver with optional SSH bastion tunnel and native TLS.
pub struct PostgresDriver;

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

        let mut pg = tokio_postgres::Config::new();
        pg.host(&host)
            .port(port)
            .user(&config.username)
            .dbname(config.database.as_deref().unwrap_or("postgres"));
        if let Some(pwd) = secrets.db_password.as_deref() {
            pg.password(pwd);
        }

        let (client, conn_task) = match config.ssl.mode {
            SslMode::Disable => {
                let (client, connection) = pg
                    .connect(NoTls)
                    .await
                    .context("PostgreSQL connection failed")?;
                let task = tokio::spawn(async move {
                    let _ = connection.await;
                });
                (client, task)
            }
            SslMode::Prefer | SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => {
                let mut builder = TlsConnector::builder();
                if matches!(config.ssl.mode, SslMode::Prefer | SslMode::Require) {
                    builder.danger_accept_invalid_certs(true);
                }
                if !matches!(config.ssl.mode, SslMode::VerifyFull) {
                    builder.danger_accept_invalid_hostnames(true);
                }
                if let Some(ca_path) = config.ssl.ca_cert_path.as_deref().filter(|s| !s.is_empty())
                {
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
                    Err(tls_err) if config.ssl.mode == SslMode::Prefer => {
                        let (client, connection) = pg
                            .connect(NoTls)
                            .await
                            .with_context(|| format!("PostgreSQL TLS failed ({tls_err}) and plaintext fallback failed"))?;
                        let task = tokio::spawn(async move {
                            let _ = connection.await;
                        });
                        (client, task)
                    }
                    Err(err) => return Err(err).context("PostgreSQL TLS connection failed"),
                }
            }
        };

        Ok(Box::new(PostgresSession {
            client,
            default_database: config
                .database
                .clone()
                .unwrap_or_else(|| "postgres".to_owned()),
            _conn_task: conn_task,
            _tunnel: tunnel,
        }))
    }
}

pub struct PostgresSession {
    client: Client,
    default_database: String,
    _conn_task: JoinHandle<()>,
    _tunnel: Option<SshTunnel>,
}

impl Drop for PostgresSession {
    fn drop(&mut self) {
        self._conn_task.abort();
    }
}

fn pg_cell_from_row(row: &Row, idx: usize) -> CellValue {
    let col_type = row.columns()[idx].type_();
    match *col_type {
        Type::BOOL => match row.try_get::<_, Option<bool>>(idx) {
            Ok(Some(v)) => CellValue::Bool(v),
            Ok(None) => CellValue::Null,
            Err(_) => CellValue::Null,
        },
        Type::INT2 => match row.try_get::<_, Option<i16>>(idx) {
            Ok(Some(v)) => CellValue::Int(i64::from(v)),
            _ => CellValue::Null,
        },
        Type::INT4 => match row.try_get::<_, Option<i32>>(idx) {
            Ok(Some(v)) => CellValue::Int(i64::from(v)),
            _ => CellValue::Null,
        },
        Type::INT8 => match row.try_get::<_, Option<i64>>(idx) {
            Ok(Some(v)) => CellValue::Int(v),
            _ => CellValue::Null,
        },
        Type::FLOAT4 => match row.try_get::<_, Option<f32>>(idx) {
            Ok(Some(v)) => CellValue::Float(f64::from(v)),
            _ => CellValue::Null,
        },
        Type::FLOAT8 => match row.try_get::<_, Option<f64>>(idx) {
            Ok(Some(v)) => CellValue::Float(v),
            _ => CellValue::Null,
        },
        Type::BYTEA => match row.try_get::<_, Option<Vec<u8>>>(idx) {
            Ok(Some(v)) => CellValue::Bytes(v),
            _ => CellValue::Null,
        },
        Type::JSON | Type::JSONB => match row.try_get::<_, Option<serde_json::Value>>(idx) {
            Ok(Some(v)) => CellValue::Json(v.to_string()),
            _ => CellValue::Null,
        },
        _ => match row.try_get::<_, Option<String>>(idx) {
            Ok(Some(s)) => CellValue::Text(s),
            Ok(None) => CellValue::Null,
            Err(_) => {
                // Fallback to raw text representation for custom/timestamp/numeric types.
                row.try_get::<_, Option<&str>>(idx)
                    .ok()
                    .flatten()
                    .map(|s| CellValue::Text(s.to_owned()))
                    .unwrap_or(CellValue::Null)
            }
        },
    }
}

fn split_pg_statements(sql: &str) -> Vec<String> {
    navidog_sql::split_statements(Dialect::Postgres, sql)
        .into_iter()
        .map(|s| s.text)
        .collect()
}

#[async_trait]
impl Session for PostgresSession {
    async fn ping(&self) -> Result<u64> {
        let start = Instant::now();
        let _ = self.client.simple_query("SELECT 1").await?;
        Ok(start.elapsed().as_millis() as u64)
    }

    async fn server_version(&self) -> Result<String> {
        let row = self.client.query_one("SELECT version()", &[]).await?;
        Ok(row.get(0))
    }

    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>> {
        let rows = self
            .client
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

    async fn list_schemas(&self, _database: Option<&str>) -> Result<Vec<SchemaInfo>> {
        let rows = self
            .client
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
        _database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
    ) -> Result<Vec<ObjectSummary>> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        match kind {
            ObjectKind::Table => {
                let rows = self
                    .client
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
                let rows = self
                    .client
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
                let rows = self
                    .client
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
                let rows = self
                    .client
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
        _database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<TableMetadata> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");

        let pk_rows = self
            .client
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

        let col_rows = self
            .client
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

        let idx_rows = self
            .client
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

        let fk_rows = self
            .client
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

        let chk_rows = self
            .client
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

        let trig_rows = self
            .client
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

        let comment: Option<String> = self
            .client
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
            database: Some(self.default_database.clone()),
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
        _database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<String> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        match kind {
            ObjectKind::View => {
                let row = self
                    .client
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
                let row = self
                    .client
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
                let meta = self.describe_table(None, Some(sc), name).await?;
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
                let row = self
                    .client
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
        let start = Instant::now();
        let sc = req.schema.as_deref().filter(|s| !s.is_empty()).unwrap_or("public");
        let meta = self.describe_table(None, Some(sc), &req.table).await.ok();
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

        let total_rows = self
            .client
            .query_one(&count_sql, &[])
            .await
            .ok()
            .map(|r| r.get::<_, i64>(0).max(0) as u64);

        let raw_rows = self.client.query(&select_sql, &[]).await?;
        let columns: Vec<ResultColumn> = if let Some(first) = raw_rows.first() {
            first
                .columns()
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
                            .unwrap_or_else(|| c.type_().name().to_owned()),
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

        let rows = raw_rows
            .iter()
            .map(|r| (0..r.len()).map(|i| pg_cell_from_row(r, i)).collect())
            .collect();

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
        _database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        changes: &[RowChange],
    ) -> Result<Vec<String>> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let stmts = build_row_change_sql(Dialect::Postgres, Some(sc), table, changes)?;
        self.client.batch_execute("BEGIN;").await?;
        for sql in &stmts {
            if let Err(err) = self.client.batch_execute(sql).await {
                let _ = self.client.batch_execute("ROLLBACK;").await;
                return Err(err).with_context(|| format!("failed executing: {sql}"));
            }
        }
        self.client.batch_execute("COMMIT;").await?;
        Ok(stmts)
    }

    async fn execute_sql(&self, _database: Option<&str>, sql: &str) -> Result<QueryExecution> {
        let total_start = Instant::now();
        let statements = split_pg_statements(sql);
        let mut results = Vec::new();

        for stmt_sql in statements {
            let start = Instant::now();
            let prepared = self.client.prepare(&stmt_sql).await;
            match prepared {
                Ok(stmt) if !stmt.columns().is_empty() => {
                    let raw_rows = self.client.query(&stmt, &[]).await?;
                    let columns: Vec<ResultColumn> = stmt
                        .columns()
                        .iter()
                        .map(|c| ResultColumn {
                            name: c.name().to_owned(),
                            data_type: c.type_().name().to_owned(),
                            primary_key: false,
                            foreign_key: false,
                            nullable: true,
                            comment: None,
                        })
                        .collect();
                    let rows: Vec<Vec<CellValue>> = raw_rows
                        .iter()
                        .map(|r| (0..r.len()).map(|i| pg_cell_from_row(r, i)).collect())
                        .collect();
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
                }
                Ok(stmt) => {
                    let affected = self.client.execute(&stmt, &[]).await?;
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
                Err(_) => {
                    // DDL or utility commands that cannot be prepared fall back to batch_execute.
                    self.client.batch_execute(&stmt_sql).await?;
                    results.push(QueryResultSet {
                        statement: stmt_sql,
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected_rows: 0,
                        elapsed_ms: start.elapsed().as_millis() as u64,
                        message: "Command completed".to_owned(),
                        editable_table: None,
                        editable_schema: None,
                    });
                }
            }
        }

        Ok(QueryExecution {
            results,
            total_elapsed_ms: total_start.elapsed().as_millis() as u64,
        })
    }

    async fn explain_sql(&self, database: Option<&str>, sql: &str) -> Result<QueryResultSet> {
        let explain = format!("EXPLAIN (ANALYZE false, FORMAT TEXT) {}", sql.trim().trim_end_matches(';'));
        let exec = self.execute_sql(database, &explain).await?;
        exec.results
            .into_iter()
            .next()
            .ok_or_else(|| anyhow!("EXPLAIN produced no output"))
    }

    async fn begin_tx(&self) -> Result<()> {
        self.client.batch_execute("BEGIN;").await?;
        Ok(())
    }

    async fn commit_tx(&self) -> Result<()> {
        self.client.batch_execute("COMMIT;").await?;
        Ok(())
    }

    async fn rollback_tx(&self) -> Result<()> {
        self.client.batch_execute("ROLLBACK;").await?;
        Ok(())
    }

    async fn maintain_table(
        &self,
        _database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        action: MaintenanceAction,
    ) -> Result<MaintenanceOutput> {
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
        self.client.batch_execute(&sql).await?;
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
        let mut sql = format!("CREATE DATABASE {}", quote_ident(Dialect::Postgres, name));
        if let Some(enc) = charset.filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" ENCODING '{enc}'"));
        }
        if let Some(col) = collation.filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" LC_COLLATE '{col}'"));
        }
        self.client.batch_execute(&sql).await?;
        Ok(())
    }

    async fn create_schema(
        &self,
        _database: Option<&str>,
        name: &str,
        owner: Option<&str>,
    ) -> Result<()> {
        let mut sql = format!("CREATE SCHEMA {}", quote_ident(Dialect::Postgres, name));
        if let Some(o) = owner.filter(|s| !s.is_empty()) {
            sql.push_str(&format!(" AUTHORIZATION {}", quote_ident(Dialect::Postgres, o)));
        }
        self.client.batch_execute(&sql).await?;
        Ok(())
    }

    async fn drop_object(
        &self,
        _database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<()> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let target = quote_table(Dialect::Postgres, Some(sc), name);
        let kw = match kind {
            ObjectKind::Table => "TABLE",
            ObjectKind::View => "VIEW",
            ObjectKind::Function => "FUNCTION",
            ObjectKind::Procedure => "PROCEDURE",
            _ => bail!("unsupported PostgreSQL drop object kind {kind:?}"),
        };
        self.client
            .batch_execute(&format!("DROP {kw} IF EXISTS {target};"))
            .await?;
        Ok(())
    }

    async fn rename_object(
        &self,
        _database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        old_name: &str,
        new_name: &str,
    ) -> Result<()> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let src = quote_table(Dialect::Postgres, Some(sc), old_name);
        let dst = quote_ident(Dialect::Postgres, new_name);
        let kw = match kind {
            ObjectKind::Table => "TABLE",
            ObjectKind::View => "VIEW",
            _ => bail!("PostgreSQL direct rename only supported for tables and views"),
        };
        self.client
            .batch_execute(&format!("ALTER {kw} {src} RENAME TO {dst};"))
            .await?;
        Ok(())
    }

    async fn duplicate_table(
        &self,
        _database: Option<&str>,
        schema: Option<&str>,
        source: &str,
        target: &str,
        with_data: bool,
    ) -> Result<()> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let src = quote_table(Dialect::Postgres, Some(sc), source);
        let dst = quote_table(Dialect::Postgres, Some(sc), target);
        self.client
            .batch_execute(&format!(
                "CREATE TABLE {dst} (LIKE {src} INCLUDING ALL);"
            ))
            .await?;
        if with_data {
            self.client
                .batch_execute(&format!("INSERT INTO {dst} SELECT * FROM {src};"))
                .await?;
        }
        Ok(())
    }

    async fn truncate_table(
        &self,
        _database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let target = quote_table(Dialect::Postgres, Some(sc), table);
        self.client
            .batch_execute(&format!("TRUNCATE TABLE {target};"))
            .await?;
        Ok(())
    }

    async fn empty_table(
        &self,
        _database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()> {
        let sc = schema.filter(|s| !s.is_empty()).unwrap_or("public");
        let target = quote_table(Dialect::Postgres, Some(sc), table);
        self.client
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
        let schemas = session.list_schemas(None).await.unwrap();
        assert!(schemas.iter().any(|s| s.name == "public"));

        session
            .execute_sql(
                None,
                "DROP TABLE IF EXISTS public.navidog_it; CREATE TABLE public.navidog_it (id SERIAL PRIMARY KEY, name TEXT NOT NULL); INSERT INTO public.navidog_it (name) VALUES ('alpha'), ('beta');",
            )
            .await
            .unwrap();
        let meta = session
            .describe_table(None, Some("public"), "navidog_it")
            .await
            .unwrap();
        assert_eq!(meta.columns.len(), 2);
        let page = session
            .read_page(&TableReadRequest {
                database: None,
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
        let maint = session
            .maintain_table(None, Some("public"), "navidog_it", MaintenanceAction::Analyze)
            .await
            .unwrap();
        assert!(maint.succeeded);
        session
            .drop_object(None, Some("public"), ObjectKind::Table, "navidog_it")
            .await
            .unwrap();
    }
}
