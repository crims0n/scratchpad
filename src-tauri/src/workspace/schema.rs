// SPDX-License-Identifier: GPL-3.0-or-later

use rusqlite::{Connection, Transaction, TransactionBehavior, MAIN_DB};

pub(crate) const VERSION: i64 = 1;
pub(super) const INVALID: &str = "Unsupported Scratchpad workspace format";
const APPLICATION_ID: i64 = 0x5343_5044; // SCPD

// Names, declared types, NOT NULL, and primary-key position in shipped schemas.
type Column = (&'static str, &'static str, bool, i64);
const ID: Column = ("id", "TEXT", false, 1);
const NOTES_CORE: &[Column] = &[
    ID,
    ("title", "TEXT", true, 0),
    ("content", "TEXT", true, 0),
    ("updatedAt", "INTEGER", true, 0),
    ("isTitleLocked", "INTEGER", true, 0),
];
const NOTES_LATER: &[Column] = &[
    ("isPinned", "INTEGER", true, 0),
    ("folderId", "TEXT", false, 0),
    ("sortOrder", "INTEGER", true, 0),
];
const FOLDERS: &[Column] = &[
    ID,
    ("name", "TEXT", true, 0),
    ("sortOrder", "INTEGER", true, 0),
];
const TRASH: &[Column] = &[ID, ("entry", "TEXT", true, 0)];
const METADATA: &[Column] = &[("key", "TEXT", false, 1)];

pub(crate) fn version(conn: &Connection) -> Result<i64, String> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|error| error.to_string())
}

fn application_id(conn: &Connection) -> Result<i64, String> {
    conn.pragma_query_value(None, "application_id", |row| row.get(0))
        .map_err(|error| error.to_string())
}

fn validate_columns(
    conn: &Connection,
    table: &str,
    required: &[Column],
    later: &[Column],
    legacy: bool,
) -> Result<(), String> {
    let mut stmt = conn
        .prepare(r#"SELECT name, type, "notnull", pk, hidden FROM pragma_table_xinfo(?1, 'main')"#)
        .map_err(|error| error.to_string())?;
    let columns = stmt
        .query_map([table], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut present = vec![false; required.len() + later.len()];
    for column in columns {
        let (name, kind, not_null, pk, hidden) = column.map_err(|error| error.to_string())?;
        let index = required
            .iter()
            .chain(later)
            .position(|column| *column == (name.as_str(), kind.as_str(), not_null, pk))
            .filter(|_| hidden == 0)
            .ok_or(INVALID)?;
        present[index] = true;
    }

    let required_count = if legacy {
        required.len()
    } else {
        present.len()
    };
    if present[..required_count].iter().all(|column| *column) {
        Ok(())
    } else {
        Err(INVALID.into())
    }
}

pub(super) fn validate(conn: &Connection) -> Result<i64, String> {
    let application_id = application_id(conn)?;
    let version = version(conn)?;
    if !matches!(application_id, 0 | APPLICATION_ID) || version < 0 {
        return Err(INVALID.into());
    }

    // Older releases had no application ID. Identify them by the tables and
    // column definitions Scratchpad shipped. This also checks marked files.
    let mut stmt = conn
        .prepare(
            "SELECT name, type, wr FROM pragma_table_list
             WHERE schema = 'main' AND name NOT GLOB 'sqlite_*'
             UNION ALL SELECT name, type, 0 FROM main.sqlite_schema WHERE type = 'trigger'",
        )
        .map_err(|error| error.to_string())?;
    let tables = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let legacy = version < VERSION;
    let (mut has_notes, mut has_folders, mut has_trash) = (false, false, false);
    for table in tables {
        let (name, kind, without_rowid) = table.map_err(|error| error.to_string())?;
        if kind != "table" || without_rowid {
            return Err(INVALID.into());
        }
        match name.as_str() {
            "notes" => {
                validate_columns(conn, &name, NOTES_CORE, NOTES_LATER, legacy)?;
                has_notes = true;
            }
            "folders" => {
                validate_columns(conn, &name, FOLDERS, &[], false)?;
                has_folders = true;
            }
            "trash" => {
                validate_columns(conn, &name, TRASH, &[], false)?;
                has_trash = true;
            }
            "collection_metadata" => validate_columns(conn, &name, METADATA, &[], false)?,
            _ => return Err(INVALID.into()),
        }
    }
    if !has_notes || (!legacy && !(has_folders && has_trash)) {
        return Err(INVALID.into());
    }
    Ok(version)
}

pub(super) fn ensure_existing(conn: &Connection) -> Result<(), String> {
    if validate(conn)? >= VERSION
        || conn
            .is_readonly(MAIN_DB)
            .map_err(|error| error.to_string())?
    {
        return Ok(());
    }
    let transaction = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    // Another process may have migrated the file while we waited for the lock.
    if validate(&transaction)? >= VERSION {
        return Ok(());
    }
    migrate(&transaction)?;
    transaction
        .pragma_update(None, "user_version", VERSION)
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

pub(super) fn initialize(conn: &Connection) -> Result<(), String> {
    let transaction = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let has_schema: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM main.sqlite_schema)",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if has_schema || application_id(&transaction)? != 0 || version(&transaction)? != 0 {
        return Err(INVALID.into());
    }
    migrate(&transaction)?;
    transaction
        .pragma_update(None, "application_id", APPLICATION_ID)
        .map_err(|error| error.to_string())?;
    transaction
        .pragma_update(None, "user_version", VERSION)
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

pub(crate) fn migrate(conn: &rusqlite::Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS trash (id TEXT PRIMARY KEY, entry TEXT NOT NULL)",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            updatedAt INTEGER NOT NULL,
            isTitleLocked INTEGER NOT NULL,
            isPinned INTEGER NOT NULL DEFAULT 0,
            folderId TEXT,
            sortOrder INTEGER NOT NULL DEFAULT 0
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    let has_sort_order: bool = conn
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM pragma_table_info('notes') WHERE name = 'sortOrder'
            )",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;

    if !has_sort_order {
        conn.execute(
            "ALTER TABLE notes ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| e.to_string())?;
    }

    let has_is_pinned: bool = conn
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM pragma_table_info('notes') WHERE name = 'isPinned'
            )",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;

    if !has_is_pinned {
        conn.execute(
            "ALTER TABLE notes ADD COLUMN isPinned INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| e.to_string())?;
    }

    let has_folder_id: bool = conn
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM pragma_table_info('notes') WHERE name = 'folderId'
            )",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;

    if !has_folder_id {
        conn.execute("ALTER TABLE notes ADD COLUMN folderId TEXT", [])
            .map_err(|e| e.to_string())?;
    }

    conn.execute(
        "CREATE TABLE IF NOT EXISTS folders (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            sortOrder INTEGER NOT NULL DEFAULT 0
        )",
        [],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}
