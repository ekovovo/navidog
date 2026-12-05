use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

const SERVICE_NAME: &str = "ci.nn.navidog";

/// Secret slot associated with a saved connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CredentialKind {
    DbPassword,
    SshPassword,
    SshPassphrase,
}

impl CredentialKind {
    fn account_key(self, connection_id: &str) -> String {
        let suffix = match self {
            CredentialKind::DbPassword => "db_password",
            CredentialKind::SshPassword => "ssh_password",
            CredentialKind::SshPassphrase => "ssh_passphrase",
        };
        format!("{connection_id}:{suffix}")
    }
}

/// Abstraction over OS credential managers and restricted local fallback storage.
pub trait CredentialStore: Send + Sync {
    fn get_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<Option<String>>;
    fn set_secret(&self, connection_id: &str, kind: CredentialKind, secret: &str) -> Result<()>;
    fn delete_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<()>;

    fn delete_all_for_connection(&self, connection_id: &str) -> Result<()> {
        for kind in [
            CredentialKind::DbPassword,
            CredentialKind::SshPassword,
            CredentialKind::SshPassphrase,
        ] {
            let _ = self.delete_secret(connection_id, kind);
        }
        Ok(())
    }
}

/// Primary credential store using OS native keychain with an automatic 0600 file fallback
/// on Linux environments without an active D-Bus Secret Service daemon.
#[derive(Debug, Clone)]
pub struct KeyringStore {
    fallback: FileFallbackCredentials,
}

impl KeyringStore {
    pub fn new(fallback_dir: impl Into<PathBuf>) -> Self {
        Self {
            fallback: FileFallbackCredentials::new(fallback_dir.into().join("secrets.json")),
        }
    }
}

impl CredentialStore for KeyringStore {
    fn get_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<Option<String>> {
        let key = kind.account_key(connection_id);
        match keyring::Entry::new(SERVICE_NAME, &key) {
            Ok(entry) => match entry.get_password() {
                Ok(secret) => Ok(Some(secret)),
                Err(keyring::Error::NoEntry) => self.fallback.get_secret(connection_id, kind),
                Err(_) => self.fallback.get_secret(connection_id, kind),
            },
            Err(_) => self.fallback.get_secret(connection_id, kind),
        }
    }

    fn set_secret(&self, connection_id: &str, kind: CredentialKind, secret: &str) -> Result<()> {
        let key = kind.account_key(connection_id);
        match keyring::Entry::new(SERVICE_NAME, &key) {
            Ok(entry) if entry.set_password(secret).is_ok() => Ok(()),
            _ => self.fallback.set_secret(connection_id, kind, secret),
        }
    }

    fn delete_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<()> {
        let key = kind.account_key(connection_id);
        if let Ok(entry) = keyring::Entry::new(SERVICE_NAME, &key) {
            let _ = entry.delete_credential();
        }
        self.fallback.delete_secret(connection_id, kind)
    }
}

/// Mode-0600 local JSON file fallback used when OS keyring is unavailable (e.g. headless Linux / CI).
#[derive(Debug, Clone)]
pub struct FileFallbackCredentials {
    path: PathBuf,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct SecretMap {
    entries: BTreeMap<String, String>,
}

impl FileFallbackCredentials {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    fn load(&self) -> Result<SecretMap> {
        if !self.path.exists() {
            return Ok(SecretMap::default());
        }
        let raw = fs::read_to_string(&self.path)
            .with_context(|| format!("failed to read {}", self.path.display()))?;
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    fn save(&self, map: &SecretMap) -> Result<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let data = serde_json::to_string_pretty(map)?;
        fs::write(&self.path, data)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
}

impl CredentialStore for FileFallbackCredentials {
    fn get_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<Option<String>> {
        let map = self.load()?;
        Ok(map.entries.get(&kind.account_key(connection_id)).cloned())
    }

    fn set_secret(&self, connection_id: &str, kind: CredentialKind, secret: &str) -> Result<()> {
        let mut map = self.load()?;
        map.entries
            .insert(kind.account_key(connection_id), secret.to_owned());
        self.save(&map)
    }

    fn delete_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<()> {
        let mut map = self.load()?;
        map.entries.remove(&kind.account_key(connection_id));
        self.save(&map)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn file_fallback_stores_and_removes_secrets() {
        let path = std::env::temp_dir().join(format!("navidog-secrets-{}.json", Uuid::new_v4()));
        let store = FileFallbackCredentials::new(path.clone());

        assert_eq!(store.get_secret("c1", CredentialKind::DbPassword).unwrap(), None);
        store
            .set_secret("c1", CredentialKind::DbPassword, "s3cr3t")
            .unwrap();
        assert_eq!(
            store.get_secret("c1", CredentialKind::DbPassword).unwrap(),
            Some("s3cr3t".to_owned())
        );

        store.delete_all_for_connection("c1").unwrap();
        assert_eq!(store.get_secret("c1", CredentialKind::DbPassword).unwrap(), None);
        let _ = fs::remove_file(path);
    }
}
