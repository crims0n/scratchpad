// SPDX-License-Identifier: GPL-3.0-or-later

use std::fs;
use std::io::{self, Write};
use std::path::Path;

use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

// Use a new file so the v1 handshake never reuses a credential sent by the
// previous protocol. The editor creates it and the stdio bridge only reads it.
pub(super) const SECRET_FILE_NAME: &str = "scratchpad-mcp-secret-v1";
pub(super) type Secret = [u8; 32];

const PROTOCOL: &[u8] = b"scratchpad-mcp-auth-v1\0";
const SERVER_ROLE: &[u8] = b"editor\0";
const CLIENT_ROLE: &[u8] = b"stdio\0";
const ACCEPTED: u8 = 1;
type Nonce = [u8; 32];
type Proof = [u8; 32];
type HmacSha256 = Hmac<Sha256>;

pub(super) async fn authenticate_editor(
    stream: &mut (impl AsyncRead + AsyncWrite + Unpin),
    secret: &Secret,
) -> io::Result<()> {
    let client_nonce = random_bytes()?;
    stream.write_all(PROTOCOL).await?;
    stream.write_all(&client_nonce).await?;

    let mut server_nonce = Nonce::default();
    let mut server_proof = Proof::default();
    stream.read_exact(&mut server_nonce).await?;
    stream.read_exact(&mut server_proof).await?;
    handshake_mac(secret, SERVER_ROLE, &client_nonce, &server_nonce)
        .verify_slice(&server_proof)
        .map_err(|_| io::ErrorKind::PermissionDenied)?;

    let client_proof = handshake_mac(secret, CLIENT_ROLE, &client_nonce, &server_nonce).finalize();
    stream.write_all(&client_proof.into_bytes()).await?;
    if stream.read_u8().await? != ACCEPTED {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

pub(super) async fn authenticate_bridge<T>(
    stream: &mut (impl AsyncRead + AsyncWrite + Unpin),
    secret: &Secret,
    admit: impl FnOnce() -> io::Result<T>,
) -> io::Result<T> {
    let mut protocol = [0; PROTOCOL.len()];
    stream.read_exact(&mut protocol).await?;
    if protocol != PROTOCOL {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut client_nonce = Nonce::default();
    stream.read_exact(&mut client_nonce).await?;

    let server_nonce = random_bytes()?;
    let server_proof = handshake_mac(secret, SERVER_ROLE, &client_nonce, &server_nonce).finalize();
    stream.write_all(&server_nonce).await?;
    stream.write_all(&server_proof.into_bytes()).await?;

    let mut client_proof = Proof::default();
    stream.read_exact(&mut client_proof).await?;
    handshake_mac(secret, CLIENT_ROLE, &client_nonce, &server_nonce)
        .verify_slice(&client_proof)
        .map_err(|_| io::ErrorKind::PermissionDenied)?;
    // Confirm the connection only after the verified bridge has a session slot.
    let admission = admit()?;
    stream.write_u8(ACCEPTED).await?;
    Ok(admission)
}

fn handshake_mac(secret: &Secret, role: &[u8], client: &Nonce, server: &Nonce) -> HmacSha256 {
    let mut mac = HmacSha256::new_from_slice(secret).expect("HMAC accepts a 32-byte key");
    // Both proofs bind the protocol and both nonces. The role distinguishes
    // the editor's proof from the bridge's proof for the same connection.
    mac.update(PROTOCOL);
    mac.update(role);
    mac.update(client);
    mac.update(server);
    mac
}

fn random_bytes() -> io::Result<[u8; 32]> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(bytes)
}

pub(super) fn load_secret(path: &Path) -> io::Result<Secret> {
    fs::read(path)?
        .try_into()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid MCP secret length"))
}

pub(super) fn load_or_create_secret(path: &Path) -> io::Result<Secret> {
    match load_secret(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        result => return result,
    }

    let directory = path.parent().ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidInput, "MCP secret has no directory")
    })?;
    fs::create_dir_all(directory)?;
    let secret = random_bytes()?;
    // The temporary file is owner-only on Unix and published only after the
    // entire secret is written. Concurrent creators keep the existing key.
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    file.write_all(&secret)?;
    file.as_file().sync_all()?;
    match file.persist_noclobber(path) {
        Ok(_) => Ok(secret),
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => load_secret(path),
        Err(error) => Err(error.error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::{connect_to_editor, CONNECTION_TIMEOUT};
    use tokio::net::TcpListener;

    const TEST_SECRET: Secret = [5; 32];

    #[tokio::test]
    async fn bridge_closes_before_sending_a_proof_to_an_unauthenticated_listener() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let unverified_editor = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut hello = [0; PROTOCOL.len() + size_of::<Nonce>()];
            stream.read_exact(&mut hello).await.unwrap();
            assert_eq!(&hello[..PROTOCOL.len()], PROTOCOL);
            assert_ne!(&hello[PROTOCOL.len()..], &TEST_SECRET);

            // Return an invalid proof for the new handshake. The bridge
            // should close after its hello, before providing a proof or relay.
            stream
                .write_all(&[0; size_of::<Nonce>() + size_of::<Proof>()])
                .await
                .unwrap();
            let mut remaining = Vec::new();
            stream.read_to_end(&mut remaining).await.unwrap();
            assert!(remaining.is_empty());
        };
        let (connection, ()) = tokio::time::timeout(CONNECTION_TIMEOUT, async {
            tokio::join!(connect_to_editor(address, &TEST_SECRET), unverified_editor)
        })
        .await
        .unwrap();
        assert!(connection.is_err());
    }

    #[tokio::test]
    async fn bridge_closes_when_the_editor_stalls_during_authentication() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let stalled_editor = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut hello = [0; PROTOCOL.len() + size_of::<Nonce>()];
            stream.read_exact(&mut hello).await.unwrap();
            assert_eq!(stream.read(&mut [0]).await.unwrap(), 0);
        };
        let (connection, ()) = tokio::time::timeout(CONNECTION_TIMEOUT * 2, async {
            tokio::join!(connect_to_editor(address, &TEST_SECRET), stalled_editor)
        })
        .await
        .unwrap();
        assert!(connection
            .unwrap_err()
            .starts_with("Scratchpad did not respond"));
    }

    #[tokio::test]
    async fn editor_rejects_an_invalid_bridge_proof() {
        let (mut editor, mut bridge) = tokio::io::duplex(256);
        let check_bridge =
            async move { authenticate_bridge(&mut editor, &TEST_SECRET, || Ok(())).await };
        let invalid_bridge = async move {
            bridge.write_all(PROTOCOL).await.unwrap();
            bridge.write_all(&[1; size_of::<Nonce>()]).await.unwrap();
            let mut challenge = [0; size_of::<Nonce>() + size_of::<Proof>()];
            bridge.read_exact(&mut challenge).await.unwrap();
            bridge.write_all(&Proof::default()).await.unwrap();
            assert_eq!(bridge.read(&mut [0]).await.unwrap(), 0);
        };
        let (authentication, ()) = tokio::time::timeout(CONNECTION_TIMEOUT, async {
            tokio::join!(check_bridge, invalid_bridge)
        })
        .await
        .unwrap();
        assert_eq!(
            authentication.unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
    }

    #[tokio::test]
    async fn editor_rejects_legacy_prefix_without_sending_a_challenge() {
        let (mut editor, mut bridge) = tokio::io::duplex(256);
        // Send only the prefix of a legacy hex token. The editor should
        // reject the connection without waiting for a complete hello.
        bridge.write_all(&[b'a'; PROTOCOL.len()]).await.unwrap();
        let error = tokio::time::timeout(
            CONNECTION_TIMEOUT,
            authenticate_bridge(&mut editor, &TEST_SECRET, || Ok(())),
        )
        .await
        .unwrap()
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);

        drop(editor);
        assert_eq!(bridge.read(&mut [0]).await.unwrap(), 0);
    }

    #[test]
    fn proofs_are_bound_to_both_nonces_and_the_senders_role() {
        let client = [1; 32];
        let server = [2; 32];
        let other = [3; 32];
        let proof = handshake_mac(&TEST_SECRET, SERVER_ROLE, &client, &server)
            .finalize()
            .into_bytes();

        for (role, client, server) in [
            (CLIENT_ROLE, &client, &server),
            (SERVER_ROLE, &other, &server),
            (SERVER_ROLE, &client, &other),
        ] {
            assert!(handshake_mac(&TEST_SECRET, role, client, server)
                .verify_slice(&proof)
                .is_err());
        }
    }

    #[test]
    fn creates_and_reuses_a_private_secret_independently_of_the_legacy_token() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(
            directory.path().join("scratchpad-mcp-token"),
            "a".repeat(64),
        )
        .unwrap();
        let path = directory.path().join(SECRET_FILE_NAME);
        assert_eq!(
            load_secret(&path).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );

        let secret = load_or_create_secret(&path).unwrap();
        assert_eq!(load_secret(&path).unwrap(), secret);
        assert_eq!(load_or_create_secret(&path).unwrap(), secret);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o077, 0);
        }
    }

    #[test]
    fn rejects_a_malformed_saved_secret() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(SECRET_FILE_NAME);
        fs::write(&path, b"incomplete").unwrap();
        assert_eq!(
            load_secret(&path).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            load_or_create_secret(&path).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(fs::read(path).unwrap(), b"incomplete");
    }
}
