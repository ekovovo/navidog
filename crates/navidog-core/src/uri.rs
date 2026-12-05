use anyhow::{Context, Result, bail};
use url::Url;

use crate::config::{ConnectionConfig, Dialect, SslMode};

/// Result of parsing a standard database connection URI (`mysql://`, `postgres://`, `sqlite://`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedUri {
    pub config: ConnectionConfig,
    pub password: Option<String>,
}

/// Parses a database URI into a [`ConnectionConfig`] plus its extracted password (kept separate
/// from persisted config JSON).
pub fn parse_connection_uri(raw: &str) -> Result<ParsedUri> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("connection URI is empty");
    }

    let url = Url::parse(trimmed).with_context(|| format!("invalid connection URI: {trimmed}"))?;
    let dialect = match url.scheme().to_ascii_lowercase().as_str() {
        "mysql" => Dialect::MySql,
        "mariadb" => Dialect::MariaDb,
        "postgres" | "postgresql" => Dialect::Postgres,
        "sqlite" | "sqlite3" | "file" => Dialect::Sqlite,
        other => bail!("unsupported URI scheme: {other}"),
    };

    if dialect == Dialect::Sqlite {
        let mut path = url.path().to_owned();
        if let Some(host) = url.host_str()
            && !host.is_empty()
            && host != "localhost"
        {
            path = format!("{host}{path}");
        }
        if path.is_empty() {
            bail!("sqlite URI must contain a file path");
        }
        let name = std::path::Path::new(&path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("SQLite")
            .to_owned();
        let mut config = ConnectionConfig::new(name, Dialect::Sqlite);
        config.sqlite_path = Some(path);
        return Ok(ParsedUri {
            config,
            password: None,
        });
    }

    let host = url.host_str().unwrap_or("127.0.0.1").to_owned();
    let port = url.port().unwrap_or_else(|| dialect.default_port());
    let username = percent_decode(url.username());
    let password = url.password().map(percent_decode);
    let database = url
        .path()
        .trim_start_matches('/')
        .split('/')
        .next()
        .filter(|s| !s.is_empty())
        .map(percent_decode);

    let label = match &database {
        Some(db) => format!("{host}/{db}"),
        None => host.clone(),
    };

    let mut config = ConnectionConfig::new(label, dialect);
    config.host = host;
    config.port = port;
    if !username.is_empty() {
        config.username = username;
    }
    config.database = database;

    for (k, v) in url.query_pairs() {
        match k.to_ascii_lowercase().as_str() {
            "sslmode" | "ssl-mode" => {
                let mode = match v.to_ascii_lowercase().as_str() {
                    "disable" => SslMode::Disable,
                    "prefer" => SslMode::Prefer,
                    "require" => SslMode::Require,
                    "verify-ca" => SslMode::VerifyCa,
                    "verify-full" | "verify_identity" => SslMode::VerifyFull,
                    _ => SslMode::Prefer,
                };
                config.ssl.enabled = mode != SslMode::Disable;
                config.ssl.mode = mode;
            }
            "charset" => config.charset = Some(v.into_owned()),
            _ => {
                config.extra_params.insert(k.into_owned(), v.into_owned());
            }
        }
    }

    Ok(ParsedUri { config, password })
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3])
                && let Ok(val) = u8::from_str_radix(hex_str, 16)
            {
                out.push(val);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_postgres_and_mysql_and_sqlite_uris() {
        let pg = parse_connection_uri(
            "postgres://alice:p%40ss@db.internal:5433/prod?sslmode=verify-full",
        )
        .unwrap();
        assert_eq!(pg.config.dialect, Dialect::Postgres);
        assert_eq!(pg.config.host, "db.internal");
        assert_eq!(pg.config.port, 5433);
        assert_eq!(pg.config.username, "alice");
        assert_eq!(pg.password.as_deref(), Some("p@ss"));
        assert_eq!(pg.config.database.as_deref(), Some("prod"));
        assert!(pg.config.ssl.enabled);
        assert_eq!(pg.config.ssl.mode, SslMode::VerifyFull);

        let my = parse_connection_uri("mysql://root@127.0.0.1/shop").unwrap();
        assert_eq!(my.config.dialect, Dialect::MySql);
        assert_eq!(my.config.port, 3306);
        assert_eq!(my.config.database.as_deref(), Some("shop"));

        let lite = parse_connection_uri("sqlite:///tmp/demo.db").unwrap();
        assert_eq!(lite.config.dialect, Dialect::Sqlite);
        assert_eq!(lite.config.sqlite_path.as_deref(), Some("/tmp/demo.db"));
    }
}
