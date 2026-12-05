use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::config::Dialect;

/// One executed SQL statement recorded in the local history log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlHistoryEntry {
    pub id: String,
    pub connection_id: String,
    pub connection_name: String,
    pub database: Option<String>,
    pub dialect: Dialect,
    pub sql: String,
    pub executed_at: DateTime<Utc>,
    pub elapsed_ms: u64,
    pub rows_affected: Option<u64>,
    pub error: Option<String>,
}

impl SqlHistoryEntry {
    pub fn success(
        connection_id: impl Into<String>,
        connection_name: impl Into<String>,
        database: Option<String>,
        dialect: Dialect,
        sql: impl Into<String>,
        elapsed_ms: u64,
        rows_affected: Option<u64>,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            connection_id: connection_id.into(),
            connection_name: connection_name.into(),
            database,
            dialect,
            sql: sql.into(),
            executed_at: Utc::now(),
            elapsed_ms,
            rows_affected,
            error: None,
        }
    }

    pub fn failure(
        connection_id: impl Into<String>,
        connection_name: impl Into<String>,
        database: Option<String>,
        dialect: Dialect,
        sql: impl Into<String>,
        elapsed_ms: u64,
        error: impl Into<String>,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            connection_id: connection_id.into(),
            connection_name: connection_name.into(),
            database,
            dialect,
            sql: sql.into(),
            executed_at: Utc::now(),
            elapsed_ms,
            rows_affected: None,
            error: Some(error.into()),
        }
    }
}

/// Reusable SQL snippet stored locally by the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlSnippet {
    pub id: String,
    pub title: String,
    pub dialect: Option<Dialect>,
    pub tags: Vec<String>,
    pub body: String,
}

impl SqlSnippet {
    pub fn new(title: impl Into<String>, body: impl Into<String>, dialect: Option<Dialect>) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            title: title.into(),
            dialect,
            tags: Vec::new(),
            body: body.into(),
        }
    }
}
