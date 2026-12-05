//! Single-key secret encryption using XChaCha20-Poly1305 and Argon2id.
//!
//! All per-connection database passwords and SSH secrets are encrypted with a single
//! 32-byte symmetric key bound via AAD (`"{connection_id}:{field}"`), so the OS keychain
//! or master password is only accessed once per session rather than once per secret.

use std::fs;
use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng, Payload, rand_core::RngCore};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};

#[cfg(any(target_os = "macos", target_os = "windows"))]
const KEYCHAIN_SERVICE: &str = "ci.nn.navidog";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const KEYCHAIN_ACCOUNT: &str = "config-key";
const CHECK_PLAINTEXT: &[u8] = b"navidog-master-check";

/// OWASP Argon2id parameters: 19 MiB, 2 iterations, 1 lane.
pub const ARGON2_M_KIB: u32 = 19 * 1024;
pub const ARGON2_T: u32 = 2;
pub const ARGON2_P: u32 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Secret {
    pub nonce: String,
    pub ct: String,
}

#[derive(Debug, thiserror::Error)]
pub enum CryptoError {
    #[error("wrong master password or corrupted secret")]
    Decrypt,
    #[error("invalid ciphertext format")]
    Format,
    #[error("vault is locked: unlock with master password first")]
    Locked,
    #[error("cannot access system keychain: {0}")]
    Keychain(String),
    #[error("cannot read or write key file: {0}")]
    Io(String),
    #[error("master password derivation failed: {0}")]
    Kdf(String),
}

/// 32-byte symmetric encryption key.
#[derive(Clone)]
pub struct Key([u8; 32]);

impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Key(..)")
    }
}

impl Key {
    pub fn random() -> Self {
        let mut bytes = [0u8; 32];
        OsRng.fill_bytes(&mut bytes);
        Self(bytes)
    }

    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    fn cipher(&self) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new((&self.0).into())
    }

    pub fn encrypt(&self, aad: &str, plaintext: &str) -> Secret {
        let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
        let ct = self
            .cipher()
            .encrypt(
                &nonce,
                Payload {
                    msg: plaintext.as_bytes(),
                    aad: aad.as_bytes(),
                },
            )
            .expect("XChaCha20-Poly1305 encryption cannot fail");
        Secret {
            nonce: B64.encode(nonce),
            ct: B64.encode(ct),
        }
    }

    pub fn decrypt(&self, aad: &str, secret: &Secret) -> Result<String, CryptoError> {
        let nonce = B64.decode(&secret.nonce).map_err(|_| CryptoError::Format)?;
        let ct = B64.decode(&secret.ct).map_err(|_| CryptoError::Format)?;
        if nonce.len() != 24 {
            return Err(CryptoError::Format);
        }
        let plain = self
            .cipher()
            .decrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &ct,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| CryptoError::Decrypt)?;
        String::from_utf8(plain).map_err(|_| CryptoError::Format)
    }
}

/// How secrets in the vault are keyed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CryptoMode {
    /// Single random per-machine key stored once in the OS keychain (or 0600 file on Linux).
    #[default]
    Machine,
    /// Single key derived from a user-supplied master password via Argon2id.
    Master {
        salt: String,
        m_kib: u32,
        t: u32,
        p: u32,
        check: Secret,
    },
}

pub fn derive_master_key(
    password: &str,
    salt: &[u8],
    m_kib: u32,
    t: u32,
    p: u32,
) -> Result<Key, CryptoError> {
    let params =
        argon2::Params::new(m_kib, t, p, Some(32)).map_err(|e| CryptoError::Kdf(e.to_string()))?;
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut out = [0u8; 32];
    argon
        .hash_password_into(password.as_bytes(), salt, &mut out)
        .map_err(|e| CryptoError::Kdf(e.to_string()))?;
    Ok(Key(out))
}

/// Creates a new `CryptoMode::Master` metadata record and its derived key.
pub fn new_master(password: &str) -> Result<(CryptoMode, Key), CryptoError> {
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let key = derive_master_key(password, &salt, ARGON2_M_KIB, ARGON2_T, ARGON2_P)?;
    let check = key.encrypt("check", std::str::from_utf8(CHECK_PLAINTEXT).unwrap());
    let mode = CryptoMode::Master {
        salt: B64.encode(salt),
        m_kib: ARGON2_M_KIB,
        t: ARGON2_T,
        p: ARGON2_P,
        check,
    };
    Ok((mode, key))
}

/// Unlocks a `CryptoMode::Master` record using `password`.
pub fn unlock_master(mode: &CryptoMode, password: &str) -> Result<Key, CryptoError> {
    let CryptoMode::Master {
        salt,
        m_kib,
        t,
        p,
        check,
    } = mode
    else {
        return Err(CryptoError::Format);
    };
    let salt = B64.decode(salt).map_err(|_| CryptoError::Format)?;
    let key = derive_master_key(password, &salt, *m_kib, *t, *p)?;
    let plain = key.decrypt("check", check)?;
    if plain.as_bytes() != CHECK_PLAINTEXT {
        return Err(CryptoError::Decrypt);
    }
    Ok(key)
}

fn decode_key(encoded: &str) -> Result<Key, CryptoError> {
    let bytes = B64
        .decode(encoded.trim())
        .map_err(|_| CryptoError::Format)?;
    let bytes: [u8; 32] = bytes.try_into().map_err(|_| CryptoError::Format)?;
    Ok(Key(bytes))
}

/// Reads or initializes the single per-machine key.
///
/// On macOS/Windows this uses a single OS Keychain / Credential Manager entry
/// (`service = "ci.nn.navidog", account = "config-key"`), falling back to a `0600`
/// key file in `fallback_dir` if keychain access fails (e.g. headless CI).
pub fn load_or_create_machine_key(fallback_dir: &Path) -> Result<Key, CryptoError> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT) {
            match entry.get_password() {
                Ok(encoded) => {
                    if let Ok(key) = decode_key(&encoded) {
                        return Ok(key);
                    }
                }
                Err(keyring::Error::NoEntry) => {
                    let key = Key::random();
                    if entry.set_password(&B64.encode(key.0)).is_ok() {
                        return Ok(key);
                    }
                }
                Err(_) => {}
            }
        }
    }
    read_or_create_key_file(&fallback_dir.join("machine-key"))
}

pub(crate) fn read_or_create_key_file(path: &Path) -> Result<Key, CryptoError> {
    if let Ok(encoded) = fs::read_to_string(path) {
        return decode_key(&encoded);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| CryptoError::Io(e.to_string()))?;
    }
    let key = Key::random();
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, B64.encode(key.0)).map_err(|e| CryptoError::Io(e.to_string()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path).map_err(|e| CryptoError::Io(e.to_string()))?;
    decode_key(&fs::read_to_string(path).map_err(|e| CryptoError::Io(e.to_string()))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_and_enforces_aad_binding() {
        let key = Key::random();
        let secret = key.encrypt("conn-1:db_password", "top-secret");
        assert_eq!(
            key.decrypt("conn-1:db_password", &secret).unwrap(),
            "top-secret"
        );
        assert!(key.decrypt("conn-1:ssh_password", &secret).is_err());
        assert!(key.decrypt("conn-2:db_password", &secret).is_err());
        assert!(Key::random().decrypt("conn-1:db_password", &secret).is_err());
    }

    #[test]
    fn master_password_creates_and_unlocks() {
        let (mode, key) = new_master("correct-horse-battery").unwrap();
        let unlocked = unlock_master(&mode, "correct-horse-battery").unwrap();
        let ct = key.encrypt("c1:db_password", "pw123");
        assert_eq!(unlocked.decrypt("c1:db_password", &ct).unwrap(), "pw123");
        assert!(unlock_master(&mode, "wrong-password").is_err());
    }
}
