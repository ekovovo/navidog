//! UI-free core domain models, JSON persistence, URI parser, single-key encrypted secret vault,
//! and SQL execution history / snippet storage for Navidog.

pub mod config;
pub mod credentials;
pub mod crypto;
pub mod history;
pub mod queries;
pub mod uri;

pub use config::{
    ConfigStore, ConnectionConfig, ConnectionGroup, Dialect, SshAuthMethod, SshConfig, SslConfig,
    SslMode,
};
pub use credentials::{CredentialKind, CredentialStore, KeyringStore, SecretVault, VaultStatus};
pub use crypto::{CryptoError, CryptoMode, Key, Secret};
pub use history::{SqlHistoryEntry, SqlSnippet};
pub use queries::{QueryStore, SavedQueryFile};
pub use uri::parse_connection_uri;
