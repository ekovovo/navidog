use anyhow::{Result, bail};
use navidog_core::Dialect;

use crate::types::{
    CellValue, FilterCombinator, FilterCondition, FilterOperator, RowChange, SortDirection,
    SortSpec,
};

/// Quotes a single SQL identifier according to dialect rules.
pub fn quote_ident(dialect: Dialect, ident: &str) -> String {
    match dialect {
        Dialect::MySql | Dialect::MariaDb => format!("`{}`", ident.replace('`', "``")),
        Dialect::Postgres | Dialect::Sqlite => format!("\"{}\"", ident.replace('"', "\"\"")),
    }
}

/// Quotes an optionally schema-qualified table or object reference.
pub fn quote_table(dialect: Dialect, schema: Option<&str>, table: &str) -> String {
    match schema.filter(|s| !s.is_empty()) {
        Some(sc) => format!("{}.{}", quote_ident(dialect, sc), quote_ident(dialect, table)),
        None => quote_ident(dialect, table),
    }
}

/// Escapes a string literal with single quotes.
pub fn quote_string(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// Formats a [`CellValue`] as a dialect-valid SQL literal for previews and staged mutations.
pub fn format_cell_sql(dialect: Dialect, value: &CellValue) -> String {
    match value {
        CellValue::Null => "NULL".to_owned(),
        CellValue::Bool(b) => match dialect {
            Dialect::Sqlite => if *b { "1" } else { "0" }.to_owned(),
            _ => if *b { "TRUE" } else { "FALSE" }.to_owned(),
        },
        CellValue::Int(i) => i.to_string(),
        CellValue::Uint(u) => u.to_string(),
        CellValue::Float(f) => {
            if f.is_finite() {
                f.to_string()
            } else {
                "NULL".to_owned()
            }
        }
        CellValue::Text(s) | CellValue::Json(s) => quote_string(s),
        CellValue::Bytes(bytes) => {
            use std::fmt::Write as _;
            let extra = match dialect {
                Dialect::Postgres => 11, // '\x'::bytea
                Dialect::MySql | Dialect::MariaDb | Dialect::Sqlite => 3, // X''
            };
            let mut out = String::with_capacity(bytes.len() * 2 + extra);
            match dialect {
                Dialect::Postgres => out.push_str("'\\x"),
                Dialect::MySql | Dialect::MariaDb | Dialect::Sqlite => out.push_str("X'"),
            }
            for &b in bytes {
                let _ = write!(out, "{b:02X}");
            }
            match dialect {
                Dialect::Postgres => out.push_str("'::bytea"),
                Dialect::MySql | Dialect::MariaDb | Dialect::Sqlite => out.push('\''),
            }
            out
        }
    }
}

/// Combines optional raw `WHERE` input and structured Filter Wizard conditions.
pub fn build_where_clause(
    dialect: Dialect,
    raw_where: Option<&str>,
    filters: &[FilterCondition],
    combinator: FilterCombinator,
) -> Option<String> {
    let mut parts = Vec::new();
    if let Some(raw) = raw_where.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("({raw})"));
    }

    if !filters.is_empty() {
        let joiner = match combinator {
            FilterCombinator::And => " AND ",
            FilterCombinator::Or => " OR ",
        };
        let rendered: Vec<String> = filters
            .iter()
            .filter(|f| !f.column.trim().is_empty())
            .map(|f| {
                let col = quote_ident(dialect, &f.column);
                let val = f.value.as_deref().unwrap_or("");
                match f.operator {
                    FilterOperator::Eq => format!("{col} = {}", quote_string(val)),
                    FilterOperator::Neq => format!("{col} <> {}", quote_string(val)),
                    FilterOperator::Gt => format!("{col} > {}", quote_string(val)),
                    FilterOperator::Gte => format!("{col} >= {}", quote_string(val)),
                    FilterOperator::Lt => format!("{col} < {}", quote_string(val)),
                    FilterOperator::Lte => format!("{col} <= {}", quote_string(val)),
                    FilterOperator::Contains => {
                        format!("{col} LIKE {}", quote_string(&format!("%{val}%")))
                    }
                    FilterOperator::StartsWith => {
                        format!("{col} LIKE {}", quote_string(&format!("{val}%")))
                    }
                    FilterOperator::EndsWith => {
                        format!("{col} LIKE {}", quote_string(&format!("%{val}")))
                    }
                    FilterOperator::IsNull => format!("{col} IS NULL"),
                    FilterOperator::IsNotNull => format!("{col} IS NOT NULL"),
                    FilterOperator::In => {
                        let items = val
                            .split(',')
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(quote_string)
                            .collect::<Vec<_>>()
                            .join(", ");
                        if items.is_empty() {
                            format!("{col} IN (NULL)")
                        } else {
                            format!("{col} IN ({items})")
                        }
                    }
                }
            })
            .collect();
        if !rendered.is_empty() {
            parts.push(format!("({})", rendered.join(joiner)));
        }
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

/// Builds an `ORDER BY ...` fragment from multi-column sort specs.
pub fn build_order_by(dialect: Dialect, sorts: &[SortSpec]) -> Option<String> {
    if sorts.is_empty() {
        return None;
    }
    let cols = sorts
        .iter()
        .map(|s| {
            let dir = match s.direction {
                SortDirection::Asc => "ASC",
                SortDirection::Desc => "DESC",
            };
            format!("{} {dir}", quote_ident(dialect, &s.column))
        })
        .collect::<Vec<_>>()
        .join(", ");
    Some(cols)
}

/// Converts staged [`RowChange`] items into reviewable dialect-specific SQL statements.
pub fn build_row_change_sql(
    dialect: Dialect,
    schema: Option<&str>,
    table: &str,
    changes: &[RowChange],
) -> Result<Vec<String>> {
    let target = quote_table(dialect, schema, table);
    let mut stmts = Vec::with_capacity(changes.len());

    for change in changes {
        match change {
            RowChange::Insert { values } => {
                if values.is_empty() {
                    stmts.push(format!("INSERT INTO {target} DEFAULT VALUES;"));
                } else {
                    let cols = values
                        .keys()
                        .map(|k| quote_ident(dialect, k))
                        .collect::<Vec<_>>()
                        .join(", ");
                    let vals = values
                        .values()
                        .map(|v| format_cell_sql(dialect, v))
                        .collect::<Vec<_>>()
                        .join(", ");
                    stmts.push(format!("INSERT INTO {target} ({cols}) VALUES ({vals});"));
                }
            }
            RowChange::Update { key, changes } => {
                if key.is_empty() {
                    bail!("cannot build UPDATE without a row key");
                }
                if changes.is_empty() {
                    continue;
                }
                let set_clause = changes
                    .iter()
                    .map(|(k, v)| {
                        format!("{} = {}", quote_ident(dialect, k), format_cell_sql(dialect, v))
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                let where_clause = build_key_predicate(dialect, key);
                stmts.push(format!("UPDATE {target} SET {set_clause} WHERE {where_clause};"));
            }
            RowChange::Delete { key } => {
                if key.is_empty() {
                    bail!("cannot build DELETE without a row key");
                }
                let where_clause = build_key_predicate(dialect, key);
                stmts.push(format!("DELETE FROM {target} WHERE {where_clause};"));
            }
        }
    }

    Ok(stmts)
}

fn build_key_predicate(
    dialect: Dialect,
    key: &std::collections::BTreeMap<String, CellValue>,
) -> String {
    key.iter()
        .map(|(k, v)| {
            let ident = quote_ident(dialect, k);
            if v.is_null() {
                format!("{ident} IS NULL")
            } else {
                format!("{ident} = {}", format_cell_sql(dialect, v))
            }
        })
        .collect::<Vec<_>>()
        .join(" AND ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn generates_dialect_quoted_mutations_and_filters() {
        let mut key = BTreeMap::new();
        key.insert("id".into(), CellValue::Int(42));
        let mut patch = BTreeMap::new();
        patch.insert("name".into(), CellValue::Text("O'Neil".into()));
        patch.insert("deleted_at".into(), CellValue::Null);

        let sql = build_row_change_sql(
            Dialect::Postgres,
            Some("public"),
            "users",
            &[RowChange::Update {
                key,
                changes: patch,
            }],
        )
        .unwrap();
        assert_eq!(
            sql[0],
            "UPDATE \"public\".\"users\" SET \"deleted_at\" = NULL, \"name\" = 'O''Neil' WHERE \"id\" = 42;"
        );

        let where_clause = build_where_clause(
            Dialect::MySql,
            Some("active = 1"),
            &[FilterCondition {
                column: "email".into(),
                operator: FilterOperator::Contains,
                value: Some("@navidog.dev".into()),
            }],
            FilterCombinator::And,
        )
        .unwrap();
        assert_eq!(
            where_clause,
            "(active = 1) AND (`email` LIKE '%@navidog.dev%')"
        );
    }
}
