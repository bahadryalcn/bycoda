//! Extended attributes for the guarded copier: Finder tags, the quarantine flag and resource forks
//! on macOS, `user.*` attributes and POSIX ACLs on Linux. A move that dropped them would delete
//! the only copy that still has them, as `mv` and Finder never do.
//!
//! macOS ACLs and BSD file flags are not extended attributes: `listxattr` does not name them, so
//! they are not carried here.
use std::{fs::File, io};

/// Copies the attributes the platform lets a user program carry from `from` to `to`. An attribute
/// the destination cannot store (every attribute on FAT, exFAT and some network mounts, ACLs on a
/// mount without ACL support) is left behind like `mv` leaves it, and the others are still copied;
/// every other failure is returned so the move is refused.
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn copy(from: &File, to: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    let (source, target) = (from.as_raw_fd(), to.as_raw_fd());
    for name in sys::list(source)? {
        if !wanted(name.to_bytes()) {
            continue;
        }
        let Some(value) = sys::get(source, &name)? else {
            continue;
        };
        if let Err(error) = sys::set(target, &name, &value) {
            if not_carried(name.to_bytes(), &error) {
                continue;
            }
            return Err(error);
        }
    }
    Ok(())
}

/// Whether a failure to set `name` leaves only that attribute behind instead of refusing the move.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn not_carried(name: &[u8], error: &io::Error) -> bool {
    if sys::unsupported(error) {
        return true;
    }
    // Other protected `com.apple.*` attributes are the system's to write, not the user's data.
    cfg!(target_os = "macos")
        && name.starts_with(b"com.apple.")
        && matches!(error.raw_os_error(), Some(libc::EPERM | libc::EACCES))
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(crate) fn copy(_from: &File, _to: &File) -> io::Result<()> {
    Ok(())
}

/// `security.*` (SELinux labels) and `trusted.*` need privileges a move should not rely on.
#[cfg(target_os = "linux")]
fn wanted(name: &[u8]) -> bool {
    name.starts_with(b"user.") || name.starts_with(b"system.posix_acl_")
}

/// Attributes the OS maintains itself and refuses to let programs set: the provenance and
/// sandbox-access (`macl`) records and the SIP marker. Copying tools skip them too.
#[cfg(target_os = "macos")]
const SYSTEM_MANAGED: [&[u8]; 3] = [
    b"com.apple.provenance",
    b"com.apple.macl",
    b"com.apple.rootless",
];

#[cfg(target_os = "macos")]
fn wanted(name: &[u8]) -> bool {
    !SYSTEM_MANAGED.contains(&name)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
mod sys {
    use std::{
        ffi::CString,
        io,
        os::raw::{c_char, c_int, c_void},
    };

    #[cfg(target_os = "linux")]
    unsafe fn flist(fd: c_int, buffer: *mut c_char, size: usize) -> isize {
        libc::flistxattr(fd, buffer, size)
    }
    #[cfg(target_os = "macos")]
    unsafe fn flist(fd: c_int, buffer: *mut c_char, size: usize) -> isize {
        libc::flistxattr(fd, buffer, size, 0)
    }
    #[cfg(target_os = "linux")]
    unsafe fn fget(fd: c_int, name: *const c_char, value: *mut c_void, size: usize) -> isize {
        libc::fgetxattr(fd, name, value, size)
    }
    #[cfg(target_os = "macos")]
    unsafe fn fget(fd: c_int, name: *const c_char, value: *mut c_void, size: usize) -> isize {
        libc::fgetxattr(fd, name, value, size, 0, 0)
    }
    #[cfg(target_os = "linux")]
    unsafe fn fset(fd: c_int, name: *const c_char, value: *const c_void, size: usize) -> c_int {
        libc::fsetxattr(fd, name, value, size, 0)
    }
    #[cfg(target_os = "macos")]
    unsafe fn fset(fd: c_int, name: *const c_char, value: *const c_void, size: usize) -> c_int {
        libc::fsetxattr(fd, name, value, size, 0, 0)
    }

    #[cfg(target_os = "linux")]
    const MISSING: c_int = libc::ENODATA;
    #[cfg(target_os = "macos")]
    const MISSING: c_int = libc::ENOATTR;

    /// macOS reports `ENOTSUP`; Linux's `EOPNOTSUPP` has the same value there.
    pub(super) fn unsupported(error: &io::Error) -> bool {
        matches!(
            error.raw_os_error(),
            Some(code) if code == libc::ENOTSUP || code == libc::EOPNOTSUPP
        )
    }

    /// Names of every attribute on the open file.
    pub(super) fn list(fd: c_int) -> io::Result<Vec<CString>> {
        loop {
            let size = unsafe { flist(fd, std::ptr::null_mut(), 0) };
            if size < 0 {
                let error = io::Error::last_os_error();
                return if unsupported(&error) {
                    Ok(Vec::new())
                } else {
                    Err(error)
                };
            }
            if size == 0 {
                return Ok(Vec::new());
            }
            let mut buffer = vec![0u8; size as usize];
            let read = unsafe { flist(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
            if read < 0 {
                let error = io::Error::last_os_error();
                // The list grew between the two calls.
                if error.raw_os_error() == Some(libc::ERANGE) {
                    continue;
                }
                return Err(error);
            }
            buffer.truncate(read as usize);
            return Ok(buffer
                .split(|byte| *byte == 0)
                .filter(|name| !name.is_empty())
                .filter_map(|name| CString::new(name).ok())
                .collect());
        }
    }

    /// The value of one attribute, or `None` when it vanished meanwhile.
    pub(super) fn get(fd: c_int, name: &CString) -> io::Result<Option<Vec<u8>>> {
        loop {
            let size = unsafe { fget(fd, name.as_ptr(), std::ptr::null_mut(), 0) };
            if size < 0 {
                let error = io::Error::last_os_error();
                return if error.raw_os_error() == Some(MISSING) {
                    Ok(None)
                } else {
                    Err(error)
                };
            }
            let mut value = vec![0u8; size as usize];
            let read = unsafe { fget(fd, name.as_ptr(), value.as_mut_ptr().cast(), value.len()) };
            if read < 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() == Some(libc::ERANGE) {
                    continue;
                }
                return if error.raw_os_error() == Some(MISSING) {
                    Ok(None)
                } else {
                    Err(error)
                };
            }
            value.truncate(read as usize);
            return Ok(Some(value));
        }
    }

    pub(super) fn set(fd: c_int, name: &CString, value: &[u8]) -> io::Result<()> {
        let result = unsafe { fset(fd, name.as_ptr(), value.as_ptr().cast(), value.len()) };
        if result == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests {
    use super::{copy, not_carried, sys, wanted};
    use std::{ffi::CString, io, os::fd::AsRawFd};

    #[test]
    fn an_attribute_the_destination_cannot_store_is_skipped_not_fatal() {
        let unsupported = io::Error::from_raw_os_error(libc::ENOTSUP);
        let denied = io::Error::from_raw_os_error(libc::EPERM);
        #[cfg(target_os = "linux")]
        {
            assert!(not_carried(b"system.posix_acl_access", &unsupported));
            assert!(!not_carried(b"user.x", &denied));
            assert!(!wanted(b"security.selinux"));
        }
        #[cfg(target_os = "macos")]
        {
            assert!(not_carried(b"com.apple.FinderInfo", &unsupported));
            assert!(not_carried(b"com.apple.lastuseddate#PS", &denied));
            assert!(!not_carried(b"com.bycoda.tag", &denied));
            assert!(!wanted(b"com.apple.macl"));
            assert!(!wanted(b"com.apple.rootless"));
            assert!(wanted(b"com.apple.quarantine"));
        }
        let full = io::Error::from_raw_os_error(libc::ENOSPC);
        assert!(!not_carried(b"user.x", &full));
    }

    #[test]
    fn copies_user_attributes_between_files() {
        let dir = std::env::temp_dir().join(format!("guarded-xattr-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let from = std::fs::File::create(dir.join("from")).unwrap();
        let to = std::fs::File::create(dir.join("to")).unwrap();
        #[cfg(target_os = "linux")]
        let name = CString::new("user.bycoda.test").unwrap();
        #[cfg(target_os = "macos")]
        let name = CString::new("com.bycoda.test").unwrap();
        // A temp folder on a filesystem without attribute support has nothing to copy.
        if sys::set(from.as_raw_fd(), &name, b"tag").is_ok() {
            copy(&from, &to).unwrap();
            assert_eq!(
                sys::get(to.as_raw_fd(), &name).unwrap().as_deref(),
                Some(&b"tag"[..])
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
