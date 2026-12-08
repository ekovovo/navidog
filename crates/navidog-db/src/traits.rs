use anyhow::Result;
use async_trait::async_trait;
use navidog_core::ConnectionConfig;

use crate::types::{
    DatabaseInfo, MaintenanceAction, MaintenanceOutput, ObjectKind, ObjectSummary, PageResult,
    QueryExecution, QueryResultSet, RowChange, SchemaInfo, TableMetadata, TableReadRequest,
};

/// Ephemeral secrets resolved from OS keyring or interactive password prompt.
#[derive(Debug, Clone, Default)]
pub struct ConnectSecrets {
    pub db_password: Option<String>,
    pub ssh_secret: Option<String>,
}

/// Active connection session to a database engine.
#[async_trait]
pub trait Session: Send + Sync {
    async fn ping(&self) -> Result<u64>;
    async fn server_version(&self) -> Result<String>;
    async fn list_databases(&self) -> Result<Vec<DatabaseInfo>>;
    async fn list_schemas(&self, database: Option<&str>) -> Result<Vec<SchemaInfo>>;
    async fn list_objects(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
    ) -> Result<Vec<ObjectSummary>>;
    async fn describe_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<TableMetadata>;
    async fn object_ddl(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<String>;
    async fn read_page(&self, req: &TableReadRequest) -> Result<PageResult>;
    /// Reads a page reusing pre-fetched table metadata when available to skip redundant catalog queries.
    async fn read_page_with_meta(
        &self,
        req: &TableReadRequest,
        _cached_meta: Option<&TableMetadata>,
    ) -> Result<PageResult> {
        self.read_page(req).await
    }
    async fn apply_changes(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        changes: &[RowChange],
    ) -> Result<Vec<String>>;
    async fn execute_sql(
        &self,
        database: Option<&str>,
        sql: &str,
    ) -> Result<QueryExecution>;
    async fn explain_sql(
        &self,
        database: Option<&str>,
        sql: &str,
    ) -> Result<QueryResultSet>;
    async fn begin_tx(&self) -> Result<()>;
    async fn commit_tx(&self) -> Result<()>;
    async fn rollback_tx(&self) -> Result<()>;
    async fn maintain_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
        action: MaintenanceAction,
    ) -> Result<MaintenanceOutput>;
    async fn create_database(
        &self,
        name: &str,
        charset: Option<&str>,
        collation: Option<&str>,
    ) -> Result<()>;
    async fn create_schema(&self, database: Option<&str>, name: &str, owner: Option<&str>)
        -> Result<()>;
    async fn drop_object(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        name: &str,
    ) -> Result<()>;
    async fn rename_object(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        kind: ObjectKind,
        old_name: &str,
        new_name: &str,
    ) -> Result<()>;
    async fn duplicate_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        source: &str,
        target: &str,
        with_data: bool,
    ) -> Result<()>;
    async fn truncate_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()>;
    async fn empty_table(
        &self,
        database: Option<&str>,
        schema: Option<&str>,
        table: &str,
    ) -> Result<()>;
}

/// Factory opening sessions for a specific dialect.
#[async_trait]
pub trait Driver: Send + Sync {
    async fn connect(
        &self,
        config: &ConnectionConfig,
        secrets: &ConnectSecrets,
    ) -> Result<Box<dyn Session>>;
}
