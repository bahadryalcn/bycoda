//! Where an upload's read-back copy may live. It is a full copy of the file, so it never
//! goes to the system temp directory (often a small RAM disk or a nearly full system drive)
//! unchosen by the user: it goes next to the source, then into the app's own data folder,
//! and only where the free space covers the whole file. The check runs before the first
//! byte is sent, so an upload that cannot be verified fails at once instead of at the end.

use std::path::{Path, PathBuf};

/// Bytes available to this user on the volume holding `path`; `None` when the platform
/// cannot say (the caller then trusts the volume).
#[cfg(unix)]
pub(super) fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: `c_path` is a valid NUL-terminated string and `stat` is a plain-data out
    // parameter that `statvfs` fills on success.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) } != 0 {
        return None;
    }
    Some((stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64))
}

#[cfg(windows)]
pub(super) fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0u64;
    // SAFETY: `wide` is NUL-terminated and `available` is a valid out parameter; the other
    // two out parameters are optional.
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(available)
}

#[cfg(not(any(unix, windows)))]
pub(super) fn free_bytes(_path: &Path) -> Option<u64> {
    None
}

/// Runs `create` in the first of `candidates` whose volume has `needed` free bytes and
/// accepts the file (a read-only volume is skipped).
pub(super) fn first_usable<T>(
    candidates: &[PathBuf],
    needed: u64,
    create: impl Fn(&Path) -> Result<T, String>,
) -> Result<T, String> {
    for dir in candidates {
        if free_bytes(dir).is_some_and(|free| free < needed) {
            continue;
        }
        if let Ok(created) = create(dir) {
            return Ok(created);
        }
    }
    Err(format!(
        "Not enough free disk space to verify the transfer: {needed} bytes are needed next to the source file or in the app data folder"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("bycoda-verify-space-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn free_space_of_an_existing_folder_is_reported() {
        let folder = dir();
        assert!(free_bytes(&folder).is_some_and(|free| free > 0));
        assert_eq!(free_bytes(&folder.join("missing")), None);
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn the_first_folder_with_room_that_accepts_the_file_is_used() {
        let (full, roomy) = (dir(), dir());
        let found = first_usable(&[full.clone(), roomy.clone()], 1, |d| Ok(d.to_path_buf()));
        assert_eq!(found.unwrap(), full);
        // A folder that refuses the file hands over to the next one.
        let skipped = first_usable(&[full.clone(), roomy.clone()], 1, |d| {
            if d == full {
                Err("read-only".into())
            } else {
                Ok(d.to_path_buf())
            }
        });
        assert_eq!(skipped.unwrap(), roomy);
        let _ = std::fs::remove_dir_all(full);
        let _ = std::fs::remove_dir_all(roomy);
    }

    #[test]
    fn a_file_larger_than_every_volume_fails_before_anything_is_created() {
        let folder = dir();
        let created = std::cell::Cell::new(false);
        let error = first_usable(std::slice::from_ref(&folder), u64::MAX, |_| {
            created.set(true);
            Ok(())
        })
        .unwrap_err();
        assert!(error.contains("Not enough free disk space"));
        assert!(!created.get());
        let _ = std::fs::remove_dir_all(folder);
    }
}
