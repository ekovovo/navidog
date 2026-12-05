//! Saved SQL queries stored as local `.sql` files under the connection's profile folder:
//! `<root>/profiles/<connection>/<database>[/<schema>]/<name>.sql`
//!
//! Layout and segment encoding mirror the GPUI Navidog implementation so saved queries stay
//! portable, human-readable, and safe from path traversal.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Percent-encodes filesystem-unsafe characters (`/`, `\`, `:`, `%`, `*`, `?`, `"`, `<`, `>`, `|`),
/// control characters, and a leading `.` so segments always stay inside their directory.
pub fn encode_segment(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for (i, ch) in name.chars().enumerate() {
        match ch {
            '/' | '\\' | ':' | '%' | '*' | '?' | '"' | '<' | '>' | '|' => {
                out.push_str(&format!("%{:02X}", ch as u32));
            }
            '.' if i == 0 => out.push_str("%2E"),
            c if c.is_control() => out.push_str(&format!("%{:02X}", c as u32)),
            _ => out.push(ch),
        }
    }
    out
}

/// Decodes a segment previously produced by [`encode_segment`].
pub fn decode_segment(name: &str) -> String {
    let bytes = name.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(v) = name
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Metadata for a saved `.sql` query file on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedQueryFile {
    pub name: String,
    pub size: u64,
    pub modified_at_ms: Option<u64>,
    pub path: String,
}

/// Local filesystem store for saved `.sql` queries organized by connection / database / schema.
#[derive(Debug, Clone)]
pub struct QueryStore {
    root: PathBuf,
}

impl QueryStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Directory holding saved `.sql` queries for a given `(connection_id, database, schema)`.
    pub fn scope_dir(&self, connection_id: &str, database: &str, schema: Option<&str>) -> PathBuf {
        let conn = if connection_id.trim().is_empty() {
            "_local"
        } else {
            connection_id
        };
        let db = if database.trim().is_empty() {
            "default"
        } else {
            database
        };
        let mut dir = self
            .root
            .join("profiles")
            .join(encode_segment(conn))
            .join(encode_segment(db));
        if let Some(sc) = schema.filter(|s| !s.trim().is_empty() && *s != db) {
            dir = dir.join(encode_segment(sc));
        }
        dir
    }

    pub fn query_path(
        &self,
        connection_id: &str,
        database: &str,
        schema: Option<&str>,
        name: &str,
    ) -> PathBuf {
        self.scope_dir(connection_id, database, schema)
            .join(format!("{}.sql", encode_segment(name.trim())))
    }

    /// Lists saved `.sql` files in the scope, sorted case-insensitively by name.
    pub fn list(
        &self,
        connection_id: &str,
        database: &str,
        schema: Option<&str>,
    ) -> Vec<SavedQueryFile> {
        let dir = self.scope_dir(connection_id, database, schema);
        let Ok(entries) = fs::read_dir(&dir) else {
            return Vec::new();
        };
        let mut out: Vec<SavedQueryFile> = entries
            .flatten()
            .filter_map(|e| {
                let file_name = e.file_name().to_string_lossy().into_owned();
                let stem = file_name.strip_suffix(".sql")?;
                let meta = e.metadata().ok().filter(|m| m.is_file())?;
                Some(SavedQueryFile {
                    name: decode_segment(stem),
                    size: meta.len(),
                    modified_at_ms: system_time_ms(meta.modified().ok()),
                    path: e.path().to_string_lossy().into_owned(),
                })
            })
            .collect();
        out.sort_by_key(|q| q.name.to_lowercase());
        out
    }

    pub fn read(
        &self,
        connection_id: &str,
        database: &str,
        schema: Option<&str>,
        name: &str,
    ) -> io::Result<String> {
        fs::read_to_string(self.query_path(connection_id, database, schema, name))
    }

    /// Atomically writes `sql` to `<name>.sql`, creating parent directories as needed.
    pub fn write(
        &self,
        connection_id: &str,
        database: &str,
        schema: Option<&str>,
        name: &str,
        sql: &str,
    ) -> io::Result<SavedQueryFile> {
        let trimmed = name.trim();
        validate_query_name(trimmed)?;
        let path = self.query_path(connection_id, database, schema, trimmed);
        write_atomic(&path, sql.as_bytes())?;
        let meta = fs::metadata(&path)?;
        Ok(SavedQueryFile {
            name: trimmed.to_string(),
            size: meta.len(),
            modified_at_ms: system_time_ms(meta.modified().ok()),
            path: path.to_string_lossy().into_owned(),
        })
    }

    pub fn delete(
        &self,
        connection_id: &str,
        database: &str,
        schema: Option<&str>,
        name: &str,
    ) -> io::Result<()> {
        fs::remove_file(self.query_path(connection_id, database, schema, name))
    }

    pub fn rename(
        &self,
        connection_id: &str,
        database: &str,
        schema: Option<&str>,
        old_name: &str,
        new_name: &str,
    ) -> io::Result<SavedQueryFile> {
        let trimmed = new_name.trim();
        if !self.name_ok(connection_id, database, schema, trimmed, Some(old_name)) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid or duplicate query name",
            ));
        }
        let from = self.query_path(connection_id, database, schema, old_name);
        let to = self.query_path(connection_id, database, schema, trimmed);
        fs::rename(&from, &to)?;
        let meta = fs::metadata(&to)?;
        Ok(SavedQueryFile {
            name: trimmed.to_string(),
            size: meta.len(),
            modified_at_ms: system_time_ms(meta.modified().ok()),
            path: to.to_string_lossy().into_owned(),
        })
    }

    /// Duplicates a saved query to the first available `<name>_copyN` and returns the new file.
    pub fn duplicate(
        &self,
        connection_id: &str,
        database: &str,
        schema: Option<&str>,
        name: &str,
    ) -> io::Result<SavedQueryFile> {
        let sql = self.read(connection_id, database, schema, name)?;
        let existing: Vec<String> = self
            .list(connection_id, database, schema)
            .into_iter()
            .map(|q| q.name)
            .collect();
        let copy_name = (1..)
            .map(|n| format!("{name}_copy{n}"))
            .find(|cand| !existing.iter().any(|e| e.eq_ignore_ascii_case(cand)))
            .expect("an unused copy name");
        self.write(connection_id, database, schema, &copy_name, &sql)
    }

    /// Checks whether `name` is valid and unused in `scope` (ignoring case).
    pub fn name_ok(
        &self,
        connection_id: &str,
        database: &str,
        schema: Option<&str>,
        name: &str,
        current: Option<&str>,
    ) -> bool {
        let trimmed = name.trim();
        if validate_query_name(trimmed).is_err() {
            return false;
        }
        if current.is_some_and(|c| c.eq_ignore_ascii_case(trimmed)) {
            return true;
        }
        !self
            .list(connection_id, database, schema)
            .iter()
            .any(|q| q.name.eq_ignore_ascii_case(trimmed))
    }
}

fn validate_query_name(name: &str) -> io::Result<()> {
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "query name cannot be empty, start with '.', or contain '/', '\\', or ':'",
        ));
    }
    Ok(())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("query.sql");
    let tmp = path.with_file_name(format!(".{file_name}.{}.tmp", std::process::id()));
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn system_time_ms(t: Option<SystemTime>) -> Option<u64> {
    t?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segments_round_trip_and_prevent_traversal() {
        for name in [
            "a/b",
            "..",
            ".hidden",
            "50%:off",
            "常用查询",
            "a*b?c\"d<e>f|g",
            "tab\tname",
        ] {
            let enc = encode_segment(name);
            assert!(!enc.contains(['/', '\\', ':']) && !enc.starts_with('.'), "{enc}");
            assert_eq!(decode_segment(&enc), name);
        }
        assert_eq!(encode_segment("a.b"), "a.b");
    }

    #[test]
    fn saves_lists_renames_duplicates_and_deletes_sql_files() {
        let dir = std::env::temp_dir().join(format!(
            "navidog-core-queries-test-{}",
            uuid::Uuid::new_v4()
        ));
        let store = QueryStore::new(&dir);

        let a = store
            .write("conn-1", "db/1", Some("public"), "Active Users", "SELECT * FROM users;")
            .unwrap();
        assert!(Path::new(&a.path).starts_with(dir.join("profiles/conn-1/db%2F1/public")));
        store
            .write("conn-1", "db/1", Some("public"), "billing", "SELECT 2;")
            .unwrap();

        let names: Vec<_> = store
            .list("conn-1", "db/1", Some("public"))
            .into_iter()
            .map(|q| q.name)
            .collect();
        assert_eq!(names, ["Active Users", "billing"]);
        assert!(!store.name_ok("conn-1", "db/1", Some("public"), "active users", None));
        assert!(store.name_ok("conn-1", "db/1", Some("public"), "active users", Some("Active Users")));
        assert!(!store.name_ok("conn-1", "db/1", Some("public"), ".bad", None));

        store
            .rename("conn-1", "db/1", Some("public"), "billing", "revenue")
            .unwrap();
        let copy1 = store
            .duplicate("conn-1", "db/1", Some("public"), "revenue")
            .unwrap();
        let copy2 = store
            .duplicate("conn-1", "db/1", Some("public"), "revenue")
            .unwrap();
        assert_eq!(copy1.name, "revenue_copy1");
        assert_eq!(copy2.name, "revenue_copy2");
        assert_eq!(
            store.read("conn-1", "db/1", Some("public"), "revenue_copy2").unwrap(),
            "SELECT 2;"
        );

        store.delete("conn-1", "db/1", Some("public"), "revenue").unwrap();
        let names_after: Vec<_> = store
            .list("conn-1", "db/1", Some("public"))
            .into_iter()
            .map(|q| q.name)
            .collect();
        assert_eq!(names_after, ["Active Users", "revenue_copy1", "revenue_copy2"]);

        let _ = fs::remove_dir_all(&dir);
    }
}
