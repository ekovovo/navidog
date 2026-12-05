//! UI-free core domain models, JSON persistence, URI parser, OS credential storage,
//! and SQL execution history / snippet storage for Navidog.

pub mod config;
pub mod credentials;
pub mod history;
pub mod uri;

pub use config::{
    ConfigStore, ConnectionConfig, ConnectionGroup, Dialect, SshAuthMethod, SshConfig, SslConfig,
    SslMode,
};
pub use credentials::{CredentialKind, CredentialStore, FileFallbackCredentials, KeyringStore};
pub use history::{SqlHistoryEntry, SqlSnippet};
pub use uri::parse_connection_uri;
