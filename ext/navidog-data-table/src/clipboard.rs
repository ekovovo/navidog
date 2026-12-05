//! Rectangular TSV/CSV matrix paste parser and multi-format copy serializers
//! (TSV, CSV, JSON, dialect-quoted INSERT SQL).

use serde::{Deserialize, Serialize};

/// Cell patch produced by pasting a rectangular TSV/CSV matrix starting at `(anchor_row, anchor_col)`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatrixPatch {
    pub row: usize,
    pub col: usize,
    pub value: Option<String>,
}

/// Parses clipboard TSV text into rectangular cell patches anchored at `(anchor_row, anchor_col)`.
/// Literal `NULL` tokens (unquoted) map to `None` when `treat_null_literal` is true.
pub fn parse_tsv_paste(
    text: &str,
    anchor_row: usize,
    anchor_col: usize,
    col_count: usize,
    treat_null_literal: bool,
) -> Vec<MatrixPatch> {
    let mut patches = Vec::new();
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.trim_end_matches('\n').split('\n').collect();

    for (r_off, line) in lines.iter().enumerate() {
        for (c_off, raw) in line.split('\t').enumerate() {
            let target_col = anchor_col + c_off;
            if col_count > 0 && target_col >= col_count {
                continue;
            }
            let val = if treat_null_literal && raw == "NULL" {
                None
            } else {
                Some(raw.to_owned())
            };
            patches.push(MatrixPatch {
                row: anchor_row + r_off,
                col: target_col,
                value: val,
            });
        }
    }
    patches
}

/// Formats selected rows as TSV (Excel / spreadsheet compatible).
pub fn format_tsv(columns: &[String], rows: &[Vec<Option<String>>], include_header: bool) -> String {
    let mut lines = Vec::new();
    if include_header && !columns.is_empty() {
        lines.push(columns.join("\t"));
    }
    for row in rows {
        let cells: Vec<String> = row
            .iter()
            .map(|c| c.as_deref().unwrap_or("NULL").replace(['\t', '\n'], " "))
            .collect();
        lines.push(cells.join("\t"));
    }
    lines.join("\n")
}

/// Formats selected rows as RFC 4180 CSV.
pub fn format_csv(columns: &[String], rows: &[Vec<Option<String>>], include_header: bool) -> String {
    let escape = |s: &str| {
        if s.contains([',', '"', '\n', '\r']) {
            format!("\"{}\"", s.replace('"', "\"\""))
        } else {
            s.to_owned()
        }
    };
    let mut lines = Vec::new();
    if include_header && !columns.is_empty() {
        lines.push(columns.iter().map(|c| escape(c)).collect::<Vec<_>>().join(","));
    }
    for row in rows {
        let cells: Vec<String> = row
            .iter()
            .map(|c| c.as_deref().map(escape).unwrap_or_default())
            .collect();
        lines.push(cells.join(","));
    }
    lines.join("\n")
}

/// Formats selected rows as a pretty-printed JSON array of objects.
pub fn format_json(columns: &[String], rows: &[Vec<Option<String>>]) -> String {
    let objects: Vec<serde_json::Map<String, serde_json::Value>> = rows
        .iter()
        .map(|row| {
            let mut obj = serde_json::Map::new();
            for (idx, col) in columns.iter().enumerate() {
                let val = match row.get(idx).and_then(|v| v.as_ref()) {
                    Some(s) => serde_json::Value::String(s.clone()),
                    None => serde_json::Value::Null,
                };
                obj.insert(col.clone(), val);
            }
            obj
        })
        .collect();
    serde_json::to_string_pretty(&objects).unwrap_or_else(|_| "[]".to_owned())
}

/// Formats selected rows as dialect-quoted `INSERT INTO ... VALUES (...);` statements.
pub fn format_insert_sql(
    dialect: &str,
    table: &str,
    columns: &[String],
    rows: &[Vec<Option<String>>],
) -> String {
    let quote_id = |id: &str| match dialect.to_ascii_lowercase().as_str() {
        "mysql" | "mariadb" => format!("`{}`", id.replace('`', "``")),
        _ => format!("\"{}\"", id.replace('"', "\"\"")),
    };
    let cols = columns.iter().map(|c| quote_id(c)).collect::<Vec<_>>().join(", ");
    let tbl = quote_id(table);
    rows.iter()
        .map(|row| {
            let vals = row
                .iter()
                .map(|c| match c {
                    None => "NULL".to_owned(),
                    Some(s) => format!("'{}'", s.replace('\'', "''")),
                })
                .collect::<Vec<_>>()
                .join(", ");
            format!("INSERT INTO {tbl} ({cols}) VALUES ({vals});")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rectangular_tsv_paste_and_exports_all_formats() {
        let patches = parse_tsv_paste("Alice\tNULL\nBob\t42\n", 1, 0, 3, true);
        assert_eq!(patches.len(), 4);
        assert_eq!(patches[1], MatrixPatch { row: 1, col: 1, value: None });
        assert_eq!(
            patches[3],
            MatrixPatch {
                row: 2,
                col: 1,
                value: Some("42".into())
            }
        );

        let cols = vec!["name".into(), "note".into()];
        let rows = vec![vec![Some("O'Neil, Jr.".into()), None]];
        assert!(format_csv(&cols, &rows, true).contains("\"O'Neil, Jr.\","));
        assert!(format_tsv(&cols, &rows, true).contains("O'Neil, Jr.\tNULL"));
        assert!(format_json(&cols, &rows).contains("\"note\": null"));
        assert_eq!(
            format_insert_sql("mysql", "users", &cols, &rows),
            "INSERT INTO `users` (`name`, `note`) VALUES ('O''Neil, Jr.', NULL);"
        );
    }
}
