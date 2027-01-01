// SPDX-License-Identifier: GPL-3.0-or-later

use rmcp::ErrorData as McpError;
use serde::Serialize;

use super::trim_mcp_text;

const MAX_WRITE_CONTENT_BYTES: usize = 100_000;

#[derive(Debug, Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct AppendNoteArgs {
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
pub(super) struct RenameNoteArgs {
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
pub(super) struct MoveNoteArgs {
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
pub(super) struct RenameFolderArgs {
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
pub(super) struct DeleteNoteArgs {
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
pub(super) struct DeleteFolderArgs {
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
pub(super) struct CreateNoteArgs {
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
pub(super) struct CreateFolderArgs {
    /// Collection ID from a recent list_notes or list_folders result.
    collection_id: String,
    /// Unique retry key (1-128 characters). Reuse with identical arguments on retry.
    request_id: String,
    /// Folder name (1-200 characters); duplicate and reserved names are rejected.
    name: String,
}

// The editor receives the operation separately, so only the original tool
// arguments belong in the event's `arguments` field.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(super) enum WriteRequest {
    CreateNote(CreateNoteArgs),
    CreateFolder(CreateFolderArgs),
    AppendToNote(AppendNoteArgs),
    RenameNote(RenameNoteArgs),
    MoveNote(MoveNoteArgs),
    RenameFolder(RenameFolderArgs),
    DeleteNote(DeleteNoteArgs),
    DeleteFolder(DeleteFolderArgs),
}

impl WriteRequest {
    // Check access to the operation and collection before validating the payload.
    pub(super) fn target(&self) -> (&'static str, &str) {
        match self {
            Self::CreateNote(a) => ("create_note", &a.collection_id),
            Self::CreateFolder(a) => ("create_folder", &a.collection_id),
            Self::AppendToNote(a) => ("append_to_note", &a.collection_id),
            Self::RenameNote(a) => ("rename_note", &a.collection_id),
            Self::MoveNote(a) => ("move_note", &a.collection_id),
            Self::RenameFolder(a) => ("rename_folder", &a.collection_id),
            Self::DeleteNote(a) => ("delete_note", &a.collection_id),
            Self::DeleteFolder(a) => ("delete_folder", &a.collection_id),
        }
    }

    pub(super) fn validate(&self) -> Result<(), McpError> {
        match self {
            Self::CreateNote(a) => {
                validate_request_id(&a.request_id)?;
                validate_destination(a.folder_id.as_deref())?;
                validate_name_and_content(&a.title, &a.content)
            }
            Self::CreateFolder(a) => {
                validate_request_id(&a.request_id)?;
                validate_name_and_content(&a.name, "")
            }
            Self::AppendToNote(a) => {
                validate_edit(&a.request_id, &a.note_id, &a.expected_revision)?;
                if a.content.is_empty() || a.content.len() > MAX_WRITE_CONTENT_BYTES {
                    return Err(McpError::invalid_params(
                        "Appending requires 1-100000 UTF-8 bytes of content",
                        None,
                    ));
                }
                Ok(())
            }
            Self::RenameNote(a) => {
                validate_edit(&a.request_id, &a.note_id, &a.expected_revision)?;
                validate_name_and_content(&a.title, "")
            }
            Self::MoveNote(a) => {
                validate_edit(&a.request_id, &a.note_id, &a.expected_revision)?;
                validate_destination(a.folder_id.as_deref())
            }
            Self::RenameFolder(a) => {
                validate_edit(&a.request_id, &a.folder_id, &a.expected_revision)?;
                validate_name_and_content(&a.name, "")
            }
            Self::DeleteNote(a) => validate_edit(&a.request_id, &a.note_id, &a.expected_revision),
            Self::DeleteFolder(a) => {
                validate_edit(&a.request_id, &a.folder_id, &a.expected_revision)
            }
        }
    }
}

fn valid_mcp_text(value: &str, max_chars: usize) -> bool {
    !trim_mcp_text(value).is_empty() && value.chars().count() <= max_chars
}

fn validate_request_id(id: &str) -> Result<(), McpError> {
    if !valid_mcp_text(id, 128) {
        return Err(McpError::invalid_params(
            "requestId must contain 1-128 characters",
            None,
        ));
    }
    Ok(())
}

fn validate_edit(request_id: &str, id: &str, revision: &str) -> Result<(), McpError> {
    validate_request_id(request_id)?;
    if !valid_mcp_text(id, 200) || trim_mcp_text(revision).is_empty() || revision.len() > 128 {
        return Err(McpError::invalid_params(
            "Editing requires an existing ID and expectedRevision from get_note or list_folders",
            None,
        ));
    }
    Ok(())
}

fn validate_destination(id: Option<&str>) -> Result<(), McpError> {
    if id.is_some_and(|id| !valid_mcp_text(id, 200)) {
        return Err(McpError::invalid_params(
            "folderId must be an existing folder ID or null for top level",
            None,
        ));
    }
    Ok(())
}

fn validate_name_and_content(name: &str, content: &str) -> Result<(), McpError> {
    if !valid_mcp_text(trim_mcp_text(name), 200) || content.len() > MAX_WRITE_CONTENT_BYTES {
        return Err(McpError::invalid_params(
            "Name/title must contain 1-200 characters and content at most 100000 UTF-8 bytes",
            None,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn write_validation_matches_editor_character_and_byte_limits() {
        use serde_json::{from_value, json};

        let folder_id = "📝".repeat(200);
        let title = "📝".repeat(200);
        let request_id = "é".repeat(128);
        let create = json!({
            "collectionId": "test-collection", "requestId": request_id,
            "title": format!("\u{feff}{title}\u{2003}"), "folderId": folder_id
        });
        let mut omitted = create.clone();
        omitted.as_object_mut().unwrap().remove("folderId");
        let mut top_level = create.clone();
        top_level["folderId"] = serde_json::Value::Null;
        for args in [create.clone(), omitted, top_level] {
            let request = WriteRequest::CreateNote(from_value(args).unwrap());
            request.validate().unwrap();
        }
        for (field, value) in [
            ("requestId", json!(format!(" {request_id}"))),
            ("title", json!(format!("{title}x"))),
            ("title", json!("\u{feff}")),
            ("folderId", json!(format!(" {folder_id}"))),
            ("folderId", json!(" ")),
        ] {
            let mut args = create.clone();
            args[field] = value;
            let request = WriteRequest::CreateNote(from_value(args).unwrap());
            assert!(request.validate().is_err(), "{field}");
        }
        for (field, value) in [("folderId", json!(5)), ("content", json!(null))] {
            let mut args = create.clone();
            args[field] = value;
            assert!(from_value::<CreateNoteArgs>(args).is_err());
        }

        let mut moving = json!({
            "collectionId": "test-collection", "requestId": "move",
            "noteId": "one", "expectedRevision": "é".repeat(64), "folderId": null
        });
        let move_request = |args| WriteRequest::MoveNote(from_value(args).unwrap());
        move_request(moving.clone()).validate().unwrap();
        for revision in ["é".repeat(65), format!(" {}", "x".repeat(128))] {
            moving["expectedRevision"] = json!(revision);
            let error = move_request(moving.clone()).validate().unwrap_err();
            assert!(error.message.contains("Editing requires"));
        }
    }

    #[test]
    fn create_defaults_and_append_byte_limits_match_the_editor() {
        use serde_json::{from_value, json, to_value};

        let create = WriteRequest::CreateNote(
            from_value(json!({
                "collectionId":"c", "requestId":"r", "title":"New"
            }))
            .unwrap(),
        );
        assert_eq!(
            to_value(create).unwrap(),
            json!({
                "collectionId":"c", "requestId":"r", "title":"New", "folderId":null, "content":""
            })
        );
        let limit = "📝".repeat(MAX_WRITE_CONTENT_BYTES / 4);
        for (content, fits) in [
            ("", true),
            (limit.as_str(), true),
            (&format!("{limit}x"), false),
        ] {
            let create = WriteRequest::CreateNote(
                from_value(json!({
                    "collectionId":"c", "requestId":"r", "title":"New", "content":content
                }))
                .unwrap(),
            );
            let append = WriteRequest::AppendToNote(
                from_value(json!({
                    "collectionId":"c", "requestId":"r", "noteId":"one", "expectedRevision":"rev",
                    "content":content
                }))
                .unwrap(),
            );
            assert_eq!(create.validate().is_ok(), fits);
            assert_eq!(append.validate().is_ok(), fits && !content.is_empty());
        }
    }
}
