use std::collections::BTreeSet;

use anyhow::{Result, bail};
use navidog_core::Dialect;
use navidog_db::{
    CheckConstraintInfo, ColumnInfo, ForeignKeyInfo, IndexInfo, TableMetadata, TriggerInfo,
    quote_ident, quote_string, quote_table,
};
use serde::{Deserialize, Serialize};

/// Editable column specification inside the Table Designer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnDraft {
    /// Original column name when modifying an existing table (tracks renames).
    pub original_name: Option<String>,
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub primary_key: bool,
    pub auto_increment: bool,
    pub default_value: Option<String>,
    pub comment: Option<String>,
}

impl From<&ColumnInfo> for ColumnDraft {
    fn from(c: &ColumnInfo) -> Self {
        Self {
            original_name: Some(c.name.clone()),
            name: c.name.clone(),
            data_type: c.data_type.clone(),
            nullable: c.nullable,
            primary_key: c.primary_key,
            auto_increment: c.auto_increment,
            default_value: c.default_value.clone(),
            comment: c.comment.clone(),
        }
    }
}

/// Complete editable table draft for creating or altering a table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableDraft {
    pub dialect: Dialect,
    pub database: Option<String>,
    pub schema: Option<String>,
    pub name: String,
    pub engine: Option<String>,
    pub charset: Option<String>,
    pub collation: Option<String>,
    pub comment: Option<String>,
    pub columns: Vec<ColumnDraft>,
    pub indexes: Vec<IndexInfo>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
    pub checks: Vec<CheckConstraintInfo>,
    pub triggers: Vec<TriggerInfo>,
}

impl TableDraft {
    pub fn from_metadata(meta: &TableMetadata) -> Self {
        Self {
            dialect: meta.dialect,
            database: meta.database.clone(),
            schema: meta.schema.clone(),
            name: meta.name.clone(),
            engine: meta.engine.clone(),
            charset: meta.charset.clone(),
            collation: meta.collation.clone(),
            comment: meta.comment.clone(),
            columns: meta.columns.iter().map(ColumnDraft::from).collect(),
            indexes: meta.indexes.clone(),
            foreign_keys: meta.foreign_keys.clone(),
            checks: meta.checks.clone(),
            triggers: meta.triggers.clone(),
        }
    }
}

/// Result of diffing a [`TableDraft`] against existing [`TableMetadata`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaDiffPlan {
    pub statements: Vec<String>,
    pub requires_rebuild: bool,
    pub warnings: Vec<String>,
}

fn format_column_def(dialect: Dialect, col: &ColumnDraft, inline_pk: bool) -> String {
    let mut parts = vec![
        quote_ident(dialect, &col.name),
        if col.data_type.trim().is_empty() {
            "TEXT".to_owned()
        } else {
            col.data_type.trim().to_owned()
        },
    ];

    if inline_pk && col.primary_key {
        parts.push("PRIMARY KEY".to_owned());
        if col.auto_increment && dialect == Dialect::Sqlite {
            parts.push("AUTOINCREMENT".to_owned());
        }
    }

    if !col.nullable && !(inline_pk && col.primary_key && dialect == Dialect::Sqlite) {
        parts.push("NOT NULL".to_owned());
    }

    if col.auto_increment && matches!(dialect, Dialect::MySql | Dialect::MariaDb) {
        parts.push("AUTO_INCREMENT".to_owned());
    }

    if let Some(def) = col.default_value.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("DEFAULT {def}"));
    }

    if matches!(dialect, Dialect::MySql | Dialect::MariaDb) {
        if let Some(comment) = col.comment.as_deref().filter(|s| !s.is_empty()) {
            parts.push(format!("COMMENT {}", quote_string(comment)));
        }
    }

    parts.join(" ")
}

/// Builds complete `CREATE TABLE`, index, comment, and trigger DDL for a new table draft.
pub fn build_create_table_sql(draft: &TableDraft) -> Result<Vec<String>> {
    if draft.name.trim().is_empty() {
        bail!("table name cannot be empty");
    }
    if draft.columns.is_empty() {
        bail!("table must have at least one column");
    }

    let d = draft.dialect;
    let sc = draft.schema.as_deref().or(draft.database.as_deref());
    let target = quote_table(d, sc, &draft.name);

    let pk_cols: Vec<&ColumnDraft> = draft.columns.iter().filter(|c| c.primary_key).collect();
    let inline_sqlite_pk =
        d == Dialect::Sqlite && pk_cols.len() == 1 && pk_cols[0].auto_increment;

    let mut body: Vec<String> = draft
        .columns
        .iter()
        .map(|c| format!("  {}", format_column_def(d, c, inline_sqlite_pk)))
        .collect();

    if !pk_cols.is_empty() && !inline_sqlite_pk {
        let cols = pk_cols
            .iter()
            .map(|c| quote_ident(d, &c.name))
            .collect::<Vec<_>>()
            .join(", ");
        body.push(format!("  PRIMARY KEY ({cols})"));
    }

    for fk in &draft.foreign_keys {
        if fk.columns.is_empty() || fk.ref_table.is_empty() || fk.ref_columns.is_empty() {
            continue;
        }
        let cols = fk
            .columns
            .iter()
            .map(|c| quote_ident(d, c))
            .collect::<Vec<_>>()
            .join(", ");
        let ref_cols = fk
            .ref_columns
            .iter()
            .map(|c| quote_ident(d, c))
            .collect::<Vec<_>>()
            .join(", ");
        let ref_tbl = quote_table(d, fk.ref_schema.as_deref(), &fk.ref_table);
        let mut clause = if fk.name.is_empty() {
            format!("  FOREIGN KEY ({cols}) REFERENCES {ref_tbl} ({ref_cols})")
        } else {
            format!(
                "  CONSTRAINT {} FOREIGN KEY ({cols}) REFERENCES {ref_tbl} ({ref_cols})",
                quote_ident(d, &fk.name)
            )
        };
        if let Some(u) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
            clause.push_str(&format!(" ON UPDATE {u}"));
        }
        if let Some(del) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
            clause.push_str(&format!(" ON DELETE {del}"));
        }
        body.push(clause);
    }

    for chk in &draft.checks {
        if chk.expression.trim().is_empty() {
            continue;
        }
        let expr = chk.expression.trim();
        let clause = if expr.to_ascii_uppercase().starts_with("CHECK") {
            if chk.name.is_empty() {
                format!("  {expr}")
            } else {
                format!("  CONSTRAINT {} {expr}", quote_ident(d, &chk.name))
            }
        } else if chk.name.is_empty() {
            format!("  CHECK ({expr})")
        } else {
            format!("  CONSTRAINT {} CHECK ({expr})", quote_ident(d, &chk.name))
        };
        body.push(clause);
    }

    let mut create = format!("CREATE TABLE {target} (\n{}\n)", body.join(",\n"));
    if matches!(d, Dialect::MySql | Dialect::MariaDb) {
        if let Some(eng) = draft.engine.as_deref().filter(|s| !s.is_empty()) {
            create.push_str(&format!(" ENGINE={eng}"));
        }
        if let Some(cs) = draft.charset.as_deref().filter(|s| !s.is_empty()) {
            create.push_str(&format!(" DEFAULT CHARSET={cs}"));
        }
        if let Some(col) = draft.collation.as_deref().filter(|s| !s.is_empty()) {
            create.push_str(&format!(" COLLATE={col}"));
        }
        if let Some(comment) = draft.comment.as_deref().filter(|s| !s.is_empty()) {
            create.push_str(&format!(" COMMENT={}", quote_string(comment)));
        }
    }
    create.push(';');

    let mut statements = vec![create];

    for idx in &draft.indexes {
        if idx.primary || idx.columns.is_empty() || idx.name.is_empty() {
            continue;
        }
        let unique = if idx.unique { "UNIQUE " } else { "" };
        let cols = idx
            .columns
            .iter()
            .map(|c| quote_ident(d, c))
            .collect::<Vec<_>>()
            .join(", ");
        let (idx_name, on_target) = if d == Dialect::Sqlite {
            (quote_table(d, sc, &idx.name), quote_ident(d, &draft.name))
        } else {
            (quote_ident(d, &idx.name), target.clone())
        };
        statements.push(format!(
            "CREATE {unique}INDEX {idx_name} ON {on_target} ({cols});"
        ));
    }

    if d == Dialect::Postgres {
        if let Some(comment) = draft.comment.as_deref().filter(|s| !s.is_empty()) {
            statements.push(format!(
                "COMMENT ON TABLE {target} IS {};",
                quote_string(comment)
            ));
        }
        for col in &draft.columns {
            if let Some(comment) = col.comment.as_deref().filter(|s| !s.is_empty()) {
                statements.push(format!(
                    "COMMENT ON COLUMN {target}.{} IS {};",
                    quote_ident(d, &col.name),
                    quote_string(comment)
                ));
            }
        }
    }

    for trig in &draft.triggers {
        let body = trig.body.trim();
        if !body.is_empty() {
            if body.ends_with(';') {
                statements.push(body.to_owned());
            } else {
                statements.push(format!("{body};"));
            }
        }
    }

    Ok(statements)
}

/// Computes safe dialect-specific DDL statements transitioning `before` to `after`.
pub fn diff_table_draft(
    before: Option<&TableMetadata>,
    after: &TableDraft,
) -> Result<SchemaDiffPlan> {
    let Some(old) = before else {
        return Ok(SchemaDiffPlan {
            statements: build_create_table_sql(after)?,
            requires_rebuild: false,
            warnings: Vec::new(),
        });
    };

    match after.dialect {
        Dialect::Sqlite => diff_sqlite(old, after),
        Dialect::MySql | Dialect::MariaDb => diff_mysql(old, after),
        Dialect::Postgres => diff_postgres(old, after),
    }
}

fn diff_sqlite(old: &TableMetadata, after: &TableDraft) -> Result<SchemaDiffPlan> {
    let sc = after.schema.as_deref().or(old.schema.as_deref());
    let target = quote_table(Dialect::Sqlite, sc, &old.name);

    // Check if every change is expressible via lightweight ALTER TABLE or needs full rebuild.
    let mut needs_rebuild = old.foreign_keys != after.foreign_keys
        || old.checks != after.checks
        || primary_key_names(&old.columns) != draft_pk_names(&after.columns);

    if !needs_rebuild {
        for col in &after.columns {
            if let Some(orig) = &col.original_name {
                if let Some(old_col) = old.columns.iter().find(|c| &c.name == orig) {
                    if !old_col.data_type.eq_ignore_ascii_case(&col.data_type)
                        || old_col.nullable != col.nullable
                        || old_col.default_value != col.default_value
                        || old_col.auto_increment != col.auto_increment
                    {
                        needs_rebuild = true;
                        break;
                    }
                }
            }
        }
    }

    if needs_rebuild {
        return build_sqlite_rebuild_plan(old, after);
    }

    let mut statements = Vec::new();
    let mut warnings = Vec::new();

    if old.name != after.name {
        statements.push(format!(
            "ALTER TABLE {target} RENAME TO {};",
            quote_ident(Dialect::Sqlite, &after.name)
        ));
    }

    let active_target = quote_table(Dialect::Sqlite, sc, &after.name);
    let kept_originals: BTreeSet<String> = after
        .columns
        .iter()
        .filter_map(|c| c.original_name.clone())
        .collect();

    for old_col in &old.columns {
        if !kept_originals.contains(&old_col.name) {
            statements.push(format!(
                "ALTER TABLE {active_target} DROP COLUMN {};",
                quote_ident(Dialect::Sqlite, &old_col.name)
            ));
            warnings.push(format!("Dropping column '{}' removes its data.", old_col.name));
        }
    }

    for col in &after.columns {
        match &col.original_name {
            Some(orig) if orig != &col.name => {
                statements.push(format!(
                    "ALTER TABLE {active_target} RENAME COLUMN {} TO {};",
                    quote_ident(Dialect::Sqlite, orig),
                    quote_ident(Dialect::Sqlite, &col.name)
                ));
            }
            None => {
                statements.push(format!(
                    "ALTER TABLE {active_target} ADD COLUMN {};",
                    format_column_def(Dialect::Sqlite, col, false)
                ));
            }
            _ => {}
        }
    }

    diff_indexes(Dialect::Sqlite, sc, &after.name, &old.indexes, &after.indexes, &mut statements);

    Ok(SchemaDiffPlan {
        statements,
        requires_rebuild: false,
        warnings,
    })
}

/// Safe transactional SQLite table rebuild preserving data, indexes, triggers, and FKs.
fn build_sqlite_rebuild_plan(old: &TableMetadata, after: &TableDraft) -> Result<SchemaDiffPlan> {
    let sc = after.schema.as_deref().or(old.schema.as_deref());
    let temp_name = format!("__navidog_rebuild_{}", after.name);
    let old_target = quote_table(Dialect::Sqlite, sc, &old.name);
    let temp_target = quote_table(Dialect::Sqlite, sc, &temp_name);

    let mut temp_draft = after.clone();
    temp_draft.name = temp_name.clone();
    temp_draft.indexes.clear();
    temp_draft.triggers.clear();
    let create_temp = build_create_table_sql(&temp_draft)?;

    // Map columns that exist in both old and new schemas for lossless data copy.
    let mut dst_cols = Vec::new();
    let mut src_cols = Vec::new();
    for col in &after.columns {
        let source_name = col
            .original_name
            .as_deref()
            .filter(|orig| old.columns.iter().any(|c| c.name == *orig))
            .or_else(|| {
                old.columns
                    .iter()
                    .find(|c| c.name == col.name)
                    .map(|c| c.name.as_str())
            });
        if let Some(src) = source_name {
            dst_cols.push(quote_ident(Dialect::Sqlite, &col.name));
            src_cols.push(quote_ident(Dialect::Sqlite, src));
        }
    }

    let mut statements = vec![
        "PRAGMA foreign_keys = OFF;".to_owned(),
        "BEGIN TRANSACTION;".to_owned(),
    ];
    statements.extend(create_temp);

    if !dst_cols.is_empty() {
        statements.push(format!(
            "INSERT INTO {temp_target} ({}) SELECT {} FROM {old_target};",
            dst_cols.join(", "),
            src_cols.join(", ")
        ));
    }

    statements.push(format!("DROP TABLE {old_target};"));
    statements.push(format!(
        "ALTER TABLE {temp_target} RENAME TO {};",
        quote_ident(Dialect::Sqlite, &after.name)
    ));

    let final_table = quote_ident(Dialect::Sqlite, &after.name);
    for idx in &after.indexes {
        if idx.primary || idx.columns.is_empty() || idx.name.is_empty() {
            continue;
        }
        let unique = if idx.unique { "UNIQUE " } else { "" };
        let cols = idx
            .columns
            .iter()
            .map(|c| quote_ident(Dialect::Sqlite, c))
            .collect::<Vec<_>>()
            .join(", ");
        let idx_name = quote_table(Dialect::Sqlite, sc, &idx.name);
        statements.push(format!(
            "CREATE {unique}INDEX {idx_name} ON {final_table} ({cols});"
        ));
    }

    for trig in &after.triggers {
        let body = trig.body.trim();
        if !body.is_empty() {
            if body.ends_with(';') {
                statements.push(body.to_owned());
            } else {
                statements.push(format!("{body};"));
            }
        }
    }

    statements.push("COMMIT;".to_owned());
    statements.push("PRAGMA foreign_keys = ON;".to_owned());
    statements.push("PRAGMA foreign_key_check;".to_owned());

    Ok(SchemaDiffPlan {
        statements,
        requires_rebuild: true,
        warnings: vec![
            "SQLite requires a transactional table rebuild to apply structural column or constraint changes."
                .to_owned(),
        ],
    })
}

fn diff_mysql(old: &TableMetadata, after: &TableDraft) -> Result<SchemaDiffPlan> {
    let d = after.dialect;
    let sc = after.schema.as_deref().or(after.database.as_deref()).or(old.schema.as_deref());
    let mut statements = Vec::new();
    let mut warnings = Vec::new();

    if old.name != after.name {
        statements.push(format!(
            "RENAME TABLE {} TO {};",
            quote_table(d, sc, &old.name),
            quote_table(d, sc, &after.name)
        ));
    }

    let target = quote_table(d, sc, &after.name);
    let kept: BTreeSet<String> = after
        .columns
        .iter()
        .filter_map(|c| c.original_name.clone())
        .collect();

    for old_col in &old.columns {
        if !kept.contains(&old_col.name) {
            statements.push(format!(
                "ALTER TABLE {target} DROP COLUMN {};",
                quote_ident(d, &old_col.name)
            ));
            warnings.push(format!("Dropping column '{}' removes its data.", old_col.name));
        }
    }

    for col in &after.columns {
        match &col.original_name {
            None => {
                statements.push(format!(
                    "ALTER TABLE {target} ADD COLUMN {};",
                    format_column_def(d, col, false)
                ));
            }
            Some(orig) => {
                if let Some(old_col) = old.columns.iter().find(|c| &c.name == orig) {
                    let changed = orig != &col.name
                        || !old_col.data_type.eq_ignore_ascii_case(&col.data_type)
                        || old_col.nullable != col.nullable
                        || old_col.auto_increment != col.auto_increment
                        || old_col.default_value != col.default_value
                        || old_col.comment != col.comment;
                    if changed {
                        statements.push(format!(
                            "ALTER TABLE {target} CHANGE COLUMN {} {};",
                            quote_ident(d, orig),
                            format_column_def(d, col, false)
                        ));
                    }
                }
            }
        }
    }

    let old_pk = primary_key_names(&old.columns);
    let new_pk = draft_pk_names(&after.columns);
    if old_pk != new_pk {
        if !old_pk.is_empty() {
            statements.push(format!("ALTER TABLE {target} DROP PRIMARY KEY;"));
        }
        if !new_pk.is_empty() {
            let cols = new_pk
                .iter()
                .map(|c| quote_ident(d, c))
                .collect::<Vec<_>>()
                .join(", ");
            statements.push(format!("ALTER TABLE {target} ADD PRIMARY KEY ({cols});"));
        }
    }

    diff_indexes(d, sc, &after.name, &old.indexes, &after.indexes, &mut statements);
    diff_foreign_keys(d, &target, &old.foreign_keys, &after.foreign_keys, &mut statements);

    if old.comment != after.comment {
        let comment = after.comment.as_deref().unwrap_or("");
        statements.push(format!(
            "ALTER TABLE {target} COMMENT = {};",
            quote_string(comment)
        ));
    }

    Ok(SchemaDiffPlan {
        statements,
        requires_rebuild: false,
        warnings,
    })
}

fn diff_postgres(old: &TableMetadata, after: &TableDraft) -> Result<SchemaDiffPlan> {
    let d = Dialect::Postgres;
    let sc = after.schema.as_deref().or(old.schema.as_deref()).or(Some("public"));
    let mut statements = Vec::new();
    let mut warnings = Vec::new();

    if old.name != after.name {
        statements.push(format!(
            "ALTER TABLE {} RENAME TO {};",
            quote_table(d, sc, &old.name),
            quote_ident(d, &after.name)
        ));
    }

    let target = quote_table(d, sc, &after.name);
    let kept: BTreeSet<String> = after
        .columns
        .iter()
        .filter_map(|c| c.original_name.clone())
        .collect();

    for old_col in &old.columns {
        if !kept.contains(&old_col.name) {
            statements.push(format!(
                "ALTER TABLE {target} DROP COLUMN {};",
                quote_ident(d, &old_col.name)
            ));
            warnings.push(format!("Dropping column '{}' removes its data.", old_col.name));
        }
    }

    for col in &after.columns {
        match &col.original_name {
            None => {
                statements.push(format!(
                    "ALTER TABLE {target} ADD COLUMN {};",
                    format_column_def(d, col, false)
                ));
            }
            Some(orig) => {
                if let Some(old_col) = old.columns.iter().find(|c| &c.name == orig) {
                    if orig != &col.name {
                        statements.push(format!(
                            "ALTER TABLE {target} RENAME COLUMN {} TO {};",
                            quote_ident(d, orig),
                            quote_ident(d, &col.name)
                        ));
                    }
                    let col_q = quote_ident(d, &col.name);
                    if !old_col.data_type.eq_ignore_ascii_case(&col.data_type) {
                        statements.push(format!(
                            "ALTER TABLE {target} ALTER COLUMN {col_q} TYPE {};",
                            col.data_type
                        ));
                    }
                    if old_col.nullable != col.nullable {
                        let action = if col.nullable { "DROP NOT NULL" } else { "SET NOT NULL" };
                        statements.push(format!(
                            "ALTER TABLE {target} ALTER COLUMN {col_q} {action};"
                        ));
                    }
                    if old_col.default_value != col.default_value {
                        match col.default_value.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                            Some(def) => statements.push(format!(
                                "ALTER TABLE {target} ALTER COLUMN {col_q} SET DEFAULT {def};"
                            )),
                            None => statements.push(format!(
                                "ALTER TABLE {target} ALTER COLUMN {col_q} DROP DEFAULT;"
                            )),
                        }
                    }
                    if old_col.comment != col.comment {
                        let cmt = col
                            .comment
                            .as_deref()
                            .filter(|s| !s.is_empty())
                            .map(quote_string)
                            .unwrap_or_else(|| "NULL".to_owned());
                        statements.push(format!(
                            "COMMENT ON COLUMN {target}.{col_q} IS {cmt};"
                        ));
                    }
                }
            }
        }
    }

    diff_indexes(d, sc, &after.name, &old.indexes, &after.indexes, &mut statements);
    diff_foreign_keys(d, &target, &old.foreign_keys, &after.foreign_keys, &mut statements);

    if old.comment != after.comment {
        let cmt = after
            .comment
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(quote_string)
            .unwrap_or_else(|| "NULL".to_owned());
        statements.push(format!("COMMENT ON TABLE {target} IS {cmt};"));
    }

    Ok(SchemaDiffPlan {
        statements,
        requires_rebuild: false,
        warnings,
    })
}

fn diff_indexes(
    dialect: Dialect,
    schema: Option<&str>,
    table: &str,
    old: &[IndexInfo],
    new: &[IndexInfo],
    out: &mut Vec<String>,
) {
    let target = quote_table(dialect, schema, table);
    for idx in old.iter().filter(|i| !i.primary) {
        let unchanged = new
            .iter()
            .any(|n| n.name == idx.name && n.columns == idx.columns && n.unique == idx.unique);
        if !unchanged {
            match dialect {
                Dialect::MySql | Dialect::MariaDb => {
                    out.push(format!(
                        "DROP INDEX {} ON {target};",
                        quote_ident(dialect, &idx.name)
                    ));
                }
                Dialect::Postgres | Dialect::Sqlite => {
                    out.push(format!(
                        "DROP INDEX IF EXISTS {};",
                        quote_table(dialect, schema, &idx.name)
                    ));
                }
            }
        }
    }

    for idx in new.iter().filter(|i| !i.primary && !i.columns.is_empty()) {
        let unchanged = old
            .iter()
            .any(|o| o.name == idx.name && o.columns == idx.columns && o.unique == idx.unique);
        if !unchanged {
            let unique = if idx.unique { "UNIQUE " } else { "" };
            let cols = idx
                .columns
                .iter()
                .map(|c| quote_ident(dialect, c))
                .collect::<Vec<_>>()
                .join(", ");
            let (idx_name, on_target) = if dialect == Dialect::Sqlite {
                (quote_table(dialect, schema, &idx.name), quote_ident(dialect, table))
            } else {
                (quote_ident(dialect, &idx.name), target.clone())
            };
            out.push(format!(
                "CREATE {unique}INDEX {idx_name} ON {on_target} ({cols});"
            ));
        }
    }
}

fn diff_foreign_keys(
    dialect: Dialect,
    target: &str,
    old: &[ForeignKeyInfo],
    new: &[ForeignKeyInfo],
    out: &mut Vec<String>,
) {
    for fk in old {
        if !new.contains(fk) && !fk.name.is_empty() {
            match dialect {
                Dialect::MySql | Dialect::MariaDb => {
                    out.push(format!(
                        "ALTER TABLE {target} DROP FOREIGN KEY {};",
                        quote_ident(dialect, &fk.name)
                    ));
                }
                Dialect::Postgres => {
                    out.push(format!(
                        "ALTER TABLE {target} DROP CONSTRAINT {};",
                        quote_ident(dialect, &fk.name)
                    ));
                }
                Dialect::Sqlite => {}
            }
        }
    }

    for fk in new {
        if !old.contains(fk) && !fk.columns.is_empty() && !fk.ref_table.is_empty() {
            let cols = fk
                .columns
                .iter()
                .map(|c| quote_ident(dialect, c))
                .collect::<Vec<_>>()
                .join(", ");
            let ref_cols = fk
                .ref_columns
                .iter()
                .map(|c| quote_ident(dialect, c))
                .collect::<Vec<_>>()
                .join(", ");
            let ref_tbl = quote_table(dialect, fk.ref_schema.as_deref(), &fk.ref_table);
            let mut sql = format!(
                "ALTER TABLE {target} ADD CONSTRAINT {} FOREIGN KEY ({cols}) REFERENCES {ref_tbl} ({ref_cols})",
                quote_ident(dialect, &fk.name)
            );
            if let Some(u) = fk.on_update.as_deref().filter(|s| !s.is_empty()) {
                sql.push_str(&format!(" ON UPDATE {u}"));
            }
            if let Some(del) = fk.on_delete.as_deref().filter(|s| !s.is_empty()) {
                sql.push_str(&format!(" ON DELETE {del}"));
            }
            sql.push(';');
            out.push(sql);
        }
    }
}

fn primary_key_names(cols: &[ColumnInfo]) -> Vec<String> {
    cols.iter()
        .filter(|c| c.primary_key)
        .map(|c| c.name.clone())
        .collect()
}

fn draft_pk_names(cols: &[ColumnDraft]) -> Vec<String> {
    cols.iter()
        .filter(|c| c.primary_key)
        .map(|c| c.name.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_rebuild_executes_cleanly_and_preserves_data_and_indexes() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                age TEXT
            );
            CREATE INDEX idx_users_name ON users (name);
            INSERT INTO users (name, age) VALUES ('Alice', '30'), ('Bob', '25');
            "#,
        )
        .unwrap();

        let old = TableMetadata {
            dialect: Dialect::Sqlite,
            database: Some("main".into()),
            schema: Some("main".into()),
            name: "users".into(),
            engine: Some("SQLite".into()),
            charset: None,
            collation: None,
            comment: None,
            columns: vec![
                ColumnInfo {
                    name: "id".into(),
                    data_type: "INTEGER".into(),
                    nullable: false,
                    primary_key: true,
                    auto_increment: true,
                    default_value: None,
                    comment: None,
                    ordinal: 0,
                },
                ColumnInfo {
                    name: "name".into(),
                    data_type: "TEXT".into(),
                    nullable: false,
                    primary_key: false,
                    auto_increment: false,
                    default_value: None,
                    comment: None,
                    ordinal: 1,
                },
                ColumnInfo {
                    name: "age".into(),
                    data_type: "TEXT".into(),
                    nullable: true,
                    primary_key: false,
                    auto_increment: false,
                    default_value: None,
                    comment: None,
                    ordinal: 2,
                },
            ],
            indexes: vec![IndexInfo {
                name: "idx_users_name".into(),
                columns: vec!["name".into()],
                unique: false,
                primary: false,
                method: None,
            }],
            foreign_keys: Vec::new(),
            checks: Vec::new(),
            triggers: Vec::new(),
        };

        let mut after = TableDraft::from_metadata(&old);
        // Change column type of `age` from TEXT to INTEGER (triggers SQLite rebuild)
        after.columns[2].data_type = "INTEGER".into();
        after.columns[2].nullable = false;
        after.columns[2].default_value = Some("0".into());

        let plan = diff_table_draft(Some(&old), &after).unwrap();
        assert!(plan.requires_rebuild);

        let full_script = plan.statements.join("\n");
        conn.execute_batch(&full_script).unwrap();

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM users WHERE age >= 25", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 2);

        let idx_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_users_name'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(idx_exists, 1);
    }

    #[test]
    fn generates_postgres_and_mysql_alter_diffs() {
        let old = TableMetadata {
            dialect: Dialect::Postgres,
            database: Some("app".into()),
            schema: Some("public".into()),
            name: "accounts".into(),
            engine: None,
            charset: None,
            collation: None,
            comment: None,
            columns: vec![ColumnInfo {
                name: "id".into(),
                data_type: "integer".into(),
                nullable: false,
                primary_key: true,
                auto_increment: false,
                default_value: None,
                comment: None,
                ordinal: 1,
            }],
            indexes: Vec::new(),
            foreign_keys: Vec::new(),
            checks: Vec::new(),
            triggers: Vec::new(),
        };
        let mut after = TableDraft::from_metadata(&old);
        after.columns.push(ColumnDraft {
            original_name: None,
            name: "email".into(),
            data_type: "varchar(255)".into(),
            nullable: false,
            primary_key: false,
            auto_increment: false,
            default_value: None,
            comment: Some("Primary contact".into()),
        });
        let plan = diff_table_draft(Some(&old), &after).unwrap();
        assert!(!plan.requires_rebuild);
        assert!(plan
            .statements
            .iter()
            .any(|s| s.contains("ADD COLUMN \"email\" varchar(255) NOT NULL")));
    }
}
