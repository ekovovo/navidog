use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize};

use crate::crypto::{
    CryptoError, CryptoMode, Key, Secret, load_or_create_machine_key, new_master,
    read_or_create_key_file, unlock_master,
};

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

/// Snapshot of the vault's encryption mode and unlock status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    /// `"machine"` (single OS keychain key) or `"master"` (user master password).
    pub mode: String,
    /// True when in `"master"` mode and the master password has not yet been entered this session.
    pub locked: bool,
    /// Number of encrypted secret entries currently stored.
    pub secret_count: usize,
}

/// Abstraction over encrypted secret storage.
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

#[derive(Debug, Default, Serialize, Deserialize)]
struct VaultFile {
    #[serde(default)]
    crypto: CryptoMode,
    #[serde(default)]
    entries: BTreeMap<String, Secret>,
}

/// Single-key encrypted secret vault (`secrets.enc.json`, mode `0600`).
///
/// - In `Machine` mode, loads a single 32-byte key from OS Keychain (`ci.nn.navidog/config-key`)
///   once and caches it in memory for the lifetime of the process — avoiding per-secret OS prompts.
/// - In `Master` mode, derives a single 32-byte key via Argon2id from one user master password
///   and caches it in memory until locked or the process exits.
#[derive(Debug, Clone)]
pub struct SecretVault {
    dir: PathBuf,
    path: PathBuf,
    use_keychain: bool,
    cached_key: Arc<Mutex<Option<Key>>>,
}

/// Backwards-compatible alias for callers expecting `KeyringStore`.
pub type KeyringStore = SecretVault;

impl SecretVault {
    pub fn new(root_dir: impl Into<PathBuf>) -> Self {
        let dir = root_dir.into();
        let path = dir.join("secrets.enc.json");
        Self {
            dir,
            path,
            use_keychain: true,
            cached_key: Arc::new(Mutex::new(None)),
        }
    }

    /// Creates a file-keyed vault (never touches OS keychain; ideal for tests).
    pub fn new_file_backed(root_dir: impl Into<PathBuf>) -> Self {
        let dir = root_dir.into();
        let path = dir.join("secrets.enc.json");
        Self {
            dir,
            path,
            use_keychain: false,
            cached_key: Arc::new(Mutex::new(None)),
        }
    }

    fn load_file(&self) -> Result<VaultFile> {
        if !self.path.exists() {
            return Ok(VaultFile::default());
        }
        let raw = fs::read_to_string(&self.path)
            .with_context(|| format!("failed to read {}", self.path.display()))?;
        serde_json::from_str(&raw)
            .with_context(|| format!("failed to parse {}", self.path.display()))
    }

    fn save_file(&self, vault: &VaultFile) -> Result<()> {
        fs::create_dir_all(&self.dir)?;
        let tmp = self.dir.join(".secrets.enc.json.tmp");
        let data = serde_json::to_string_pretty(vault)?;
        fs::write(&tmp, data)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        fs::rename(&tmp, &self.path)?;
        Ok(())
    }

    fn load_machine_key(&self) -> Result<Key> {
        let key = if self.use_keychain {
            load_or_create_machine_key(&self.dir)
        } else {
            read_or_create_key_file(&self.dir.join("machine-key"))
        };
        key.map_err(|e| anyhow!(e))
    }

    fn resolve_key(&self, mode: &CryptoMode) -> Result<Key> {
        let mut guard = self
            .cached_key
            .lock()
            .map_err(|_| anyhow!("vault key lock poisoned"))?;
        if let Some(key) = guard.as_ref() {
            return Ok(key.clone());
        }
        match mode {
            CryptoMode::Machine => {
                let key = self.load_machine_key()?;
                *guard = Some(key.clone());
                Ok(key)
            }
            CryptoMode::Master { .. } => Err(anyhow!(CryptoError::Locked)),
        }
    }

    /// Returns the vault's current encryption mode and lock state without touching the keychain.
    pub fn status(&self) -> Result<VaultStatus> {
        let file = self.load_file()?;
        let unlocked = self
            .cached_key
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false);
        let (mode, locked) = match file.crypto {
            CryptoMode::Machine => ("machine".to_owned(), false),
            CryptoMode::Master { .. } => ("master".to_owned(), !unlocked),
        };
        Ok(VaultStatus {
            mode,
            locked,
            secret_count: file.entries.len(),
        })
    }

    /// Checks whether a secret slot exists without decrypting or accessing the OS keychain.
    pub fn has_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<bool> {
        let file = self.load_file()?;
        Ok(file.entries.contains_key(&kind.account_key(connection_id)))
    }

    /// Unlocks a master-password-protected vault for the current session.
    pub fn unlock_master(&self, password: &str) -> Result<VaultStatus> {
        let file = self.load_file()?;
        let key = unlock_master(&file.crypto, password).map_err(|e| anyhow!(e))?;
        let mut guard = self
            .cached_key
            .lock()
            .map_err(|_| anyhow!("vault key lock poisoned"))?;
        *guard = Some(key);
        drop(guard);
        self.status()
    }

    /// Drops the cached in-memory key (re-locks the vault if in `Master` mode).
    pub fn lock(&self) -> Result<VaultStatus> {
        if let Ok(mut guard) = self.cached_key.lock() {
            *guard = None;
        }
        self.status()
    }

    /// Enables or rotates the single Master Password, re-encrypting all stored secrets atomically.
    pub fn set_master_password(
        &self,
        new_password: &str,
        current_password: Option<&str>,
    ) -> Result<VaultStatus> {
        if new_password.is_empty() {
            return Err(anyhow!("master password cannot be empty"));
        }
        let mut file = self.load_file()?;
        let old_key = match &file.crypto {
            CryptoMode::Machine => {
                if file.entries.is_empty() {
                    None
                } else {
                    Some(self.resolve_key(&file.crypto)?)
                }
            }
            CryptoMode::Master { .. } => {
                if let Some(pw) = current_password {
                    Some(unlock_master(&file.crypto, pw).map_err(|e| anyhow!(e))?)
                } else {
                    Some(self.resolve_key(&file.crypto)?)
                }
            }
        };

        // Decrypt all existing entries before switching keys.
        let mut plaintexts = Vec::with_capacity(file.entries.len());
        if let Some(ref k) = old_key {
            for (slot, ct) in &file.entries {
                let pt = k.decrypt(slot, ct).map_err(|e| anyhow!(e))?;
                plaintexts.push((slot.clone(), pt));
            }
        }

        let (new_mode, new_key) = new_master(new_password).map_err(|e| anyhow!(e))?;
        let mut reencrypted = BTreeMap::new();
        for (slot, pt) in plaintexts {
            reencrypted.insert(slot.clone(), new_key.encrypt(&slot, &pt));
        }

        file.crypto = new_mode;
        file.entries = reencrypted;
        self.save_file(&file)?;

        if let Ok(mut guard) = self.cached_key.lock() {
            *guard = Some(new_key);
        }
        self.status()
    }

    /// Switches back from Master Password mode to Machine Key mode, re-encrypting all secrets.
    pub fn clear_master_password(&self, current_password: Option<&str>) -> Result<VaultStatus> {
        let mut file = self.load_file()?;
        if matches!(file.crypto, CryptoMode::Machine) {
            return self.status();
        }
        let old_key = if let Some(pw) = current_password {
            unlock_master(&file.crypto, pw).map_err(|e| anyhow!(e))?
        } else {
            self.resolve_key(&file.crypto)?
        };

        let mut plaintexts = Vec::with_capacity(file.entries.len());
        for (slot, ct) in &file.entries {
            let pt = old_key.decrypt(slot, ct).map_err(|e| anyhow!(e))?;
            plaintexts.push((slot.clone(), pt));
        }

        let machine_key = self.load_machine_key()?;
        let mut reencrypted = BTreeMap::new();
        for (slot, pt) in plaintexts {
            reencrypted.insert(slot.clone(), machine_key.encrypt(&slot, &pt));
        }

        file.crypto = CryptoMode::Machine;
        file.entries = reencrypted;
        self.save_file(&file)?;

        if let Ok(mut guard) = self.cached_key.lock() {
            *guard = Some(machine_key);
        }
        self.status()
    }
}

impl CredentialStore for SecretVault {
    fn get_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<Option<String>> {
        let file = self.load_file()?;
        let slot = kind.account_key(connection_id);
        let Some(ct) = file.entries.get(&slot) else {
            return Ok(None);
        };
        let key = self.resolve_key(&file.crypto)?;
        let pt = key.decrypt(&slot, ct).map_err(|e| anyhow!(e))?;
        Ok(Some(pt))
    }

    fn set_secret(&self, connection_id: &str, kind: CredentialKind, secret: &str) -> Result<()> {
        let mut file = self.load_file()?;
        let key = self.resolve_key(&file.crypto)?;
        let slot = kind.account_key(connection_id);
        file.entries.insert(slot.clone(), key.encrypt(&slot, secret));
        self.save_file(&file)
    }

    fn delete_secret(&self, connection_id: &str, kind: CredentialKind) -> Result<()> {
        let mut file = self.load_file()?;
        let slot = kind.account_key(connection_id);
        if file.entries.remove(&slot).is_some() {
            self.save_file(&file)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_vault() -> (PathBuf, SecretVault) {
        let dir = std::env::temp_dir().join(format!("navidog-vault-{}", Uuid::new_v4()));
        let vault = SecretVault::new_file_backed(&dir);
        (dir, vault)
    }

    #[test]
    fn encrypts_multiple_secrets_under_single_machine_key() {
        let (dir, vault) = temp_vault();
        vault.set_secret("c1", CredentialKind::DbPassword, "db-pw").unwrap();
        vault.set_secret("c1", CredentialKind::SshPassword, "ssh-pw").unwrap();
        vault.set_secret("c2", CredentialKind::DbPassword, "db2-pw").unwrap();

        assert!(vault.has_secret("c1", CredentialKind::DbPassword).unwrap());
        assert_eq!(
            vault.get_secret("c1", CredentialKind::DbPassword).unwrap().as_deref(),
            Some("db-pw")
        );
        assert_eq!(
            vault.get_secret("c1", CredentialKind::SshPassword).unwrap().as_deref(),
            Some("ssh-pw")
        );

        // Ciphertext on disk must never contain plaintext passwords.
        let raw = fs::read_to_string(dir.join("secrets.enc.json")).unwrap();
        assert!(!raw.contains("db-pw"));
        assert!(!raw.contains("ssh-pw"));

        vault.delete_all_for_connection("c1").unwrap();
        assert!(!vault.has_secret("c1", CredentialKind::DbPassword).unwrap());
        assert_eq!(
            vault.get_secret("c2", CredentialKind::DbPassword).unwrap().as_deref(),
            Some("db2-pw")
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn master_password_locks_unlocks_reencrypts_and_clears() {
        let (dir, vault) = temp_vault();
        vault.set_secret("c1", CredentialKind::DbPassword, "secret-1").unwrap();

        // Switch from Machine -> Master
        let st = vault.set_master_password("my-master-pw", None).unwrap();
        assert_eq!(st.mode, "master");
        assert!(!st.locked);
        assert_eq!(
            vault.get_secret("c1", CredentialKind::DbPassword).unwrap().as_deref(),
            Some("secret-1")
        );

        // Simulate app restart (new SecretVault pointing to same dir)
        let restarted = SecretVault::new_file_backed(&dir);
        let locked_st = restarted.status().unwrap();
        assert_eq!(locked_st.mode, "master");
        assert!(locked_st.locked);
        assert!(restarted.has_secret("c1", CredentialKind::DbPassword).unwrap());
        assert!(restarted.get_secret("c1", CredentialKind::DbPassword).is_err());

        // Wrong master password fails; right one unlocks all secrets
        assert!(restarted.unlock_master("wrong").is_err());
        let unlocked = restarted.unlock_master("my-master-pw").unwrap();
        assert!(!unlocked.locked);
        assert_eq!(
            restarted.get_secret("c1", CredentialKind::DbPassword).unwrap().as_deref(),
            Some("secret-1")
        );

        // Switch back to Machine mode
        let cleared = restarted.clear_master_password(Some("my-master-pw")).unwrap();
        assert_eq!(cleared.mode, "machine");
        assert!(!cleared.locked);
        assert_eq!(
            restarted.get_secret("c1", CredentialKind::DbPassword).unwrap().as_deref(),
            Some("secret-1")
        );

        let _ = fs::remove_dir_all(dir);
    }
}
