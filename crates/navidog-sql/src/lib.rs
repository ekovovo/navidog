use std::collections::{BTreeMap, HashSet};

use navidog_core::Dialect;
use serde::{Deserialize, Serialize};

/// A single SQL statement with byte offsets inside the editor buffer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlStatement {
    pub text: String,
    pub start: usize,
    pub end: usize,
}

/// Token kind produced by the dialect-aware SQL lexer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenKind {
    Word,
    String,
    QuotedIdent,
    Number,
    Comment,
    Symbol,
    Semicolon,
    Whitespace,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    pub kind: TokenKind,
    pub text: String,
    pub start: usize,
    pub end: usize,
}

/// Tokenizes SQL across MySQL, MariaDB, PostgreSQL, and SQLite syntax.
pub fn tokenize(dialect: Dialect, sql: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let bytes = sql.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        let start = i;
        let b = bytes[i];

        if b.is_ascii_whitespace() {
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            tokens.push(Token {
                kind: TokenKind::Whitespace,
                text: sql[start..i].to_owned(),
                start,
                end: i,
            });
            continue;
        }

        // Line comment: `--` or MySQL `#`
        if (b == b'-' && i + 1 < bytes.len() && bytes[i + 1] == b'-')
            || (b == b'#' && matches!(dialect, Dialect::MySql | Dialect::MariaDb))
        {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            tokens.push(Token {
                kind: TokenKind::Comment,
                text: sql[start..i].to_owned(),
                start,
                end: i,
            });
            continue;
        }

        // Block comment: `/* ... */`
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            tokens.push(Token {
                kind: TokenKind::Comment,
                text: sql[start..i].to_owned(),
                start,
                end: i,
            });
            continue;
        }

        // PostgreSQL dollar-quoted string: `$tag$ ... $tag$`
        if b == b'$' && dialect == Dialect::Postgres {
            let mut j = i + 1;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'$' {
                let tag = &sql[i..=j];
                let mut k = j + 1;
                if let Some(pos) = sql[k..].find(tag) {
                    k += pos + tag.len();
                } else {
                    k = bytes.len();
                }
                i = k;
                tokens.push(Token {
                    kind: TokenKind::String,
                    text: sql[start..i].to_owned(),
                    start,
                    end: i,
                });
                continue;
            }
        }

        // Single-quoted string literal
        if b == b'\'' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' && matches!(dialect, Dialect::MySql | Dialect::MariaDb) {
                    i = (i + 2).min(bytes.len());
                } else if bytes[i] == b'\'' {
                    i += 1;
                    if i < bytes.len() && bytes[i] == b'\'' {
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            tokens.push(Token {
                kind: TokenKind::String,
                text: sql[start..i].to_owned(),
                start,
                end: i,
            });
            continue;
        }

        // Quoted identifier: `"..."` or `` `...` ``
        if b == b'"' || b == b'`' {
            let quote = b;
            i += 1;
            while i < bytes.len() {
                if bytes[i] == quote {
                    i += 1;
                    if i < bytes.len() && bytes[i] == quote {
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            tokens.push(Token {
                kind: TokenKind::QuotedIdent,
                text: sql[start..i].to_owned(),
                start,
                end: i,
            });
            continue;
        }

        if b == b';' {
            i += 1;
            tokens.push(Token {
                kind: TokenKind::Semicolon,
                text: ";".to_owned(),
                start,
                end: i,
            });
            continue;
        }

        if b.is_ascii_digit() {
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'.') {
                i += 1;
            }
            tokens.push(Token {
                kind: TokenKind::Number,
                text: sql[start..i].to_owned(),
                start,
                end: i,
            });
            continue;
        }

        if b.is_ascii_alphabetic() || b == b'_' {
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'$')
            {
                i += 1;
            }
            tokens.push(Token {
                kind: TokenKind::Word,
                text: sql[start..i].to_owned(),
                start,
                end: i,
            });
            continue;
        }

        // Advance one full UTF-8 char for any other symbol.
        let ch_len = sql[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        i += ch_len;
        tokens.push(Token {
            kind: TokenKind::Symbol,
            text: sql[start..i].to_owned(),
            start,
            end: i,
        });
    }

    tokens
}

/// Splits a SQL script into individual statements with original byte offsets.
pub fn split_statements(dialect: Dialect, sql: &str) -> Vec<SqlStatement> {
    let tokens = tokenize(dialect, sql);
    let mut out = Vec::new();
    let mut seg_start = 0usize;

    let push_segment = |out: &mut Vec<SqlStatement>, start: usize, end: usize| {
        let slice = &sql[start..end];
        let trimmed = slice.trim();
        if trimmed.is_empty() {
            return;
        }
        // Ignore segments that contain only comments/whitespace.
        let has_code = tokenize(dialect, trimmed)
            .iter()
            .any(|t| !matches!(t.kind, TokenKind::Whitespace | TokenKind::Comment));
        if !has_code {
            return;
        }
        let lead = slice.len() - slice.trim_start().len();
        let abs_start = start + lead;
        let abs_end = abs_start + trimmed.len();
        out.push(SqlStatement {
            text: trimmed.to_owned(),
            start: abs_start,
            end: abs_end,
        });
    };

    for tok in &tokens {
        if tok.kind == TokenKind::Semicolon {
            push_segment(&mut out, seg_start, tok.start);
            seg_start = tok.end;
        }
    }
    push_segment(&mut out, seg_start, sql.len());
    out
}

/// Returns the SQL statement surrounding `cursor_offset`, or the nearest preceding statement.
pub fn statement_at_offset(
    dialect: Dialect,
    sql: &str,
    cursor_offset: usize,
) -> Option<SqlStatement> {
    let stmts = split_statements(dialect, sql);
    if stmts.is_empty() {
        return None;
    }
    let clamped = cursor_offset.min(sql.len());
    if let Some(found) = stmts
        .iter()
        .find(|s| clamped >= s.start && clamped <= s.end + 1)
    {
        return Some(found.clone());
    }
    stmts
        .iter()
        .rev()
        .find(|s| s.start <= clamped)
        .or_else(|| stmts.first())
        .cloned()
}

const MAJOR_KEYWORDS: &[&str] = &[
    "SELECT",
    "FROM",
    "WHERE",
    "GROUP",
    "HAVING",
    "ORDER",
    "LIMIT",
    "OFFSET",
    "VALUES",
    "SET",
    "UNION",
    "EXCEPT",
    "INTERSECT",
    "RETURNING",
    "INNER",
    "LEFT",
    "RIGHT",
    "FULL",
    "CROSS",
    "JOIN",
];

const ALL_KEYWORDS: &[&str] = &[
    "SELECT", "DISTINCT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "IS", "NULL", "AS", "ON",
    "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "GROUP", "BY", "HAVING", "ORDER",
    "ASC", "DESC", "LIMIT", "OFFSET", "UNION", "ALL", "INSERT", "INTO", "VALUES", "UPDATE", "SET",
    "DELETE", "CREATE", "ALTER", "DROP", "TABLE", "VIEW", "INDEX", "TRIGGER", "DATABASE", "SCHEMA",
    "PRIMARY", "KEY", "FOREIGN", "REFERENCES", "UNIQUE", "CHECK", "DEFAULT", "CONSTRAINT", "IF",
    "EXISTS", "BEGIN", "COMMIT", "ROLLBACK", "TRANSACTION", "CASE", "WHEN", "THEN", "ELSE", "END",
    "LIKE", "ILIKE", "BETWEEN", "CAST", "RETURNING", "EXPLAIN", "ANALYZE", "COUNT", "SUM", "AVG",
    "MIN", "MAX", "COALESCE", "NOW", "CURRENT_TIMESTAMP",
];

/// Formats a SQL script with normalized keyword casing and clean clause line breaks.
pub fn format_sql(dialect: Dialect, sql: &str) -> String {
    let keyword_set: HashSet<&str> = ALL_KEYWORDS.iter().copied().collect();
    let major_set: HashSet<&str> = MAJOR_KEYWORDS.iter().copied().collect();

    let stmts = split_statements(dialect, sql);
    if stmts.is_empty() {
        return sql.trim().to_owned();
    }

    let formatted: Vec<String> = stmts
        .iter()
        .map(|stmt| {
            let tokens = tokenize(dialect, &stmt.text);
            let mut out = String::new();
            let mut paren_depth: usize = 0;
            let mut prev_word_upper = String::new();

            for tok in tokens {
                match tok.kind {
                    TokenKind::Whitespace => {
                        if !out.is_empty() && !out.ends_with([' ', '\n', '(']) {
                            out.push(' ');
                        }
                    }
                    TokenKind::Comment => {
                        if !out.is_empty() && !out.ends_with(['\n', ' ']) {
                            out.push(' ');
                        }
                        out.push_str(&tok.text);
                        if tok.text.starts_with("--") || tok.text.starts_with('#') {
                            out.push('\n');
                        }
                    }
                    TokenKind::Word => {
                        let upper = tok.text.to_ascii_uppercase();
                        let is_kw = keyword_set.contains(upper.as_str());
                        let is_clause = paren_depth == 0
                            && major_set.contains(upper.as_str())
                            && !(upper == "JOIN"
                                && matches!(
                                    prev_word_upper.as_str(),
                                    "INNER" | "LEFT" | "RIGHT" | "FULL" | "CROSS" | "OUTER"
                                ));

                        if is_clause && !out.is_empty() {
                            while out.ends_with(' ') {
                                out.pop();
                            }
                            if !out.ends_with('\n') {
                                out.push('\n');
                            }
                        } else if paren_depth == 0 && matches!(upper.as_str(), "AND" | "OR") {
                            while out.ends_with(' ') {
                                out.pop();
                            }
                            if !out.ends_with('\n') {
                                out.push('\n');
                            }
                            out.push_str("  ");
                        }

                        if is_kw {
                            out.push_str(&upper);
                        } else {
                            out.push_str(&tok.text);
                        }
                        prev_word_upper = upper;
                    }
                    TokenKind::Symbol => {
                        match tok.text.as_str() {
                            "(" => {
                                paren_depth += 1;
                                out.push('(');
                            }
                            ")" => {
                                paren_depth = paren_depth.saturating_sub(1);
                                while out.ends_with(' ') {
                                    out.pop();
                                }
                                out.push(')');
                            }
                            "," => {
                                while out.ends_with(' ') {
                                    out.pop();
                                }
                                out.push_str(", ");
                            }
                            "." => {
                                while out.ends_with(' ') {
                                    out.pop();
                                }
                                out.push('.');
                            }
                            other => {
                                out.push_str(other);
                            }
                        }
                        prev_word_upper.clear();
                    }
                    _ => {
                        out.push_str(&tok.text);
                        prev_word_upper.clear();
                    }
                }
            }
            out.trim().to_owned()
        })
        .collect();

    formatted.join(";\n\n") + ";"
}

/// Catalog metadata supplied to the context-aware SQL completion engine.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionCatalog {
    /// Table/view name -> list of column names.
    pub tables: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CompletionKind {
    Table,
    Column,
    Keyword,
    Function,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionItem {
    pub label: String,
    pub insert_text: String,
    pub kind: CompletionKind,
    pub detail: Option<String>,
}

/// Produces context-aware SQL completions (tables, alias-scoped columns, keywords).
pub fn complete_sql(
    dialect: Dialect,
    sql: &str,
    cursor_offset: usize,
    catalog: &CompletionCatalog,
) -> Vec<CompletionItem> {
    let clamped = cursor_offset.min(sql.len());
    let before = &sql[..clamped];

    // Extract current word prefix and optional qualifier (`alias.col`).
    let mut word_start = clamped;
    while word_start > 0 {
        let ch = before.as_bytes()[word_start - 1];
        if ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'$' {
            word_start -= 1;
        } else {
            break;
        }
    }
    let prefix = before[word_start..clamped].to_ascii_lowercase();

    let qualifier = if word_start >= 2 && before.as_bytes()[word_start - 1] == b'.' {
        let mut q_start = word_start - 1;
        while q_start > 0 {
            let ch = before.as_bytes()[q_start - 1];
            if ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'$' {
                q_start -= 1;
            } else {
                break;
            }
        }
        let q = &before[q_start..word_start - 1];
        if q.is_empty() { None } else { Some(q.to_owned()) }
    } else {
        None
    };

    // Parse table references and aliases inside the active statement.
    let active_stmt = statement_at_offset(dialect, sql, clamped)
        .map(|s| s.text)
        .unwrap_or_else(|| sql.to_owned());
    let aliases = extract_table_aliases(dialect, &active_stmt, catalog);

    let mut items = Vec::new();
    let mut seen = HashSet::new();

    // 1. Qualified completion (`alias.` or `table.`)
    if let Some(qual) = qualifier {
        let target_table = aliases
            .get(&qual.to_ascii_lowercase())
            .cloned()
            .or_else(|| {
                catalog
                    .tables
                    .keys()
                    .find(|t| t.eq_ignore_ascii_case(&qual))
                    .cloned()
            });
        if let Some(tbl) = target_table {
            if let Some(cols) = catalog.tables.get(&tbl) {
                for col in cols {
                    if col.to_ascii_lowercase().starts_with(&prefix) {
                        items.push(CompletionItem {
                            label: col.clone(),
                            insert_text: col.clone(),
                            kind: CompletionKind::Column,
                            detail: Some(tbl.clone()),
                        });
                    }
                }
            }
        }
        return items;
    }

    // Determine the last significant keyword before the cursor.
    let prev_kw = tokenize(dialect, &before[..word_start])
        .into_iter()
        .rev()
        .find(|t| t.kind == TokenKind::Word)
        .map(|t| t.text.to_ascii_uppercase())
        .unwrap_or_default();

    let expect_table = matches!(
        prev_kw.as_str(),
        "FROM" | "JOIN" | "INTO" | "UPDATE" | "TABLE" | "TRUNCATE" | "DESC" | "DESCRIBE"
    );

    // 2. Suggest tables first after FROM/JOIN/UPDATE/INTO.
    if expect_table {
        for tbl in catalog.tables.keys() {
            if tbl.to_ascii_lowercase().contains(&prefix) && seen.insert(format!("t:{tbl}")) {
                items.push(CompletionItem {
                    label: tbl.clone(),
                    insert_text: tbl.clone(),
                    kind: CompletionKind::Table,
                    detail: Some("table".to_owned()),
                });
            }
        }
    }

    // 3. Suggest columns from referenced tables in the current statement.
    let referenced_tables: HashSet<String> = aliases.values().cloned().collect();
    for tbl in &referenced_tables {
        if let Some(cols) = catalog.tables.get(tbl) {
            for col in cols {
                if col.to_ascii_lowercase().contains(&prefix)
                    && seen.insert(format!("c:{tbl}.{col}"))
                {
                    items.push(CompletionItem {
                        label: col.clone(),
                        insert_text: col.clone(),
                        kind: CompletionKind::Column,
                        detail: Some(tbl.clone()),
                    });
                }
            }
        }
    }

    // 4. Suggest remaining tables.
    if !expect_table {
        for tbl in catalog.tables.keys() {
            if tbl.to_ascii_lowercase().contains(&prefix) && seen.insert(format!("t:{tbl}")) {
                items.push(CompletionItem {
                    label: tbl.clone(),
                    insert_text: tbl.clone(),
                    kind: CompletionKind::Table,
                    detail: Some("table".to_owned()),
                });
            }
        }
    }

    // 5. Suggest SQL keywords & functions matching prefix.
    for kw in ALL_KEYWORDS {
        if kw.to_ascii_lowercase().starts_with(&prefix) && seen.insert(format!("k:{kw}")) {
            let is_fn = matches!(
                *kw,
                "COUNT" | "SUM" | "AVG" | "MIN" | "MAX" | "COALESCE" | "NOW" | "CAST"
            );
            items.push(CompletionItem {
                label: (*kw).to_owned(),
                insert_text: if is_fn {
                    format!("{kw}()")
                } else {
                    (*kw).to_owned()
                },
                kind: if is_fn {
                    CompletionKind::Function
                } else {
                    CompletionKind::Keyword
                },
                detail: None,
            });
        }
    }

    items.truncate(40);
    items
}

fn extract_table_aliases(
    dialect: Dialect,
    sql: &str,
    catalog: &CompletionCatalog,
) -> BTreeMap<String, String> {
    let tokens: Vec<Token> = tokenize(dialect, sql)
        .into_iter()
        .filter(|t| !matches!(t.kind, TokenKind::Whitespace | TokenKind::Comment))
        .collect();
    let keyword_set: HashSet<&str> = ALL_KEYWORDS.iter().copied().collect();
    let mut aliases = BTreeMap::new();

    let mut i = 0;
    while i < tokens.len() {
        if tokens[i].kind == TokenKind::Word {
            let kw = tokens[i].text.to_ascii_uppercase();
            if matches!(kw.as_str(), "FROM" | "JOIN" | "UPDATE" | "INTO") && i + 1 < tokens.len() {
                let mut idx = i + 1;
                let mut raw_table = strip_ident_quotes(&tokens[idx].text);
                // Handle schema.table
                if idx + 2 < tokens.len() && tokens[idx + 1].text == "." {
                    raw_table = strip_ident_quotes(&tokens[idx + 2].text);
                    idx += 2;
                }
                let matched_table = catalog
                    .tables
                    .keys()
                    .find(|t| t.eq_ignore_ascii_case(&raw_table))
                    .cloned()
                    .unwrap_or_else(|| raw_table.clone());
                aliases.insert(matched_table.to_ascii_lowercase(), matched_table.clone());

                // Optional `AS alias` or bare `alias`
                if idx + 1 < tokens.len() && tokens[idx + 1].kind == TokenKind::Word {
                    let next_upper = tokens[idx + 1].text.to_ascii_uppercase();
                    if next_upper == "AS" && idx + 2 < tokens.len() {
                        let alias = strip_ident_quotes(&tokens[idx + 2].text);
                        aliases.insert(alias.to_ascii_lowercase(), matched_table);
                    } else if !keyword_set.contains(next_upper.as_str()) {
                        let alias = strip_ident_quotes(&tokens[idx + 1].text);
                        aliases.insert(alias.to_ascii_lowercase(), matched_table);
                    }
                }
            }
        }
        i += 1;
    }

    aliases
}

fn strip_ident_quotes(s: &str) -> String {
    s.trim_matches(|c| c == '"' || c == '`').to_owned()
}

/// Extracts `(schema, table)` when a SQL statement is a single-table editable `SELECT`.
/// Returns `None` for JOINs, aggregates (`GROUP BY`/`HAVING`), `DISTINCT`, set ops, or subqueries.
pub fn editable_source_table(dialect: Dialect, sql: &str) -> Option<(Option<String>, String)> {
    let raw = tokenize(dialect, sql);
    let tokens: Vec<&Token> = raw
        .iter()
        .filter(|t| !matches!(t.kind, TokenKind::Whitespace | TokenKind::Comment))
        .collect();
    if tokens.is_empty() {
        return None;
    }

    let is_word = |t: &Token, kw: &str| t.kind == TokenKind::Word && t.text.eq_ignore_ascii_case(kw);
    let unquote_ident = |t: &Token| -> Option<String> {
        match t.kind {
            TokenKind::Word => Some(t.text.clone()),
            TokenKind::QuotedIdent => {
                let s = t.text.as_str();
                if s.len() >= 2 {
                    Some(s[1..s.len() - 1].replace("\"\"", "\"").replace("``", "`"))
                } else {
                    None
                }
            }
            _ => None,
        }
    };

    if !is_word(tokens[0], "SELECT") {
        return None;
    }
    if tokens.get(1).is_some_and(|t| is_word(t, "DISTINCT")) {
        return None;
    }

    // Scan top-level (paren depth == 0) tokens to locate FROM and reject non-editable constructs.
    let mut depth = 0i32;
    let mut from_idx: Option<usize> = None;
    for (idx, tok) in tokens.iter().enumerate() {
        if tok.kind == TokenKind::Symbol {
            if tok.text == "(" {
                depth += 1;
                continue;
            } else if tok.text == ")" {
                depth -= 1;
                continue;
            }
        }
        if depth != 0 {
            continue;
        }
        if tok.kind == TokenKind::Word {
            let up = tok.text.to_ascii_uppercase();
            if matches!(
                up.as_str(),
                "JOIN" | "UNION" | "INTERSECT" | "EXCEPT" | "GROUP" | "HAVING"
            ) {
                return None;
            }
            if up == "FROM" && from_idx.is_none() {
                from_idx = Some(idx);
            }
        }
    }

    let mut idx = from_idx? + 1;
    let first = unquote_ident(tokens.get(idx)?)?;
    idx += 1;

    // Optional `schema.table` qualification
    let (schema, table) = if tokens.get(idx).is_some_and(|t| t.kind == TokenKind::Symbol && t.text == ".") {
        idx += 1;
        let second = unquote_ident(tokens.get(idx)?)?;
        idx += 1;
        (Some(first), second)
    } else {
        (None, first)
    };

    // Reject comma-separated multi-table FROM (`FROM a, b` or `FROM a AS x, b`)
    while let Some(tok) = tokens.get(idx) {
        if tok.kind == TokenKind::Semicolon {
            break;
        }
        if tok.kind == TokenKind::Symbol && tok.text == "," {
            return None;
        }
        if tok.kind == TokenKind::Word {
            let up = tok.text.to_ascii_uppercase();
            if matches!(
                up.as_str(),
                "WHERE" | "ORDER" | "LIMIT" | "OFFSET" | "FETCH" | "FOR" | "WINDOW"
            ) {
                break;
            }
        }
        idx += 1;
    }

    Some((schema, table))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_single_table_editable_select() {
        assert_eq!(
            editable_source_table(Dialect::Postgres, "SELECT * FROM \"public\".\"users\" WHERE id > 1"),
            Some((Some("public".into()), "users".into()))
        );
        assert_eq!(
            editable_source_table(Dialect::MySql, "SELECT id, name FROM `orders` o ORDER BY id DESC LIMIT 50;"),
            Some((None, "orders".into()))
        );
        assert_eq!(
            editable_source_table(Dialect::Postgres, "SELECT DISTINCT name FROM users"),
            None
        );
        assert_eq!(
            editable_source_table(Dialect::Postgres, "SELECT * FROM users u JOIN orders o ON o.user_id = u.id"),
            None
        );
        assert_eq!(
            editable_source_table(Dialect::Postgres, "SELECT * FROM users, orders"),
            None
        );
        assert_eq!(
            editable_source_table(Dialect::Sqlite, "SELECT role, COUNT(*) FROM users GROUP BY role"),
            None
        );
    }

    #[test]
    fn splits_and_locates_statement_at_cursor() {
        let sql = "SELECT 1; SELECT 'a;b' FROM users; DELETE FROM logs;";
        let stmts = split_statements(Dialect::Postgres, sql);
        assert_eq!(stmts.len(), 3);
        let mid = statement_at_offset(Dialect::Postgres, sql, 16).unwrap();
        assert_eq!(mid.text, "SELECT 'a;b' FROM users");
    }

    #[test]
    fn formats_select_with_clean_clauses() {
        let formatted = format_sql(
            Dialect::MySql,
            "select u.id, u.name from users u inner join orders o on o.user_id = u.id where u.active = 1 and o.total > 50 order by u.id desc limit 20",
        );
        assert!(formatted.contains("SELECT u.id, u.name\nFROM users u\nINNER JOIN orders o"));
        assert!(formatted.contains("\nWHERE u.active = 1\n  AND o.total > 50"));
        assert!(formatted.ends_with(';'));
    }

    #[test]
    fn completes_alias_qualified_columns_and_tables() {
        let mut catalog = CompletionCatalog::default();
        catalog.tables.insert(
            "users".into(),
            vec!["id".into(), "email".into(), "created_at".into()],
        );
        catalog.tables.insert(
            "orders".into(),
            vec!["id".into(), "user_id".into(), "amount".into()],
        );

        let sql = "SELECT u.em FROM users u JOIN orders o ON o.user_id = u.id";
        let cursor = "SELECT u.em".len();
        let items = complete_sql(Dialect::Postgres, sql, cursor, &catalog);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].label, "email");
        assert_eq!(items[0].kind, CompletionKind::Column);

        let from_sql = "SELECT * FROM us";
        let from_items = complete_sql(Dialect::Postgres, from_sql, from_sql.len(), &catalog);
        assert!(from_items.iter().any(|i| i.label == "users" && i.kind == CompletionKind::Table));
    }
}
