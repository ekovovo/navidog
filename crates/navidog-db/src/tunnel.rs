use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use navidog_core::{SshAuthMethod, SshConfig};
use russh::client;
use russh::keys::{PrivateKeyWithHashAlg, load_secret_key};
use tokio::io::copy_bidirectional;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

struct TunnelClientHandler;

impl client::Handler for TunnelClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        // ponytail: accepts host keys without known_hosts verification; upgrade by checking ~/.ssh/known_hosts + user confirmation dialog.
        Ok(true)
    }
}

/// Active local TCP listener forwarding connections over an SSH bastion via `direct-tcpip`.
pub struct SshTunnel {
    local_port: u16,
    task: JoinHandle<()>,
}

impl SshTunnel {
    pub async fn start(
        ssh: &SshConfig,
        ssh_secret: Option<&str>,
        target_host: String,
        target_port: u16,
    ) -> Result<Self> {
        let mut config = client::Config::default();
        config.inactivity_timeout = Some(Duration::from_secs(300));
        let config = Arc::new(config);

        let mut handle = client::connect(config, (ssh.host.as_str(), ssh.port), TunnelClientHandler)
            .await
            .with_context(|| format!("failed to connect to SSH bastion {}:{}", ssh.host, ssh.port))?;

        let auth_result = match ssh.auth_method {
            SshAuthMethod::Password => {
                let password = ssh_secret.unwrap_or_default();
                handle
                    .authenticate_password(&ssh.username, password)
                    .await
                    .context("SSH password authentication failed")?
            }
            SshAuthMethod::PrivateKey => {
                let key_path = ssh
                    .private_key_path
                    .as_deref()
                    .filter(|p| !p.is_empty())
                    .context("SSH private key path is required")?;
                let key = load_secret_key(key_path, ssh_secret)
                    .with_context(|| format!("failed to load SSH key {key_path}"))?;
                let hash_alg = handle.best_supported_rsa_hash().await?.flatten();
                handle
                    .authenticate_publickey(
                        &ssh.username,
                        PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg),
                    )
                    .await
                    .context("SSH public key authentication failed")?
            }
        };

        if !auth_result.success() {
            bail!("SSH authentication rejected by {}:{}", ssh.host, ssh.port);
        }

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .context("failed to bind local SSH tunnel port")?;
        let local_port = listener.local_addr()?.port();
        let handle = Arc::new(handle);

        let task = tokio::spawn(async move {
            loop {
                let Ok((mut inbound, peer)) = listener.accept().await else {
                    break;
                };
                let ssh_handle = Arc::clone(&handle);
                let host = target_host.clone();
                tokio::spawn(async move {
                    if let Ok(channel) = ssh_handle
                        .channel_open_direct_tcpip(
                            host,
                            u32::from(target_port),
                            peer.ip().to_string(),
                            u32::from(peer.port()),
                        )
                        .await
                    {
                        let mut stream = channel.into_stream();
                        let _ = copy_bidirectional(&mut inbound, &mut stream).await;
                    }
                });
            }
        });

        Ok(Self { local_port, task })
    }

    pub fn local_port(&self) -> u16 {
        self.local_port
    }
}

impl Drop for SshTunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}
