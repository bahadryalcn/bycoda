//! Move protocol over already-authorized, held directory handles. The caller
//! creates private, exclusive recovery/staging directories and supplies their
//! held handles; this module never deletes the quarantined source.
use crate::{
    guarded_copy::copy_child_no_follow_unread,
    guarded_metadata::child_metadata,
    guarded_snapshot::{same_metadata, snapshot_child, snapshot_child_metadata, SnapshotEntry},
    rename_no_replace_at::rename_no_replace_at,
};
use cap_fs_ext::MetadataExt;
use cap_std::fs::{Dir, OpenOptions};
use std::{
    ffi::OsStr,
    fmt,
    io::{self, Write},
};

#[derive(Debug)]
pub struct MoveFailure {
    pub message: String,
    pub quarantined: bool,
    pub source_restored: bool,
    pub published: bool,
}
impl fmt::Display for MoveFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.message)
    }
}
impl std::error::Error for MoveFailure {}

/// Flush a directory's entries to disk. Directories opened for capability
/// lookup are O_PATH on Linux and cannot be fsynced, so reopen `.` for reading.
#[cfg(unix)]
pub(crate) fn sync_dir(dir: &Dir) -> io::Result<()> {
    dir.open(".")?.sync_all()
}

/// A destination filesystem stores timestamps at its own granularity (1 s on HFS+ and old ext,
/// 2 s on FAT), so a staged copy counts as having the source's time within that span.
fn same_modified(
    a: &Option<cap_std::time::SystemTime>,
    b: &Option<cap_std::time::SystemTime>,
) -> bool {
    match (a, b) {
        (Some(x), Some(y)) => {
            let (x, y) = (x.clone().into_std(), y.clone().into_std());
            let gap = x.duration_since(y).unwrap_or_else(|error| error.duration());
            gap < std::time::Duration::from_secs(2)
        }
        _ => a == b,
    }
}

/// The first way the staged copy differs from the source, or `None` when it is faithful. Content,
/// kind, size and (on Windows) ownership stay exact. The mode is compared by its read-only state
/// because FAT, exFAT and similar mounts cannot store any other part of it.
fn copy_difference(source: &[SnapshotEntry], copy: &[SnapshotEntry]) -> Option<&'static str> {
    if source.len() != copy.len() {
        return Some("entry count");
    }
    for (a, b) in source.iter().zip(copy) {
        if a.path != b.path || a.kind != b.kind {
            return Some("path or type");
        }
        if a.data != b.data {
            return Some("content");
        }
        if !same_modified(&a.modified, &b.modified) {
            return Some("modified time");
        }
        if a.kind != 2 && a.permissions.readonly() != b.permissions.readonly() {
            return Some("permissions");
        }
        if a.kind == 1 && a.size != b.size {
            return Some("size");
        }
        #[cfg(windows)]
        {
            if a.security != b.security {
                return Some("ownership or access rules");
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::same_modified;
    use std::time::{Duration, UNIX_EPOCH};

    fn at(seconds: u64, nanos: u32) -> Option<cap_std::time::SystemTime> {
        Some(cap_std::time::SystemTime::from_std(
            UNIX_EPOCH + Duration::new(seconds, nanos),
        ))
    }

    #[test]
    fn modified_time_matches_within_destination_granularity() {
        // ext4 keeps nanoseconds; HFS+ and ext2 keep whole seconds, FAT even seconds.
        assert!(same_modified(&at(100, 183_381_631), &at(100, 0)));
        assert!(same_modified(&at(101, 900_000_000), &at(100, 0)));
        assert!(!same_modified(&at(103, 0), &at(100, 0)));
        assert!(same_modified(&None, &None));
        assert!(!same_modified(&at(1, 0), &None));
    }
}

/// On success the original source remains in recovery under `source`. On error,
/// inspect the returned phase and retain both private directories and receipt.
/// Receipt bytes must identify original, stage, recovery and destination paths.
// Each argument is a distinct held handle, name or proof; grouping them would
// only rename the same eight inputs at both call sites.
pub fn move_with_recovery(
    source: &Dir,
    source_name: &OsStr,
    destination: &Dir,
    destination_name: &OsStr,
    recovery: &Dir,
    stage: &Dir,
    receipt: &[u8],
    check_admission: &impl Fn() -> io::Result<()>,
) -> Result<(), MoveFailure> {
    let mut quarantined = false;
    let mut published = false;
    let mut restored = false;
    let mut recovery_identity: Option<(u64, u64)> = None;
    let mut journal: Option<std::fs::File> = None;
    let operation = (|| -> io::Result<()> {
        let original = snapshot_child(source, source_name)?;
        let root = original
            .last()
            .ok_or_else(|| io::Error::other("Missing source snapshot"))?;
        if root.device == 0 && root.inode == 0 {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "Source identity unavailable",
            ));
        }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        let mut record = recovery.open_with("receipt.json", &options)?.into_std();
        record.write_all(receipt)?;
        record.sync_all()?;
        let mut log_options = OpenOptions::new();
        log_options.write(true).create_new(true);
        let mut log = recovery.open_with("phases.jsonl", &log_options)?.into_std();
        log.write_all(b"{\"phase\":\"quarantine-intent\"}\n")?;
        log.sync_all()?;
        journal = Some(log);
        #[cfg(unix)]
        sync_dir(recovery)?;
        check_admission()?;
        // Build and validate the private copy before moving the source. Unsupported
        // ACLs, streams or attributes therefore fail without retiring it.
        // The copy skips its own read-back: the staged digest below is compared
        // with the original source digest, and the quarantined source is
        // digested again after retirement, so content is proven without
        // re-reading both files per copy. The metadata-only walk keeps the
        // early "source changed during copy" refusal without a full re-read.
        copy_child_no_follow_unread(source, source_name, stage, OsStr::new("entry"))?;
        if !same_metadata(&original, &snapshot_child_metadata(source, source_name)?) {
            return Err(io::Error::other("Source changed during copy"));
        }
        #[cfg(unix)]
        sync_dir(stage)?;
        let staged = snapshot_child(stage, OsStr::new("entry"))?;
        if let Some(field) = copy_difference(&original, &staged) {
            return Err(io::Error::other(format!(
                "Staged copy differs from source ({field})"
            )));
        }
        check_admission()?;
        rename_no_replace_at(source, source_name, recovery, OsStr::new("source"))?;
        quarantined = true;
        if let Some(log) = journal.as_mut() {
            log.write_all(b"{\"phase\":\"quarantined\"}\n")?;
            log.sync_all()?;
        }
        #[cfg(unix)]
        {
            sync_dir(recovery)?;
            sync_dir(source)?;
        }
        let captured = child_metadata(recovery, OsStr::new("source"))?;
        recovery_identity = Some((captured.dev(), captured.ino()));
        if root.device != captured.dev() || root.inode != captured.ino() {
            return Err(io::Error::other(
                "Source identity changed before quarantine",
            ));
        }
        if original != snapshot_child(recovery, OsStr::new("source"))? {
            return Err(io::Error::other("Source changed before quarantine"));
        }
        let staged_root = staged
            .last()
            .ok_or_else(|| io::Error::other("Missing staged snapshot"))?;
        if let Some(log) = journal.as_mut() {
            log.write_all(b"{\"phase\":\"publish-intent\"}\n")?;
            log.sync_all()?;
        }
        check_admission()?;
        rename_no_replace_at(stage, OsStr::new("entry"), destination, destination_name)?;
        published = true;
        if let Some(log) = journal.as_mut() {
            log.write_all(b"{\"phase\":\"published\"}\n")?;
            log.sync_all()?;
        }
        let target = child_metadata(destination, destination_name)?;
        if staged_root.device != target.dev() || staged_root.inode != target.ino() {
            return Err(io::Error::other("Published destination identity changed"));
        }
        check_admission()?;
        #[cfg(unix)]
        sync_dir(destination)?;
        Ok(())
    })();
    if let Err(error) = operation {
        // Only rename the entry we quarantined, and never replace a new source.
        // A failed restore leaves recovery untouched and its receipt authoritative.
        if quarantined && !published {
            let same_entry = child_metadata(recovery, OsStr::new("source"))
                .ok()
                .is_some_and(|entry| recovery_identity == Some((entry.dev(), entry.ino())));
            if same_entry && check_admission().is_ok() {
                restored =
                    rename_no_replace_at(recovery, OsStr::new("source"), source, source_name)
                        .is_ok();
            }
            if restored {
                if let Some(log) = journal.as_mut() {
                    let _ = log
                        .write_all(b"{\"phase\":\"restored\"}\n")
                        .and_then(|_| log.sync_all());
                }
            }
        }
        return Err(MoveFailure {
            message: error.to_string(),
            quarantined,
            source_restored: restored,
            published,
        });
    }
    Ok(())
}
