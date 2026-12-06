//! Extended attributes for the guarded copier: Finder tags, the quarantine flag and resource forks
//! on macOS, `user.*` attributes and POSIX ACLs on Linux. A move that dropped them would delete
//! the only copy that still has them, as `mv` and Finder never do.
use std::{fs::File, io};

/// Copies the attributes the platform lets a user program carry from `from` to `to`. A destination
/// filesystem that cannot store attributes at all (FAT, exFAT, some network mounts) keeps none,
/// like `mv` onto such a volume; every other failure is returned so the move is refused.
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
            if sys::unsupported(&error) {
                return Ok(());
            }
            return Err(error);
        }
    }
    Ok(())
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

/// The OS maintains `com.apple.provenance` itself and refuses to let programs set it.
#[cfg(target_os = "macos")]
fn wanted(name: &[u8]) -> bool {
    name != b"com.apple.provenance"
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

    pub(super) fn unsupported(error: &io::Error) -> bool {
        error.raw_os_error() == Some(libc::ENOTSUP)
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
    use super::{copy, sys};
    use std::{ffi::CString, os::fd::AsRawFd};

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
