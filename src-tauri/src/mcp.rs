// SPDX-License-Identifier: GPL-3.0-or-later

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig,
    SubscriptionFilter,
};
use rmcp::transport::async_rw::AsyncRwTransport;
use rmcp::{tool, tool_handler, tool_router, ErrorData as McpError, ServerHandler, ServiceExt};
use serde::{Deserialize, Deserializer, Serialize};
use tauri::{Emitter, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::task::{JoinHandle, JoinSet};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{Folder, Note};

mod auth;

use auth::{Secret, SECRET_FILE_NAME};

const MCP_PORT: u16 = 39_393;
const CONNECTION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const MAX_PENDING_HANDSHAKES: usize = 8;
const MAX_AUTHENTICATED_SESSIONS: usize = 32;
const INITIAL_ACCEPT_RETRY_DELAY: std::time::Duration = std::time::Duration::from_millis(25);
const MAX_ACCEPT_RETRY_DELAY: std::time::Duration = std::time::Duration::from_secs(1);
const MAX_REQUEST_BYTES: usize = 256 * 1024;
const DEFAULT_PAGE_SIZE: u32 = 50;
const MAX_PAGE_SIZE: u32 = 200;
const PREVIEW_CHARS: usize = 240;
const DEFAULT_CONTENT_CHARS: u32 = 20_000;
const MAX_CONTENT_CHARS: u32 = 100_000;
const MAX_WRITE_CONTENT_BYTES: usize = 100_000;

fn trim_mcp_text(value: &str) -> &str {
    // Match JavaScript String.trim() in the editor. ECMAScript counts the
    // byte-order mark as whitespace and excludes the Unicode next-line character.
    value.trim_matches(|c: char| c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace()))
}

fn valid_mcp_text(value: &str, max_chars: usize) -> bool {
    !trim_mcp_text(value).is_empty() && value.chars().count() <= max_chars
}

#[derive(Clone, Debug)]
struct Snapshot {
    collection_name: String,
    collection_id: String,
    folder_revisions: Arc<HashMap<String, String>>,
    notes: Vec<Arc<SnapshotNote>>,
    folders: Arc<[Folder]>,
    trash: Arc<[TrashSummary]>,
}

#[derive(Debug)]
struct SnapshotNote {
    note: Note,
    revision: String,
}

impl Snapshot {
    fn notes(&self) -> impl Iterator<Item = &Note> {
        self.notes.iter().map(|entry| &entry.note)
    }
}

impl Default for Snapshot {
    fn default() -> Self {
        Self {
            collection_name: "Local notes".into(),
            collection_id: String::new(),
            folder_revisions: Arc::default(),
            notes: Vec::new(),
            folders: Arc::default(),
            trash: Arc::default(),
        }
    }
}

#[derive(Default)]
struct SnapshotStore {
    current: RwLock<Arc<Snapshot>>,
    writes: Arc<WriteBridge>,
}

impl SnapshotStore {
    fn read(&self) -> Result<Arc<Snapshot>, String> {
        self.current
            .read()
            .map(|snapshot| Arc::clone(&snapshot))
            .map_err(|_| "The MCP note snapshot is unavailable".into())
    }

    fn replace(&self, snapshot: Snapshot) -> Result<(), String> {
        let snapshot = Arc::new(snapshot);
        let previous = {
            let mut current = self
                .current
                .write()
                .map_err(|_| "The MCP note snapshot is unavailable".to_string())?;
            std::mem::replace(&mut *current, snapshot)
        };
        drop(previous);
        Ok(())
    }

    fn update_note(&self, note: Note, revision: String, collection_id: &str) -> Result<(), String> {
        let mut current = self
            .current
            .write()
            .map_err(|_| "The MCP note snapshot is unavailable".to_string())?;
        if current.collection_id != collection_id {
            return Err("Collection changed".into());
        }
        let index = current
            .notes()
            .position(|existing| existing.id == note.id)
            .ok_or_else(|| format!("The MCP snapshot has no note with id `{}`", note.id))?;
        // When a reader holds the old snapshot, copy the note pointers while
        // sharing the unchanged note bodies and the rest of the collection.
        Arc::make_mut(&mut current).notes[index] = Arc::new(SnapshotNote { note, revision });
        Ok(())
    }
}

type SharedSnapshot = Arc<SnapshotStore>;

// Requests go to the editor, which owns the live collection and persistence queue.
// Once dispatched, a missing response leaves the outcome unknown. Retry the same requestId.
#[derive(Debug)]
struct WriteBridge {
    app: RwLock<Option<tauri::AppHandle>>,
    permissions: RwLock<HashSet<String>>,
    pending: std::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>>,
}

struct PendingWrite {
    writes: Arc<WriteBridge>,
    ticket: String,
    receiver: tokio::sync::oneshot::Receiver<serde_json::Value>,
}

impl PendingWrite {
    async fn wait(mut self, cancellation: &CancellationToken) -> Option<serde_json::Value> {
        tokio::select! {
            biased;
            result = tokio::time::timeout(std::time::Duration::from_secs(30), &mut self.receiver) => {
                result.ok().and_then(Result::ok)
            }
            _ = cancellation.cancelled() => None,
        }
    }
}

impl Drop for PendingWrite {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.writes.pending.lock() {
            pending.remove(&self.ticket);
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WriteEvent {
    ticket: String,
    operation: &'static str,
    arguments: serde_json::Value,
}

const READ_TOOLS: [&str; 5] = [
    "list_folders",
    "list_notes",
    "search_notes",
    "get_note",
    "list_trash",
];
const WRITE_TOOLS: [&str; 8] = [
    "create_note",
    "create_folder",
    "append_to_note",
    "rename_note",
    "move_note",
    "rename_folder",
    "delete_note",
    "delete_folder",
];

impl Default for WriteBridge {
    fn default() -> Self {
        Self {
            app: RwLock::new(None),
            permissions: RwLock::new(READ_TOOLS.into_iter().map(String::from).collect()),
            pending: std::sync::Mutex::new(HashMap::new()),
        }
    }
}

fn permission_set(tools: Vec<String>) -> Result<HashSet<String>, String> {
    if tools
        .iter()
        .any(|tool| !READ_TOOLS.contains(&tool.as_str()) && !WRITE_TOOLS.contains(&tool.as_str()))
    {
        return Err("Unknown MCP function permission".into());
    }
    Ok(tools.into_iter().collect())
}

#[tauri::command]
pub(crate) fn set_mcp_permissions(
    state: tauri::State<'_, McpState>,
    tools: Vec<String>,
) -> Result<(), String> {
    let permissions = permission_set(tools)?;
    *state
        .snapshot
        .writes
        .permissions
        .write()
        .map_err(|e| e.to_string())? = permissions;
    Ok(())
}

#[tauri::command]
pub(crate) fn complete_mcp_write(
    state: tauri::State<'_, McpState>,
    ticket: String,
    result: serde_json::Value,
) -> Result<(), String> {
    if let Some(sender) = state
        .snapshot
        .writes
        .pending
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&ticket)
    {
        let _ = sender.send(result);
    }
    Ok(())
}

struct RunningServer {
    cancellation: CancellationToken,
    task: JoinHandle<()>,
    connection: McpConnectionInfo,
}

pub(crate) struct McpState {
    snapshot: SharedSnapshot,
    running: tokio::sync::Mutex<Option<RunningServer>>,
}

impl Default for McpState {
    fn default() -> Self {
        Self {
            snapshot: Arc::default(),
            running: tokio::sync::Mutex::new(None),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpConnectionInfo {
    command: String,
    args: Vec<String>,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn update_mcp_snapshot(
    state: tauri::State<'_, McpState>,
    collection_name: String,
    collection_id: String,
    note_revisions: HashMap<String, String>,
    folder_revisions: HashMap<String, String>,
    notes: Vec<Note>,
    folders: Vec<Folder>,
    trash: Vec<TrashSummary>,
) -> Result<(), String> {
    let collection_name = trim_mcp_text(&collection_name);
    if collection_name.is_empty() {
        return Err("The MCP collection name cannot be empty".into());
    }

    let notes = notes
        .into_iter()
        .map(|note| {
            let revision = note_revisions.get(&note.id).cloned().unwrap_or_default();
            Arc::new(SnapshotNote { note, revision })
        })
        .collect();
    state.snapshot.replace(Snapshot {
        collection_id,
        folder_revisions: Arc::new(folder_revisions),
        collection_name: collection_name.chars().take(200).collect(),
        notes,
        folders: folders.into(),
        trash: trash.into(),
    })
}

#[tauri::command]
pub(crate) fn update_mcp_note(
    state: tauri::State<'_, McpState>,
    note: Note,
    revision: String,
    collection_id: String,
) -> Result<(), String> {
    state.snapshot.update_note(note, revision, &collection_id)
}

// Reading client configuration never binds a socket or grants agent access.
#[tauri::command]
pub(crate) fn get_mcp_connection_info() -> Result<McpConnectionInfo, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("Could not locate the Scratchpad executable: {error}"))?;
    // An AppImage's inner binary lives in a temporary mount. Its outer path
    // remains launchable after the editor exits and the mount is removed.
    #[cfg(target_os = "linux")]
    let executable = std::env::var_os("APPIMAGE")
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_file())
        .unwrap_or(executable);
    let command = executable
        .into_os_string()
        .into_string()
        .map_err(|_| "The Scratchpad executable path is not valid Unicode".to_string())?;
    Ok(McpConnectionInfo {
        command,
        args: vec!["--mcp-stdio".into()],
    })
}

#[tauri::command]
pub(crate) async fn start_mcp_server(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
) -> Result<McpConnectionInfo, String> {
    let mut running = state.running.lock().await;
    if let Some(server) = running.as_ref() {
        return Ok(server.connection.clone());
    }

    let connection = get_mcp_connection_info()?;
    let listener = TcpListener::bind(("127.0.0.1", MCP_PORT))
        .await
        .map_err(|error| {
            format!(
                "Could not enable agent access on port {MCP_PORT}. Another application may be using it: {error}"
            )
        })?;
    let secret_path = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Could not resolve the app configuration directory: {error}"))?
        .join(SECRET_FILE_NAME);
    let secret = auth::load_or_create_secret(&secret_path)
        .map_err(|error| format!("Could not load or create the MCP access secret: {error}"))?;
    {
        let writes = &state.snapshot.writes;
        *writes.app.write().map_err(|e| e.to_string())? = Some(app);
        *writes.permissions.write().map_err(|e| e.to_string())? =
            READ_TOOLS.into_iter().map(String::from).collect();
    }
    let cancellation = CancellationToken::new();
    let task = tokio::spawn(serve_local_connections(
        listener,
        state.snapshot.clone(),
        secret,
        cancellation.clone(),
        ConnectionCapacity::new(MAX_PENDING_HANDSHAKES, MAX_AUTHENTICATED_SESSIONS),
    ));
    *running = Some(RunningServer {
        cancellation,
        task,
        connection: connection.clone(),
    });
    Ok(connection)
}

#[tauri::command]
pub(crate) async fn stop_mcp_server(state: tauri::State<'_, McpState>) -> Result<(), String> {
    state.stop().await
}

impl McpState {
    async fn stop(&self) -> Result<(), String> {
        // Keep a new start from granting access until the old server has stopped.
        let mut running = self.running.lock().await;
        {
            let writes = &self.snapshot.writes;
            let mut permissions = writes.permissions.write().map_err(|e| e.to_string())?;
            let mut pending = writes.pending.lock().map_err(|e| e.to_string())?;
            permissions.clear();
            pending.clear();
        }
        if let Some(server) = running.take() {
            server.cancellation.cancel();
            let mut task = server.task;
            if tokio::time::timeout(std::time::Duration::from_secs(2), &mut task)
                .await
                .is_err()
            {
                task.abort();
                let _ = task.await;
            }
        }
        Ok(())
    }
}

struct ConnectionCapacity {
    handshakes: Arc<Semaphore>,
    sessions: Arc<Semaphore>,
}

impl ConnectionCapacity {
    fn new(handshakes: usize, sessions: usize) -> Self {
        Self {
            handshakes: Arc::new(Semaphore::new(handshakes)),
            sessions: Arc::new(Semaphore::new(sessions)),
        }
    }
}

// The editor owns the live snapshot. Each headless invocation relays its stdio
// stream over this authenticated loopback channel, without reading note files
// or launching another editor. The secret never enters client configuration.
async fn serve_local_connections(
    listener: TcpListener,
    snapshot: SharedSnapshot,
    secret: Secret,
    cancellation: CancellationToken,
    capacity: ConnectionCapacity,
) {
    let mut connections = JoinSet::new();
    let mut accept_retry_delay = INITIAL_ACCEPT_RETRY_DELAY;
    loop {
        tokio::select! {
            biased;
            _ = cancellation.cancelled() => break,
            _ = connections.join_next(), if !connections.is_empty() => {},
            connection = async {
                // Wait for a permit so a finished handshake wakes the accept loop
                // even when the connection stays open as an authenticated session.
                let slot = capacity.handshakes.clone().acquire_owned().await
                    .expect("the handshake semaphore is never closed");
                listener.accept().await.map(|(stream, _)| (stream, slot))
            } => {
                let (mut stream, handshake_slot) = match connection {
                    Ok((stream, slot)) => {
                        accept_retry_delay = INITIAL_ACCEPT_RETRY_DELAY;
                        let _ = stream.set_nodelay(true);
                        (stream, slot)
                    }
                    Err(error) => {
                        eprintln!("Scratchpad MCP listener could not accept a connection: {error}");
                        if !should_retry_accept(&error) {
                            break;
                        }
                        let delay = accept_retry_delay;
                        accept_retry_delay = accept_retry_delay
                            .saturating_mul(2)
                            .min(MAX_ACCEPT_RETRY_DELAY);
                        tokio::select! {
                            biased;
                            _ = cancellation.cancelled() => break,
                            _ = tokio::time::sleep(delay) => {}
                        }
                        continue;
                    }
                };
                let snapshot = snapshot.clone();
                let sessions = capacity.sessions.clone();
                let session_cancellation = cancellation.child_token();
                connections.spawn(async move {
                    let authenticate = tokio::time::timeout(
                        CONNECTION_TIMEOUT,
                        auth::authenticate_bridge(&mut stream, &secret, || {
                            sessions.try_acquire_owned()
                                .map_err(|_| std::io::ErrorKind::ConnectionRefused.into())
                        }),
                    );
                    let authenticated = tokio::select! {
                        result = authenticate => result,
                        _ = session_cancellation.cancelled() => return,
                    };
                    let Ok(Ok(_session_slot)) = authenticated else { return; };
                    drop(handshake_slot);
                    serve_mcp_connection(stream, snapshot, session_cancellation).await;
                });
            }
        }
    }
    // Waiting for every connection ensures disabling access closes all sockets
    // before another enable can start accepting connections.
    cancellation.cancel();
    while connections.join_next().await.is_some() {}
}

fn should_retry_accept(error: &std::io::Error) -> bool {
    !matches!(
        error.kind(),
        std::io::ErrorKind::InvalidInput
            | std::io::ErrorKind::NotConnected
            | std::io::ErrorKind::Unsupported
    )
}

async fn serve_mcp_connection(stream: TcpStream, snapshot: SharedSnapshot, ct: CancellationToken) {
    let (reader, writer) = stream.into_split();
    // The SDK counts the newline in its limit. Keep the existing payload limit.
    let transport =
        AsyncRwTransport::new_server(reader, writer).with_max_line_length(MAX_REQUEST_BYTES + 1);
    if let Ok(service) = ScratchpadServer::new(snapshot)
        .serve_with_ct(transport, ct)
        .await
    {
        let _ = service.waiting().await;
    }
}

/// Run the installed executable as an MCP stdio subprocess, without Tauri UI.
pub fn run_mcp_stdio(identifier: &str) -> Result<(), String> {
    let secret_path = mcp_secret_path(identifier)?;
    let secret = auth::load_secret(&secret_path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => {
            "Open Scratchpad and enable agent access before connecting".to_string()
        }
        _ => format!("Could not read the MCP access secret: {error}"),
    })?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("Could not start the MCP runtime: {error}"))?;
    let result = runtime.block_on(async {
        let stream = connect_to_editor(("127.0.0.1", MCP_PORT), &secret).await?;
        relay_stdio(stream, tokio::io::stdin(), tokio::io::stdout())
            .await
            .map_err(|_| {
                "The MCP connection closed unexpectedly; reconnect your client".to_string()
            })
    });
    // Tokio's stdin reader can block until more input arrives. Do not wait for
    // that blocking thread when the editor closes or disables agent access.
    runtime.shutdown_background();
    result
}

fn mcp_secret_path(identifier: &str) -> Result<std::path::PathBuf, String> {
    Ok(dirs::config_dir()
        .ok_or_else(|| "Could not resolve the app configuration directory".to_string())?
        .join(identifier)
        .join(SECRET_FILE_NAME))
}

async fn connect_to_editor(
    address: impl tokio::net::ToSocketAddrs,
    secret: &Secret,
) -> Result<TcpStream, String> {
    tokio::time::timeout(CONNECTION_TIMEOUT, async {
        let mut stream = TcpStream::connect(address).await?;
        stream.set_nodelay(true)?;
        auth::authenticate_editor(&mut stream, secret).await?;
        Ok::<_, std::io::Error>(stream)
    })
    .await
    .map_err(|_| {
        "Scratchpad did not respond; open the app, enable agent access, and reconnect".to_string()
    })?
    .map_err(|_| {
        "Cannot connect to Scratchpad; open the app, enable agent access, and reconnect".to_string()
    })
}

async fn relay_stdio(
    stream: TcpStream,
    mut input: impl AsyncRead + Unpin,
    mut output: impl AsyncWrite + Unpin,
) -> std::io::Result<()> {
    let (mut reader, mut writer) = stream.into_split();
    let replies = async {
        let mut buffer = [0u8; 8192];
        loop {
            let count = reader.read(&mut buffer).await?;
            if count == 0 {
                return Ok(());
            }
            output.write_all(&buffer[..count]).await?;
            output.flush().await?;
        }
    };
    tokio::pin!(replies);

    tokio::select! {
        result = &mut replies => result,
        result = async {
            tokio::io::copy(&mut input, &mut writer).await?;
            writer.shutdown().await
        } => {
            result?;
            // Stdin EOF closes only the request stream. Keep draining stdout
            // while the editor finishes and closes its side of the connection.
            replies.await
        }
    }
}

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AppendNoteArgs {
    /// Current collection ID returned by get_note.
    collection_id: String,
    /// Unique retry key. Reuse exactly the same arguments when retrying.
    request_id: String,
    /// Existing note ID returned by get_note.
    note_id: String,
    /// Opaque revision returned by get_note; conflicts require rereading.
    expected_revision: String,
    /// Exact text to append. The resulting note must fit within 100000 UTF-8 bytes. Include your own newlines.
    content: String,
}

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RenameNoteArgs {
    /// Current collection ID from get_note.
    collection_id: String,
    /// Unique retry key (1-128 characters). Reuse identical arguments on retry.
    request_id: String,
    /// Existing target ID from get_note.
    note_id: String,
    /// Opaque revision from get_note; conflicts require rereading.
    expected_revision: String,
    /// New explicit title (1-200 characters); locks automatic title generation.
    title: String,
}

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct MoveNoteArgs {
    /// Current collection ID from get_note.
    collection_id: String,
    /// Unique retry key (1-128 characters). Reuse identical arguments on retry.
    request_id: String,
    /// Existing target ID from get_note.
    note_id: String,
    /// Opaque revision from get_note; conflicts require rereading.
    expected_revision: String,
    /// Destination folder ID, or null for top level. Must be explicitly supplied.
    #[serde(deserialize_with = "deserialize_destination")]
    #[schemars(required, schema_with = "nullable_destination_schema")]
    folder_id: Option<String>,
}

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RenameFolderArgs {
    /// Current collection ID from list_folders.
    collection_id: String,
    /// Unique retry key (1-128 characters). Reuse identical arguments on retry.
    request_id: String,
    /// Existing target ID from list_folders.
    folder_id: String,
    /// Opaque revision from list_folders; conflicts require rereading.
    expected_revision: String,
    /// New folder name (1-200 characters); duplicate and reserved names are rejected.
    name: String,
}

fn nullable_destination_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    // `required` alone unwraps Option's schema. Presence is mandatory, but a
    // JSON null is still a valid destination and means the workspace top level.
    schemars::json_schema!({ "type": ["string", "null"] })
}

fn deserialize_destination<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    serde::Deserialize::deserialize(deserializer)
}

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct DeleteNoteArgs {
    /// Current collection ID from get_note.
    collection_id: String,
    /// Unique retry key. Reuse identical arguments on retry.
    request_id: String,
    /// Existing target ID from get_note.
    note_id: String,
    /// Current revision from get_note; conflicts require rereading.
    expected_revision: String,
}

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct DeleteFolderArgs {
    /// Current collection ID from list_folders.
    collection_id: String,
    /// Unique retry key. Reuse identical arguments on retry.
    request_id: String,
    /// Existing target ID from list_folders.
    folder_id: String,
    /// Current revision from list_folders; conflicts require rereading.
    expected_revision: String,
}

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CreateNoteArgs {
    /// Collection ID from a recent list_notes or list_folders result.
    collection_id: String,
    /// Unique retry key (1-128 characters). Reuse with identical arguments on retry.
    request_id: String,
    /// Explicit title (1-200 characters after trimming).
    title: String,
    /// Markdown content, at most 100000 UTF-8 bytes. Defaults to empty.
    #[serde(default)]
    content: String,
    /// Existing destination folder ID. Omit or pass null for top level.
    folder_id: Option<String>,
}

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CreateFolderArgs {
    /// Collection ID from a recent list_notes or list_folders result.
    collection_id: String,
    /// Unique retry key (1-128 characters). Reuse with identical arguments on retry.
    request_id: String,
    /// Folder name (1-200 characters); duplicate and reserved names are rejected.
    name: String,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ListFoldersArgs {
    /// Maximum entries to return (1-200, default 50).
    limit: Option<u32>,
    /// Number of entries to skip (default 0).
    offset: Option<u32>,
}

#[derive(Debug, Default, PartialEq, Eq)]
enum FolderFilter {
    #[default]
    All,
    TopLevel,
    Folder(String),
}

impl FolderFilter {
    fn includes(&self, note: &Note) -> bool {
        match self {
            Self::All => true,
            Self::TopLevel => note.folder_id.is_none(),
            Self::Folder(folder_id) => note.folder_id.as_deref() == Some(folder_id),
        }
    }
}

fn deserialize_folder_filter<'de, D>(deserializer: D) -> Result<FolderFilter, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(match Option::<String>::deserialize(deserializer)? {
        Some(folder_id) => FolderFilter::Folder(folder_id),
        None => FolderFilter::TopLevel,
    })
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ListNotesArgs {
    /// Omit to return all notes, pass null for top-level notes, or pass a folder id.
    #[serde(default, deserialize_with = "deserialize_folder_filter")]
    #[schemars(with = "Option<String>")]
    folder_id: FolderFilter,
    /// Maximum notes to return (1-200, default 50).
    limit: Option<u32>,
    /// Number of notes to skip (default 0).
    offset: Option<u32>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SearchNotesArgs {
    /// Literal text to find in note titles or Markdown content.
    query: String,
    /// Omit to search all notes, pass null for top-level notes, or pass a folder id.
    #[serde(default, deserialize_with = "deserialize_folder_filter")]
    #[schemars(with = "Option<String>")]
    folder_id: FolderFilter,
    /// Maximum notes to return (1-200, default 50).
    limit: Option<u32>,
    /// Number of matching notes to skip (default 0).
    offset: Option<u32>,
}

#[derive(Debug, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GetNoteArgs {
    /// Stable note id returned by list_notes or search_notes.
    id: String,
    /// Character offset in the Markdown content (default 0).
    offset: Option<u32>,
    /// Maximum content characters to return (1-100000, default 20000).
    limit: Option<u32>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrashSummary {
    id: String,
    note_id: String,
    title: String,
    deleted_at: i64,
    folder_id: Option<String>,
    folder_name: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TrashPage {
    collection_name: String,
    collection_id: String,
    trash: Vec<TrashSummary>,
    next_offset: Option<u32>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct FolderSummary {
    revision: String,
    id: String,
    name: String,
    note_count: usize,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct NoteSummary {
    id: String,
    title: String,
    preview: String,
    folder_id: Option<String>,
    folder_name: Option<String>,
    updated_at: i64,
    is_pinned: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct FoldersPage {
    collection_name: String,
    collection_id: String,
    folders: Vec<FolderSummary>,
    next_offset: Option<u32>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct NotesPage {
    collection_name: String,
    collection_id: String,
    notes: Vec<NoteSummary>,
    next_offset: Option<u32>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct NoteDetail {
    revision: String,
    collection_name: String,
    collection_id: String,
    id: String,
    title: String,
    content: String,
    updated_at: i64,
    is_title_locked: bool,
    is_pinned: bool,
    folder_id: Option<String>,
    folder_name: Option<String>,
    offset: u32,
    next_offset: Option<u32>,
    total_length: u32,
    truncated: bool,
}

fn page_size(limit: Option<u32>, maximum: u32, default: u32) -> Result<u32, McpError> {
    let limit = limit.unwrap_or(default);
    if !(1..=maximum).contains(&limit) {
        return Err(McpError::invalid_params(
            format!("limit must be between 1 and {maximum}"),
            None,
        ));
    }
    Ok(limit)
}

fn preview(content: &str) -> String {
    // Trimming before flattening is equivalent because CR, LF, and space are whitespace.
    let mut characters = content.trim().chars();
    let mut preview: String = characters
        .by_ref()
        .take(PREVIEW_CHARS)
        .map(|character| match character {
            '\n' | '\r' => ' ',
            other => other,
        })
        .collect();
    if characters.next().is_some() {
        preview.push('…');
    }
    preview
}

fn next_offset(total: usize, offset: u32, limit: u32) -> Option<u32> {
    ((offset as usize).saturating_add(limit as usize) < total).then(|| offset.saturating_add(limit))
}

fn folder_names(snapshot: &Snapshot) -> HashMap<&str, &str> {
    snapshot
        .folders
        .iter()
        .map(|folder| (folder.id.as_str(), folder.name.as_str()))
        .collect()
}

fn note_summary(note: &Note, names: &HashMap<&str, &str>) -> NoteSummary {
    NoteSummary {
        id: note.id.clone(),
        title: note.title.clone(),
        preview: preview(&note.content),
        folder_id: note.folder_id.clone(),
        folder_name: note
            .folder_id
            .as_deref()
            .and_then(|id| names.get(id).copied())
            .map(str::to_owned),
        updated_at: note.updated_at,
        is_pinned: note.is_pinned,
    }
}

fn list_folders_data(snapshot: &Snapshot, limit: u32, offset: u32) -> FoldersPage {
    let total = snapshot.folders.len();
    let folders = snapshot
        .folders
        .iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|folder| FolderSummary {
            revision: snapshot
                .folder_revisions
                .get(&folder.id)
                .cloned()
                .unwrap_or_default(),
            id: folder.id.clone(),
            name: folder.name.clone(),
            note_count: snapshot
                .notes()
                .filter(|note| note.folder_id.as_deref() == Some(folder.id.as_str()))
                .count(),
        })
        .collect();
    FoldersPage {
        collection_name: snapshot.collection_name.clone(),
        collection_id: snapshot.collection_id.clone(),
        folders,
        next_offset: next_offset(total, offset, limit),
    }
}

fn list_notes_data(
    snapshot: &Snapshot,
    folder_filter: &FolderFilter,
    limit: u32,
    offset: u32,
) -> NotesPage {
    let names = folder_names(snapshot);
    let matching: Vec<_> = snapshot
        .notes()
        .filter(|note| folder_filter.includes(note))
        .collect();
    let notes = matching
        .iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|note| note_summary(note, &names))
        .collect();
    NotesPage {
        collection_name: snapshot.collection_name.clone(),
        collection_id: snapshot.collection_id.clone(),
        next_offset: next_offset(matching.len(), offset, limit),
        notes,
    }
}

fn search_notes_data(
    snapshot: &Snapshot,
    query: &str,
    folder_filter: &FolderFilter,
    limit: u32,
    offset: u32,
) -> NotesPage {
    let query = query.to_lowercase();
    let names = folder_names(snapshot);
    let matching: Vec<_> = snapshot
        .notes()
        .filter(|note| folder_filter.includes(note))
        .filter(|note| {
            note.title.to_lowercase().contains(&query)
                || note.content.to_lowercase().contains(&query)
        })
        .collect();
    let notes = matching
        .iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|note| note_summary(note, &names))
        .collect();
    NotesPage {
        collection_name: snapshot.collection_name.clone(),
        collection_id: snapshot.collection_id.clone(),
        next_offset: next_offset(matching.len(), offset, limit),
        notes,
    }
}

fn get_note_data(
    snapshot: &Snapshot,
    id: &str,
    offset: u32,
    limit: u32,
) -> Result<NoteDetail, String> {
    let entry = snapshot
        .notes
        .iter()
        .find(|entry| entry.note.id == id)
        .ok_or_else(|| format!("No note exists with id `{id}`."))?;
    let note = &entry.note;
    let total_length = u32::try_from(note.content.chars().count())
        .map_err(|_| "This note is too large to address with character offsets.".to_string())?;
    if offset > total_length {
        return Err(format!(
            "Content offset {offset} exceeds the note length of {total_length} characters."
        ));
    }
    let content: String = note
        .content
        .chars()
        .skip(offset as usize)
        .take(limit as usize)
        .collect();
    let returned = u32::try_from(content.chars().count())
        .map_err(|_| "The returned note chunk is too large.".to_string())?;
    let end = offset.saturating_add(returned);
    let truncated = end < total_length;
    let names = folder_names(snapshot);
    Ok(NoteDetail {
        revision: entry.revision.clone(),
        collection_name: snapshot.collection_name.clone(),
        collection_id: snapshot.collection_id.clone(),
        id: note.id.clone(),
        title: note.title.clone(),
        content,
        updated_at: note.updated_at,
        is_title_locked: note.is_title_locked,
        is_pinned: note.is_pinned,
        folder_id: note.folder_id.clone(),
        folder_name: note
            .folder_id
            .as_deref()
            .and_then(|folder_id| names.get(folder_id).copied())
            .map(str::to_owned),
        offset,
        next_offset: truncated.then_some(end),
        total_length,
        truncated,
    })
}

fn successful_result<T: Serialize>(value: T) -> Result<CallToolResult, McpError> {
    serde_json::to_value(value)
        .map(CallToolResult::structured)
        .map_err(|error| McpError::internal_error(error.to_string(), None))
}

fn tool_error(message: String) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(message)])
}

#[derive(Clone)]
struct ScratchpadServer {
    snapshot: SharedSnapshot,
    #[allow(dead_code)]
    tool_router: ToolRouter<Self>,
}

impl ScratchpadServer {
    fn new(snapshot: SharedSnapshot) -> Self {
        Self {
            snapshot,
            tool_router: Self::tool_router(),
        }
    }

    fn is_allowed(&self, operation: &str) -> Result<bool, McpError> {
        let permissions = self
            .snapshot
            .writes
            .permissions
            .read()
            .map_err(|e| McpError::internal_error(e.to_string(), None))?;
        Ok(permissions.contains(operation))
    }

    async fn write(
        &self,
        operation: &'static str,
        arguments: serde_json::Value,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        let writes = &self.snapshot.writes;
        let collection_id = self.with_snapshot(|s| s.collection_id.clone())?;
        let appending = operation == "append_to_note";
        if !self.is_allowed(operation)? {
            return Ok(tool_error(format!(
                "Permission for {operation} is disabled. Enable it in MCP Configuration."
            )));
        }
        if arguments["collectionId"].as_str() != Some(collection_id.as_str()) {
            return Ok(tool_error(
                "Collection changed; read the current collection before writing.".into(),
            ));
        }
        let request_id = arguments["requestId"].as_str().unwrap_or_default();
        if !valid_mcp_text(request_id, 128) {
            return Err(McpError::invalid_params(
                "requestId must contain 1-128 characters",
                None,
            ));
        }
        let deleting = operation == "delete_note" || operation == "delete_folder";
        let changing_folder = operation == "rename_folder" || operation == "delete_folder";
        let editing = appending
            || changing_folder
            || operation == "rename_note"
            || operation == "move_note"
            || deleting;
        if editing {
            let id = arguments[if changing_folder {
                "folderId"
            } else {
                "noteId"
            }]
            .as_str()
            .unwrap_or_default();
            let revision = arguments["expectedRevision"].as_str().unwrap_or_default();
            if !valid_mcp_text(id, 200)
                || trim_mcp_text(revision).is_empty()
                || revision.len() > 128
            {
                return Err(McpError::invalid_params("Editing requires an existing ID and expectedRevision from get_note or list_folders", None));
            }
        }
        if matches!(operation, "create_note" | "move_note") {
            let valid = match arguments.get("folderId") {
                None => operation == "create_note",
                Some(serde_json::Value::Null) => true,
                Some(id) => valid_mcp_text(id.as_str().unwrap_or_default(), 200),
            };
            if !valid {
                return Err(McpError::invalid_params(
                    "folderId must be an existing folder ID or null for top level",
                    None,
                ));
            }
        }
        if appending {
            let content = arguments["content"].as_str().unwrap_or_default();
            if content.is_empty() || content.len() > MAX_WRITE_CONTENT_BYTES {
                return Err(McpError::invalid_params(
                    "Appending requires 1-100000 UTF-8 bytes of content",
                    None,
                ));
            }
        } else if operation != "move_note" && !deleting {
            let field = if operation == "create_note" || operation == "rename_note" {
                "title"
            } else {
                "name"
            };
            let name = trim_mcp_text(arguments[field].as_str().unwrap_or_default());
            let valid_content = arguments.get("content").is_none_or(|value| {
                value
                    .as_str()
                    .is_some_and(|content| content.len() <= MAX_WRITE_CONTENT_BYTES)
            });
            if !valid_mcp_text(name, 200) || !valid_content {
                return Err(McpError::invalid_params("Name/title must contain 1-200 characters and content at most 100000 UTF-8 bytes", None));
            }
        }
        let app = writes
            .app
            .read()
            .map_err(|e| McpError::internal_error(e.to_string(), None))?
            .clone();
        let Some(app) = app else {
            return Ok(tool_error("The editor is unavailable".into()));
        };
        let pending_write = {
            // Recheck and dispatch while holding the same permission lock that
            // stop uses to revoke access and clear pending tickets.
            let permissions = writes
                .permissions
                .read()
                .map_err(|e| McpError::internal_error(e.to_string(), None))?;
            if cancellation.is_cancelled() || !permissions.contains(operation) {
                return Ok(tool_error(
                    "Write cancelled or permission changed before dispatch".into(),
                ));
            }
            let ticket = Uuid::new_v4().to_string();
            let (sender, receiver) = tokio::sync::oneshot::channel();
            {
                let mut pending = writes
                    .pending
                    .lock()
                    .map_err(|e| McpError::internal_error(e.to_string(), None))?;
                if pending.len() >= 32 {
                    return Ok(tool_error(
                        "Too many pending writes; retry with the same requestId".into(),
                    ));
                }
                pending.insert(ticket.clone(), sender);
            }
            let pending_write = PendingWrite {
                writes: writes.clone(),
                ticket: ticket.clone(),
                receiver,
            };
            app.emit_to(
                "main",
                "mcp-write-request",
                WriteEvent {
                    ticket,
                    operation,
                    arguments,
                },
            )
            .map_err(|e| McpError::internal_error(e.to_string(), None))?;
            pending_write
        };
        match pending_write.wait(&cancellation).await {
            Some(result) if result["ok"] == true => successful_result(result),
            Some(result) => Ok(tool_error(
                result["error"].as_str().unwrap_or("Write failed").into(),
            )),
            None => Ok(tool_error(
                "Write outcome unknown; retry with the same requestId and arguments".into(),
            )),
        }
    }

    fn with_snapshot<T>(&self, operation: impl FnOnce(&Snapshot) -> T) -> Result<T, McpError> {
        let snapshot = self.snapshot.read().map_err(|_| {
            McpError::internal_error("The Scratchpad snapshot is unavailable", None)
        })?;
        Ok(operation(&snapshot))
    }
}

#[tool_router]
impl ScratchpadServer {
    /// Append exact text to an existing note. Requires separate editing permission and a current get_note revision. On a save failure the append remains unsaved in the editor; retry identical arguments to save without appending twice.
    #[tool(annotations(
        title = "Append to note",
        read_only_hint = false,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn append_to_note(
        &self,
        Parameters(args): Parameters<AppendNoteArgs>,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        self.write(
            "append_to_note",
            serde_json::to_value(args)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?,
            cancellation,
        )
        .await
    }

    /// Create a note without changing the editor selection. Requires explicit write access.
    #[tool(annotations(
        title = "Create note",
        read_only_hint = false,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn create_note(
        &self,
        Parameters(args): Parameters<CreateNoteArgs>,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        self.write(
            "create_note",
            serde_json::to_value(args)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?,
            cancellation,
        )
        .await
    }

    /// Create a folder. Requires explicit write access. Retry using the same requestId.
    #[tool(annotations(
        title = "Create folder",
        read_only_hint = false,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn create_folder(
        &self,
        Parameters(args): Parameters<CreateFolderArgs>,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        self.write(
            "create_folder",
            serde_json::to_value(args)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?,
            cancellation,
        )
        .await
    }

    /// Rename a note and lock its title against automatic title generation. Requires a current get_note revision. Retry identical arguments after a save failure; the change may already be visible in the editor.
    #[tool(annotations(
        title = "Rename note",
        read_only_hint = false,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn rename_note(
        &self,
        Parameters(args): Parameters<RenameNoteArgs>,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        self.write(
            "rename_note",
            serde_json::to_value(args)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?,
            cancellation,
        )
        .await
    }

    /// Move a note to an existing folder or null for top level, preserving content and pin state. Requires a current get_note revision. Retry identical arguments after a save failure; the change may already be visible in the editor.
    #[tool(annotations(
        title = "Move note",
        read_only_hint = false,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn move_note(
        &self,
        Parameters(args): Parameters<MoveNoteArgs>,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        self.write(
            "move_note",
            serde_json::to_value(args)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?,
            cancellation,
        )
        .await
    }

    /// Rename an existing folder without changing its ID or note assignments. Requires its current revision from list_folders; duplicate and reserved names are rejected. Retry identical arguments after a save failure; the change may already be visible in the editor.
    #[tool(annotations(
        title = "Rename folder",
        read_only_hint = false,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn rename_folder(
        &self,
        Parameters(args): Parameters<RenameFolderArgs>,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        self.write(
            "rename_folder",
            serde_json::to_value(args)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?,
            cancellation,
        )
        .await
    }

    /// Move a note into persistent trash. Requires a current get_note revision. The user can restore it; agents cannot permanently delete trash. Retry identical arguments after a timeout or save failure.
    #[tool(annotations(
        title = "Delete note",
        read_only_hint = false,
        destructive_hint = true,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn delete_note(
        &self,
        Parameters(args): Parameters<DeleteNoteArgs>,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        self.write(
            "delete_note",
            serde_json::to_value(args)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?,
            cancellation,
        )
        .await
    }

    /// Delete an empty folder. Requires a current list_folders revision. Nonempty folders are rejected, including folders containing pinned notes. Move their notes first. Retry identical arguments after a timeout or save failure.
    #[tool(annotations(
        title = "Delete empty folder",
        read_only_hint = false,
        destructive_hint = true,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn delete_folder(
        &self,
        Parameters(args): Parameters<DeleteFolderArgs>,
        cancellation: CancellationToken,
    ) -> Result<CallToolResult, McpError> {
        self.write(
            "delete_folder",
            serde_json::to_value(args)
                .map_err(|e| McpError::internal_error(e.to_string(), None))?,
            cancellation,
        )
        .await
    }

    /// List deleted-note metadata in the current collection's trash. Content and permanent deletion are not exposed. Only the user can restore or empty trash in the UI.
    #[tool(annotations(
        title = "List trash",
        read_only_hint = true,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn list_trash(
        &self,
        Parameters(args): Parameters<ListFoldersArgs>,
    ) -> Result<CallToolResult, McpError> {
        if !self.is_allowed("list_trash")? {
            return Ok(tool_error(
                "Permission for list_trash is disabled. Enable it in MCP Configuration.".into(),
            ));
        }
        let limit = page_size(args.limit, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE)?;
        let offset = args.offset.unwrap_or(0);
        successful_result(self.with_snapshot(|snapshot| {
            TrashPage {
                collection_name: snapshot.collection_name.clone(),
                collection_id: snapshot.collection_id.clone(),
                trash: snapshot
                    .trash
                    .iter()
                    .rev()
                    .skip(offset as usize)
                    .take(limit as usize)
                    .cloned()
                    .collect(),
                next_offset: next_offset(snapshot.trash.len(), offset, limit),
            }
        })?)
    }

    /// List folders in sidebar order, including the number of assigned notes.
    #[tool(annotations(
        title = "List folders",
        read_only_hint = true,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn list_folders(
        &self,
        Parameters(args): Parameters<ListFoldersArgs>,
    ) -> Result<CallToolResult, McpError> {
        if !self.is_allowed("list_folders")? {
            return Ok(tool_error(
                "Permission for list_folders is disabled. Enable it in MCP Configuration.".into(),
            ));
        }
        let limit = page_size(args.limit, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE)?;
        let page = self.with_snapshot(|snapshot| {
            list_folders_data(snapshot, limit, args.offset.unwrap_or(0))
        })?;
        successful_result(page)
    }

    /// List note metadata and short previews in sidebar order. Use get_note for content.
    #[tool(annotations(
        title = "List notes",
        read_only_hint = true,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn list_notes(
        &self,
        Parameters(args): Parameters<ListNotesArgs>,
    ) -> Result<CallToolResult, McpError> {
        if !self.is_allowed("list_notes")? {
            return Ok(tool_error(
                "Permission for list_notes is disabled. Enable it in MCP Configuration.".into(),
            ));
        }
        let limit = page_size(args.limit, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE)?;
        let page = self.with_snapshot(|snapshot| {
            list_notes_data(snapshot, &args.folder_id, limit, args.offset.unwrap_or(0))
        })?;
        successful_result(page)
    }

    /// Search note titles and Markdown content for literal text.
    #[tool(annotations(
        title = "Search notes",
        read_only_hint = true,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn search_notes(
        &self,
        Parameters(args): Parameters<SearchNotesArgs>,
    ) -> Result<CallToolResult, McpError> {
        if !self.is_allowed("search_notes")? {
            return Ok(tool_error(
                "Permission for search_notes is disabled. Enable it in MCP Configuration.".into(),
            ));
        }
        if args.query.trim().is_empty() {
            return Err(McpError::invalid_params("query must not be empty", None));
        }
        let limit = page_size(args.limit, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE)?;
        let page = self.with_snapshot(|snapshot| {
            search_notes_data(
                snapshot,
                &args.query,
                &args.folder_id,
                limit,
                args.offset.unwrap_or(0),
            )
        })?;
        successful_result(page)
    }

    /// Read one note by id, returning a character-addressed chunk of Markdown content.
    #[tool(annotations(
        title = "Get note",
        read_only_hint = true,
        destructive_hint = false,
        idempotent_hint = true,
        open_world_hint = false
    ))]
    async fn get_note(
        &self,
        Parameters(args): Parameters<GetNoteArgs>,
    ) -> Result<CallToolResult, McpError> {
        if !self.is_allowed("get_note")? {
            return Ok(tool_error(
                "Permission for get_note is disabled. Enable it in MCP Configuration.".into(),
            ));
        }
        if args.id.trim().is_empty() {
            return Err(McpError::invalid_params("id must not be empty", None));
        }
        let limit = page_size(args.limit, MAX_CONTENT_CHARS, DEFAULT_CONTENT_CHARS)?;
        let note = self.with_snapshot(|snapshot| {
            get_note_data(snapshot, &args.id, args.offset.unwrap_or(0), limit)
        })?;
        match note {
            Ok(note) => successful_result(note),
            Err(error) => Ok(tool_error(error)),
        }
    }
}

#[tool_handler]
impl ServerHandler for ScratchpadServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("scratchpad-mcp", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Access to the collection currently open in Scratchpad, including unsaved edits. Each function requires its permission enabled in MCP Configuration. All read functions start enabled; all write functions start disabled. delete_note moves a note to persistent trash and requires expectedRevision from get_note. delete_folder requires expectedRevision from list_folders and rejects nonempty folders. list_trash lists recovery metadata; only the user can restore or empty trash through the UI. rename_note and move_note require expectedRevision from get_note. rename_folder requires expectedRevision from list_folders. All edits preserve content except append_to_note, which requires the expectedRevision from get_note, appends exact text, and never adds separators. A revision conflict requires rereading; a save failure requires retrying identical arguments because the change may already be in the editor. Get collectionId from a read result and supply a unique requestId for each write; reuse identical arguments on retries. Retry keys last for this collection session; a switch or app restart invalidates collectionId. Results are paginated; follow nextOffset until it is null. get_note offsets count Unicode characters, not bytes.",
            )
    }

    fn accepted_subscription_filter(
        &self,
        requested: &SubscriptionFilter,
    ) -> Option<SubscriptionFilter> {
        // Some clients establish a modern notification stream even when the
        // server advertises no list-change capabilities. Acknowledge the
        // supported intersection (currently empty) so tool discovery remains
        // usable without claiming that Scratchpad emits change notifications.
        Some(requested.supported_by(&self.get_info().capabilities))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, BufReader};

    fn snapshot() -> Snapshot {
        Snapshot {
            collection_name: "Project notes".into(),
            collection_id: "test-collection".into(),
            folder_revisions: Arc::new(HashMap::from([("work".into(), "revision-work".into())])),
            trash: Arc::default(),
            folders: Arc::from([Folder {
                id: "work".into(),
                name: "Work".into(),
            }]),
            notes: vec![
                Arc::new(SnapshotNote {
                    note: Note {
                        id: "one".into(),
                        title: "First".into(),
                        content: "Live unsaved body with café".into(),
                        updated_at: 20,
                        is_title_locked: true,
                        is_pinned: true,
                        folder_id: Some("work".into()),
                    },
                    revision: "revision-one".into(),
                }),
                Arc::new(SnapshotNote {
                    note: Note {
                        id: "two".into(),
                        title: "Second".into(),
                        content: "Other body".into(),
                        updated_at: 10,
                        is_title_locked: false,
                        is_pinned: false,
                        folder_id: None,
                    },
                    revision: String::new(),
                }),
            ],
        }
    }

    fn shared_snapshot(data: Snapshot) -> SharedSnapshot {
        let shared = Arc::new(SnapshotStore::default());
        shared.replace(data).unwrap();
        shared
    }

    #[tokio::test]
    async fn function_permissions_are_independent_and_reads_can_be_revoked() {
        let snapshot = shared_snapshot(snapshot());
        let server = ScratchpadServer::new(snapshot.clone());
        assert!(server.is_allowed("get_note").unwrap());
        assert!(!server.is_allowed("create_note").unwrap());
        assert!(permission_set(vec!["unknown".into()]).is_err());
        *snapshot.writes.permissions.write().unwrap() =
            permission_set(vec!["create_note".into()]).unwrap();
        assert!(server.is_allowed("create_note").unwrap());
        assert!(!server.is_allowed("create_folder").unwrap());
        assert!(!server.is_allowed("append_to_note").unwrap());
        assert!(server
            .list_folders(Parameters(ListFoldersArgs {
                limit: None,
                offset: None
            }))
            .await
            .unwrap()
            .is_error
            .unwrap());
        assert!(server
            .list_notes(Parameters(ListNotesArgs {
                folder_id: FolderFilter::All,
                limit: None,
                offset: None
            }))
            .await
            .unwrap()
            .is_error
            .unwrap());
        assert!(server
            .search_notes(Parameters(SearchNotesArgs {
                query: "café".into(),
                folder_id: FolderFilter::All,
                limit: None,
                offset: None
            }))
            .await
            .unwrap()
            .is_error
            .unwrap());
        assert!(server
            .get_note(Parameters(GetNoteArgs {
                id: "one".into(),
                offset: None,
                limit: None
            }))
            .await
            .unwrap()
            .is_error
            .unwrap());
    }

    #[tokio::test]
    async fn trash_listing_is_paginated_metadata_only_and_permission_gated() {
        let mut data = snapshot();
        data.trash = (0..3)
            .map(|index| TrashSummary {
                id: format!("trash-{index}"),
                note_id: format!("note-{index}"),
                title: format!("Deleted {index}"),
                deleted_at: index,
                folder_id: Some("old-folder".into()),
                folder_name: Some("Old folder".into()),
            })
            .collect();
        let shared = shared_snapshot(data);
        let server = ScratchpadServer::new(shared.clone());
        let first = server
            .list_trash(Parameters(ListFoldersArgs {
                limit: Some(2),
                offset: None,
            }))
            .await
            .unwrap();
        let value = serde_json::to_value(first).unwrap();
        let page = &value["structuredContent"];
        assert_eq!(page["collectionId"], "test-collection");
        assert_eq!(page["trash"][0]["id"], "trash-2");
        assert_eq!(page["nextOffset"], 2);
        assert!(page["trash"][0].get("content").is_none());
        assert!(page["trash"][0].get("note").is_none());
        let last = server
            .list_trash(Parameters(ListFoldersArgs {
                limit: Some(2),
                offset: Some(2),
            }))
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(last).unwrap()["structuredContent"]["trash"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        shared
            .writes
            .permissions
            .write()
            .unwrap()
            .remove("list_trash");
        assert!(server
            .list_trash(Parameters(ListFoldersArgs {
                limit: None,
                offset: None
            }))
            .await
            .unwrap()
            .is_error
            .unwrap());
        for forbidden in ["empty_trash", "purge_trash", "restore_note"] {
            assert!(permission_set(vec![forbidden.into()]).is_err());
        }
        for operation in ["delete_note", "delete_folder"] {
            assert!(!server.is_allowed(operation).unwrap());
        }
    }

    #[test]
    fn move_requires_an_explicit_nullable_destination() {
        let mut args = serde_json::json!({"collectionId":"test-collection", "requestId":"move", "noteId":"one", "expectedRevision":"revision-one"});
        assert!(serde_json::from_value::<MoveNoteArgs>(args.clone()).is_err());
        args["folderId"] = serde_json::Value::Null;
        assert!(serde_json::from_value::<MoveNoteArgs>(args.clone())
            .unwrap()
            .folder_id
            .is_none());
        args["folderId"] = serde_json::json!("work");
        assert_eq!(
            serde_json::from_value::<MoveNoteArgs>(args)
                .unwrap()
                .folder_id
                .as_deref(),
            Some("work")
        );
        let schema = serde_json::to_value(schemars::schema_for!(MoveNoteArgs)).unwrap();
        assert_eq!(
            schema["properties"]["folderId"]["type"],
            serde_json::json!(["string", "null"])
        );
        assert!(schema["required"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("folderId")));
    }

    #[tokio::test]
    async fn organization_tools_enforce_independent_permissions_and_validate_inputs() {
        let snapshot = shared_snapshot(snapshot());
        let server = ScratchpadServer::new(snapshot.clone());
        let cancellation = CancellationToken::new();
        for (operation, args) in [
            (
                "rename_note",
                serde_json::json!({"collectionId":"test-collection", "requestId":"rename-note", "noteId":"one", "expectedRevision":"revision-one", "title":"New title"}),
            ),
            (
                "move_note",
                serde_json::json!({"collectionId":"test-collection", "requestId":"move", "noteId":"one", "expectedRevision":"revision-one", "folderId":null}),
            ),
            (
                "rename_folder",
                serde_json::json!({"collectionId":"test-collection", "requestId":"rename-folder", "folderId":"work", "expectedRevision":"revision-work", "name":"Projects"}),
            ),
        ] {
            assert!(server
                .write(operation, args.clone(), cancellation.clone())
                .await
                .unwrap()
                .is_error
                .unwrap());
            *snapshot.writes.permissions.write().unwrap() =
                permission_set(vec![operation.into()]).unwrap();
            for other in WRITE_TOOLS {
                assert_eq!(server.is_allowed(other).unwrap(), other == operation);
            }
            let mut invalid = args.clone();
            invalid["expectedRevision"] = serde_json::json!("");
            assert!(server
                .write(operation, invalid, cancellation.clone())
                .await
                .is_err());
            let mut invalid = args.clone();
            invalid[match operation {
                "rename_note" => "title",
                "move_note" => "folderId",
                _ => "name",
            }] = serde_json::json!(" ");
            assert!(server
                .write(operation, invalid, cancellation.clone())
                .await
                .is_err());
            // Valid arguments reach the editor boundary, rather than a validation error.
            let result = server
                .write(operation, args, cancellation.clone())
                .await
                .unwrap();
            assert!(serde_json::to_string(&result)
                .unwrap()
                .contains("editor is unavailable"));
            snapshot.writes.permissions.write().unwrap().clear();
        }
    }

    #[tokio::test]
    async fn write_validation_matches_editor_character_and_byte_limits() {
        let shared = shared_snapshot(snapshot());
        shared
            .writes
            .permissions
            .write()
            .unwrap()
            .extend(["create_note".into(), "move_note".into()]);
        let server = ScratchpadServer::new(shared);
        let cancellation = CancellationToken::new();
        let folder_id = "📝".repeat(200);
        let title = "📝".repeat(200);
        let request_id = "é".repeat(128);
        let create = serde_json::json!({
            "collectionId": "test-collection", "requestId": request_id,
            "title": format!("\u{feff}{title}\u{2003}"), "folderId": folder_id
        });
        let mut omitted = create.clone();
        omitted.as_object_mut().unwrap().remove("folderId");
        let mut top_level = create.clone();
        top_level["folderId"] = serde_json::Value::Null;
        for args in [create.clone(), omitted, top_level] {
            let result = server
                .write("create_note", args, cancellation.clone())
                .await
                .unwrap();
            assert!(serde_json::to_string(&result)
                .unwrap()
                .contains("editor is unavailable"));
        }
        for (field, value) in [
            ("requestId", serde_json::json!(format!(" {request_id}"))),
            ("title", serde_json::json!(format!("{title}x"))),
            ("title", serde_json::json!("\u{feff}")),
            ("folderId", serde_json::json!(format!(" {folder_id}"))),
            ("folderId", serde_json::json!(" ")),
            ("folderId", serde_json::json!(5)),
            ("content", serde_json::Value::Null),
        ] {
            let mut args = create.clone();
            args[field] = value;
            assert!(server
                .write("create_note", args, cancellation.clone())
                .await
                .is_err());
        }

        let mut moving = serde_json::json!({
            "collectionId": "test-collection", "requestId": "move",
            "noteId": "one", "expectedRevision": "é".repeat(64), "folderId": null
        });
        let valid = server
            .write("move_note", moving.clone(), cancellation.clone())
            .await
            .unwrap();
        assert!(serde_json::to_string(&valid)
            .unwrap()
            .contains("editor is unavailable"));
        for revision in ["é".repeat(65), format!(" {}", "x".repeat(128))] {
            moving["expectedRevision"] = serde_json::json!(revision);
            let error = server
                .write("move_note", moving.clone(), cancellation.clone())
                .await
                .unwrap_err();
            assert!(error.message.contains("Editing requires"));
        }
    }

    #[tokio::test]
    async fn cancelled_write_releases_its_pending_ticket() {
        let writes = Arc::new(WriteBridge::default());
        let (sender, receiver) = tokio::sync::oneshot::channel();
        writes
            .pending
            .lock()
            .unwrap()
            .insert("write".into(), sender);
        let pending = PendingWrite {
            writes: writes.clone(),
            ticket: "write".into(),
            receiver,
        };
        let cancellation = CancellationToken::new();
        let (result, ()) = tokio::time::timeout(CONNECTION_TIMEOUT, async {
            tokio::join!(pending.wait(&cancellation), async {
                tokio::task::yield_now().await;
                cancellation.cancel();
            })
        })
        .await
        .unwrap();

        assert!(result.is_none());
        assert!(writes.pending.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn stopping_revokes_permissions_and_releases_pending_writes() {
        let state = McpState::default();
        let writes = state.snapshot.writes.clone();
        let (sender, mut receiver) = tokio::sync::oneshot::channel();
        writes
            .pending
            .lock()
            .unwrap()
            .insert("write".into(), sender);
        let cancellation = CancellationToken::new();
        let stop_requested = cancellation.clone();
        let task = tokio::spawn(async move { stop_requested.cancelled().await });
        *state.running.lock().await = Some(RunningServer {
            cancellation: cancellation.clone(),
            task,
            connection: McpConnectionInfo {
                command: "scratchpad".into(),
                args: vec!["--mcp-stdio".into()],
            },
        });

        state.stop().await.unwrap();
        assert!(cancellation.is_cancelled());
        assert!(state.running.lock().await.is_none());
        assert!(writes.permissions.read().unwrap().is_empty());
        assert!(writes.pending.lock().unwrap().is_empty());
        assert_eq!(
            receiver.try_recv().unwrap_err(),
            tokio::sync::oneshot::error::TryRecvError::Closed
        );
    }

    #[test]
    fn lists_and_searches_the_live_snapshot_in_sidebar_order() {
        let snapshot = snapshot();
        let folders = list_folders_data(&snapshot, 50, 0);
        assert_eq!(folders.collection_name, "Project notes");
        assert_eq!(folders.folders[0].note_count, 1);
        assert_eq!(folders.folders[0].revision, "revision-work");

        let page = list_notes_data(&snapshot, &FolderFilter::All, 1, 0);
        assert_eq!(page.notes[0].id, "one");
        assert_eq!(page.next_offset, Some(1));

        let search = search_notes_data(&snapshot, "CAFÉ", &FolderFilter::All, 50, 0);
        assert_eq!(search.notes.len(), 1);
        assert_eq!(search.notes[0].id, "one");
    }

    #[test]
    fn readers_can_keep_a_consistent_snapshot_while_the_editor_publishes() {
        let shared = shared_snapshot(snapshot());
        let server = ScratchpadServer::new(shared.clone());
        shared
            .writes
            .permissions
            .write()
            .unwrap()
            .insert("append_to_note".into());

        server
            .with_snapshot(|original| {
                assert!(
                    shared.current.try_write().is_ok(),
                    "reader holds the store lock"
                );
                let mut edited = original.notes[0].note.clone();
                edited.content = "New unsaved body".into();
                shared
                    .update_note(
                        edited.clone(),
                        "revision-new".into(),
                        &original.collection_id,
                    )
                    .unwrap();

                let latest = shared.read().unwrap();
                let read = get_note_data(&latest, "one", 0, 100).unwrap();
                assert_eq!(read.content, "New unsaved body");
                assert_eq!(read.revision, "revision-new");
                assert!(Arc::ptr_eq(&original.notes[1], &latest.notes[1]));
                assert!(Arc::ptr_eq(&original.folders, &latest.folders));
                assert!(
                    search_notes_data(&latest, "café", &FolderFilter::All, 50, 0)
                        .notes
                        .is_empty()
                );

                let mut replacement = snapshot();
                replacement.collection_id = "replacement".into();
                shared.replace(replacement).unwrap();
                assert_eq!(shared.read().unwrap().collection_id, "replacement");
                assert_eq!(
                    shared.update_note(edited, "stale".into(), &original.collection_id),
                    Err("Collection changed".into())
                );
                assert!(server.is_allowed("append_to_note").unwrap());

                let search = search_notes_data(original, "café", &FolderFilter::All, 50, 0);
                assert_eq!(search.collection_id, "test-collection");
                assert_eq!(search.notes[0].id, "one");
                let read = get_note_data(original, "one", 0, 100).unwrap();
                assert_eq!(read.content, "Live unsaved body with café");
                assert_eq!(read.revision, "revision-one");
            })
            .unwrap();
    }

    #[test]
    fn preview_preserves_whitespace_and_unicode_truncation() {
        assert_eq!(preview(" \r\n\t\u{2003}"), "");
        assert_eq!(
            preview("\u{2003}café\r\n日本\t語\n🙂\u{a0}"),
            "café  日本\t語 🙂"
        );

        let exact = "🙂".repeat(PREVIEW_CHARS);
        assert_eq!(preview(&format!("\n{exact}\r\n\u{2003}")), exact);

        let before_break = "é".repeat(PREVIEW_CHARS - 1);
        let body = "rest of the note\n".repeat(10_000);
        assert_eq!(
            preview(&format!("\t{before_break}\r\n{body}")),
            format!("{before_break} …")
        );
    }

    #[test]
    fn list_and_search_folder_filters_distinguish_omitted_null_and_id() {
        let all = serde_json::from_value::<ListNotesArgs>(serde_json::json!({})).unwrap();
        assert_eq!(all.folder_id, FolderFilter::All);
        let top_level =
            serde_json::from_value::<ListNotesArgs>(serde_json::json!({"folderId": null})).unwrap();
        assert_eq!(top_level.folder_id, FolderFilter::TopLevel);
        let folder = serde_json::from_value::<SearchNotesArgs>(
            serde_json::json!({"query": "body", "folderId": "work"}),
        )
        .unwrap();
        assert_eq!(folder.folder_id, FolderFilter::Folder("work".into()));
        assert!(
            serde_json::from_value::<ListNotesArgs>(serde_json::json!({"folderId": 42})).is_err()
        );

        let snapshot = snapshot();
        let top_level = list_notes_data(&snapshot, &FolderFilter::TopLevel, 50, 0);
        assert_eq!(
            top_level
                .notes
                .iter()
                .map(|note| note.id.as_str())
                .collect::<Vec<_>>(),
            ["two"]
        );
        let folder = search_notes_data(
            &snapshot,
            "body",
            &FolderFilter::Folder("work".into()),
            50,
            0,
        );
        assert_eq!(
            folder
                .notes
                .iter()
                .map(|note| note.id.as_str())
                .collect::<Vec<_>>(),
            ["one"]
        );

        for schema in [
            schemars::schema_for!(ListNotesArgs),
            schemars::schema_for!(SearchNotesArgs),
        ] {
            let schema = serde_json::to_value(schema).unwrap();
            assert_eq!(
                schema["properties"]["folderId"]["type"],
                serde_json::json!(["string", "null"])
            );
            assert!(!schema["required"]
                .as_array()
                .is_some_and(|required| required.contains(&serde_json::json!("folderId"))));
        }
    }

    #[test]
    fn accept_errors_retry_unless_the_listener_is_unusable() {
        for kind in [
            std::io::ErrorKind::ConnectionAborted,
            std::io::ErrorKind::Other,
            std::io::ErrorKind::PermissionDenied,
        ] {
            assert!(should_retry_accept(&std::io::Error::from(kind)));
        }
        for kind in [
            std::io::ErrorKind::InvalidInput,
            std::io::ErrorKind::NotConnected,
            std::io::ErrorKind::Unsupported,
        ] {
            assert!(!should_retry_accept(&std::io::Error::from(kind)));
        }
    }

    #[test]
    fn reads_unicode_content_by_character_offset() {
        let snapshot = snapshot();
        let note = get_note_data(&snapshot, "one", 23, 4).expect("note should be readable");
        assert_eq!(note.content, "café");
        assert_eq!(note.total_length, 27);
        assert!(!note.truncated);
    }

    #[tokio::test]
    async fn local_channel_rejects_invalid_authentication() {
        let (address, _, cancellation, task) = start_test_server().await;
        assert!(connect_to_editor(address, &[2; 32]).await.is_err());
        let connection = connect_to_editor(address, &TEST_SECRET).await;
        assert!(connection.is_ok());
        cancellation.cancel();
        task.await.unwrap();
    }

    #[tokio::test]
    async fn authenticated_connections_reuse_handshake_capacity_and_release_session_slots() {
        let capacity = ConnectionCapacity::new(1, 2);
        let sessions = capacity.sessions.clone();
        let (address, _, cancellation, task) = start_test_server_with_capacity(capacity).await;
        let (first, second) = tokio::join!(
            connect_to_editor(address, &TEST_SECRET),
            connect_to_editor(address, &TEST_SECRET)
        );
        let mut first = BufReader::new(first.unwrap());
        let second = second.unwrap();
        assert_eq!(sessions.available_permits(), 0);

        let refused = connect_to_editor(address, &TEST_SECRET).await.unwrap_err();
        assert!(refused.starts_with("Cannot connect to Scratchpad"));
        send_json(
            &mut first,
            serde_json::json!({"jsonrpc":"2.0", "id":1, "method":"ping"}),
        )
        .await;
        assert_eq!(
            receive_json(&mut first).await["result"],
            serde_json::json!({})
        );

        drop(second);
        let released = tokio::time::timeout(CONNECTION_TIMEOUT, sessions.acquire())
            .await
            .unwrap()
            .unwrap();
        drop(released);
        let _replacement = connect_to_editor(address, &TEST_SECRET).await.unwrap();
        assert_eq!(sessions.available_permits(), 0);

        cancellation.cancel();
        task.await.unwrap();
        assert_eq!(sessions.available_permits(), 2);
    }

    #[tokio::test]
    async fn request_limit_applies_per_line_and_discards_incomplete_input() {
        let (address, _, cancellation, server) = start_test_server().await;
        let stream = connect_to_editor(address, &TEST_SECRET).await.unwrap();
        let mut client = BufReader::new(stream);

        for (id, size) in [
            (1, MAX_REQUEST_BYTES),
            (2, MAX_REQUEST_BYTES + 1),
            (3, MAX_REQUEST_BYTES),
        ] {
            let mut line = format!(r#"{{"jsonrpc":"2.0","id":{id},"method":"ping"}}"#).into_bytes();
            line.resize(size, b' ');
            line.push(b'\n');
            client.write_all(&line).await.unwrap();
            let reply = receive_json(&mut client).await;
            assert_eq!(reply["id"], id);
            if size > MAX_REQUEST_BYTES {
                assert_eq!(reply["error"]["code"], -32600);
            } else {
                assert_eq!(reply["result"], serde_json::json!({}));
            }
        }

        client
            .write_all(br#"{"jsonrpc":"2.0","id":4,"method":"ping"}"#)
            .await
            .unwrap();
        client.shutdown().await.unwrap();
        let mut trailing = Vec::new();
        tokio::time::timeout(CONNECTION_TIMEOUT, client.read_to_end(&mut trailing))
            .await
            .unwrap()
            .unwrap();
        assert!(trailing.is_empty());

        cancellation.cancel();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn stdio_relay_discovers_tools_reads_live_edits_and_stops_with_editor() {
        let (address, snapshot, cancellation, server) = start_test_server().await;
        let stream = connect_to_editor(address, &TEST_SECRET).await.unwrap();
        let (client, child) = tokio::io::duplex(64 * 1024);
        let (input, output) = tokio::io::split(child);
        let bridge = tokio::spawn(relay_stdio(stream, input, output));
        let mut client = BufReader::new(client);
        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc":"2.0", "id":1, "method":"initialize",
                "params": {"protocolVersion":"2025-06-18", "capabilities":{},
                    "clientInfo":{"name":"stdio-test","version":"1"}}
            }),
        )
        .await;
        let initialized = receive_json(&mut client).await;
        assert_eq!(
            initialized["result"]["serverInfo"]["name"],
            "scratchpad-mcp"
        );
        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc":"2.0", "method":"notifications/initialized"
            }),
        )
        .await;
        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc":"2.0", "id":2, "method":"tools/list"
            }),
        )
        .await;
        let tools = receive_json(&mut client).await;
        let tools = tools["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 13);
        for forbidden in ["empty_trash", "purge_trash", "restore_note"] {
            assert!(!tools.iter().any(|tool| tool["name"] == forbidden));
        }
        let move_schema = &tools
            .iter()
            .find(|tool| tool["name"] == "move_note")
            .unwrap()["inputSchema"];
        assert_eq!(
            move_schema["properties"]["folderId"]["type"],
            serde_json::json!(["string", "null"])
        );
        assert!(move_schema["required"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("folderId")));
        for tool in tools {
            assert_eq!(
                tool["annotations"]["readOnlyHint"],
                !WRITE_TOOLS.contains(&tool["name"].as_str().unwrap())
            );
        }
        for (id, method, arguments, field) in [
            (3, "list_folders", serde_json::json!({}), "folders"),
            (4, "list_notes", serde_json::json!({}), "notes"),
            (
                5,
                "search_notes",
                serde_json::json!({"query":"café"}),
                "notes",
            ),
        ] {
            send_json(
                &mut client,
                serde_json::json!({
                    "jsonrpc":"2.0", "id":id, "method":"tools/call",
                    "params":{"name":method, "arguments":arguments}
                }),
            )
            .await;
            let result = receive_json(&mut client).await;
            assert!(!result["result"]["structuredContent"][field]
                .as_array()
                .unwrap()
                .is_empty());
        }
        let mut edited = snapshot.read().unwrap().notes[0].note.clone();
        edited.content = "Live café 📝 edit".into();
        snapshot
            .update_note(edited, "revision-live".into(), "test-collection")
            .unwrap();
        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc":"2.0", "id":6, "method":"tools/call",
                "params":{"name":"get_note", "arguments":{"id":"one"}}
            }),
        )
        .await;
        let note = receive_json(&mut client).await;
        assert_eq!(
            note["result"]["structuredContent"]["content"],
            "Live café 📝 edit"
        );

        assert_eq!(
            note["result"]["structuredContent"]["collectionId"],
            "test-collection"
        );
        // Creation is advertised but must fail closed until the app grants it.
        for (id, name, arguments) in [
            (
                7,
                "create_note",
                serde_json::json!({"collectionId":"test-collection", "requestId":"n1", "title":"New"}),
            ),
            (
                8,
                "create_folder",
                serde_json::json!({"collectionId":"test-collection", "requestId":"f1", "name":"New"}),
            ),
        ] {
            send_json(
                &mut client,
                serde_json::json!({
                    "jsonrpc":"2.0", "id":id, "method":"tools/call",
                    "params":{"name":name,"arguments":arguments}
                }),
            )
            .await;
            let result = receive_json(&mut client).await;
            assert_eq!(result["result"]["isError"], true);
            assert!(result["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("disabled"));
        }
        snapshot
            .writes
            .permissions
            .write()
            .unwrap()
            .extend(WRITE_TOOLS[..2].iter().map(|s| s.to_string()));
        send_json(&mut client, serde_json::json!({
            "jsonrpc":"2.0", "id":9, "method":"tools/call",
            "params":{"name":"create_note","arguments":{"collectionId":"stale","requestId":"n1","title":"New"}}
        })).await;
        let stale = receive_json(&mut client).await;
        assert_eq!(stale["result"]["isError"], true);
        assert!(stale["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Collection changed"));
        send_json(&mut client, serde_json::json!({
            "jsonrpc":"2.0", "id":10, "method":"tools/call",
            "params":{"name":"create_note","arguments":{"collectionId":"test-collection","requestId":"","title":"New"}}
        })).await;
        assert!(receive_json(&mut client).await["error"].is_object());
        assert_eq!(snapshot.read().unwrap().notes.len(), 2);

        assert_eq!(
            note["result"]["structuredContent"]["revision"],
            "revision-live"
        );
        // Creation permission alone must not authorize modification of a note.
        send_json(&mut client, serde_json::json!({
            "jsonrpc":"2.0", "id":11, "method":"tools/call",
            "params":{"name":"append_to_note","arguments":{"collectionId":"test-collection","requestId":"a1","noteId":"one","expectedRevision":"revision-live","content":" appended"}}
        })).await;
        let denied = receive_json(&mut client).await;
        assert_eq!(denied["result"]["isError"], true);
        assert!(denied["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("disabled"));
        snapshot
            .writes
            .permissions
            .write()
            .unwrap()
            .insert("append_to_note".into());
        send_json(&mut client, serde_json::json!({
            "jsonrpc":"2.0", "id":12, "method":"tools/call",
            "params":{"name":"append_to_note","arguments":{"collectionId":"test-collection","requestId":"a1","noteId":"one","expectedRevision":"","content":" appended"}}
        })).await;
        assert!(receive_json(&mut client).await["error"].is_object());
        assert_eq!(
            snapshot.read().unwrap().notes[0].note.content,
            "Live café 📝 edit"
        );

        // A second client does not steal the first client's session.
        let second = connect_to_editor(address, &TEST_SECRET).await.unwrap();
        drop(second);
        cancellation.cancel();
        server.await.unwrap();
        tokio::time::timeout(CONNECTION_TIMEOUT, bridge)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(connect_to_editor(address, &TEST_SECRET).await.is_err());
    }

    #[tokio::test]
    async fn stdio_relay_exits_on_client_eof() {
        let (address, _, cancellation, server) = start_test_server().await;
        let stream = connect_to_editor(address, &TEST_SECRET).await.unwrap();
        tokio::time::timeout(
            CONNECTION_TIMEOUT,
            relay_stdio(stream, tokio::io::empty(), tokio::io::sink()),
        )
        .await
        .unwrap()
        .unwrap();
        cancellation.cancel();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn stdio_relay_drains_final_reply_after_client_eof() {
        let (address, _, cancellation, server) = start_test_server().await;
        let stream = connect_to_editor(address, &TEST_SECRET).await.unwrap();
        let request = serde_json::json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/list",
            "params": {"_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {"name": "stdio-test", "version": "1"},
                "io.modelcontextprotocol/clientCapabilities": {}
            }}
        });
        let input = format!("{request}\n");
        let mut output = Vec::new();
        tokio::time::timeout(
            CONNECTION_TIMEOUT,
            relay_stdio(stream, input.as_bytes(), &mut output),
        )
        .await
        .unwrap()
        .unwrap();

        let reply: serde_json::Value = serde_json::from_slice(&output)
            .expect("the last request should receive a complete reply");
        assert_eq!(reply["id"], 1);
        assert_eq!(reply["result"]["tools"].as_array().unwrap().len(), 13);
        cancellation.cancel();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn discovery_allows_legacy_initialization_on_the_same_connection() {
        let (address, _, cancellation, server) = start_test_server().await;
        let stream = connect_to_editor(address, &TEST_SECRET).await.unwrap();
        let mut client = BufReader::new(stream);

        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc": "2.0", "id": 1, "method": "server/discover",
                "params": {"_meta": {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientInfo": {"name": "fallback-test", "version": "1"},
                    "io.modelcontextprotocol/clientCapabilities": {}
                }}
            }),
        )
        .await;
        let discovery = receive_json(&mut client).await;
        assert_eq!(discovery["id"], 1);
        assert!(discovery["result"]["supportedVersions"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("2025-06-18")));

        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc": "2.0", "id": 2, "method": "initialize",
                "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                    "clientInfo": {"name": "fallback-test", "version": "1"}}
            }),
        )
        .await;
        let initialized = receive_json(&mut client).await;
        assert_eq!(initialized["id"], 2);
        assert_eq!(
            initialized["result"]["protocolVersion"], "2025-06-18",
            "{initialized}"
        );

        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc": "2.0", "method": "notifications/initialized"
            }),
        )
        .await;
        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc": "2.0", "id": 3, "method": "tools/list"
            }),
        )
        .await;
        let tools = receive_json(&mut client).await;
        assert_eq!(tools["id"], 3);
        assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 13);

        cancellation.cancel();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn modern_notification_listener_is_acknowledged_over_stdio() {
        let (address, _, cancellation, server) = start_test_server().await;
        let stream = connect_to_editor(address, &TEST_SECRET).await.unwrap();
        let mut client = BufReader::new(stream);
        send_json(&mut client, serde_json::json!({
            "jsonrpc":"2.0", "id":"listen-test", "method":"subscriptions/listen",
            "params":{
                "_meta":{
                    "io.modelcontextprotocol/protocolVersion":"2026-07-28",
                    "io.modelcontextprotocol/clientInfo":{"name":"scratchpad-test","version":"1"},
                    "io.modelcontextprotocol/clientCapabilities":{}
                },
                "notifications":{"toolsListChanged":true}
            }
        })).await;
        let acknowledgment = receive_json(&mut client).await;
        assert_eq!(
            acknowledgment["method"],
            "notifications/subscriptions/acknowledged"
        );
        assert!(!acknowledgment
            .to_string()
            .contains("toolsListChanged\":true"));
        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc":"2.0", "id":2, "method":"tools/list"
            }),
        )
        .await;
        assert!(receive_json(&mut client).await["error"].is_object());
        send_json(
            &mut client,
            serde_json::json!({
                "jsonrpc":"2.0", "id":3, "method":"tools/list",
                "params":{"_meta":{
                    "io.modelcontextprotocol/protocolVersion":"2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities":{}
                }}
            }),
        )
        .await;
        let tools = receive_json(&mut client).await;
        assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 13);
        cancellation.cancel();
        server.await.unwrap();
    }

    const TEST_SECRET: Secret = [1; 32];

    async fn start_test_server() -> (
        std::net::SocketAddr,
        SharedSnapshot,
        CancellationToken,
        JoinHandle<()>,
    ) {
        start_test_server_with_capacity(ConnectionCapacity::new(
            MAX_PENDING_HANDSHAKES,
            MAX_AUTHENTICATED_SESSIONS,
        ))
        .await
    }

    async fn start_test_server_with_capacity(
        capacity: ConnectionCapacity,
    ) -> (
        std::net::SocketAddr,
        SharedSnapshot,
        CancellationToken,
        JoinHandle<()>,
    ) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let snapshot = shared_snapshot(snapshot());
        let cancellation = CancellationToken::new();
        let task = tokio::spawn(serve_local_connections(
            listener,
            snapshot.clone(),
            TEST_SECRET,
            cancellation.clone(),
            capacity,
        ));
        (address, snapshot, cancellation, task)
    }

    async fn send_json(stream: &mut (impl AsyncWrite + Unpin), value: serde_json::Value) {
        let mut bytes = serde_json::to_vec(&value).unwrap();
        bytes.push(b'\n');
        stream.write_all(&bytes).await.unwrap();
        stream.flush().await.unwrap();
    }

    async fn receive_json(
        stream: &mut (impl tokio::io::AsyncBufRead + Unpin),
    ) -> serde_json::Value {
        let mut line = String::new();
        tokio::time::timeout(CONNECTION_TIMEOUT, stream.read_line(&mut line))
            .await
            .unwrap()
            .unwrap();
        serde_json::from_str(&line).unwrap()
    }

    #[test]
    fn mcp_secret_path_uses_the_supplied_identifier() {
        let identifier = "io.github.crims0n.scratchpad.beta";
        assert_eq!(
            mcp_secret_path(identifier).unwrap(),
            dirs::config_dir()
                .unwrap()
                .join(identifier)
                .join(SECRET_FILE_NAME)
        );
    }
}
