//! Directory junctions for copies of directory symbolic links on Windows. A symbolic link needs a
//! privilege most accounts lack, while a junction, which pnpm and npm workspaces create, does not.
//! The junction is written directly as a mount-point reparse point: no shell parses the paths.

/// `FSCTL_SET_REPARSE_POINT` input for a junction to `target`, an absolute folder on a local drive
/// such as `C:\work\pkg` (a `\\?\` prefix is accepted). `None` for any other path: a relative
/// target is relative to its link, which a junction cannot express, and a share cannot be one.
#[cfg(any(windows, test))]
fn reparse_data(target: &str) -> Option<Vec<u8>> {
    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
    let plain = target
        .strip_prefix(r"\\?\")
        .unwrap_or(target)
        .replace('/', "\\");
    let bytes = plain.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
        return None;
    }
    let substitute: Vec<u16> = format!(r"\??\{plain}").encode_utf16().collect();
    let print: Vec<u16> = plain.encode_utf16().collect();
    let (substitute_bytes, print_bytes) = (substitute.len() * 2, print.len() * 2);
    // Four name offsets and lengths, then both names, each followed by a terminating null.
    let data = u16::try_from(8 + substitute_bytes + 2 + print_bytes + 2).ok()?;
    let mut buffer = Vec::with_capacity(8 + usize::from(data));
    buffer.extend_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    for field in [
        data,
        0,
        0,
        substitute_bytes as u16,
        (substitute_bytes + 2) as u16,
        print_bytes as u16,
    ] {
        buffer.extend_from_slice(&field.to_le_bytes());
    }
    for unit in substitute
        .iter()
        .chain(&[0])
        .chain(print.iter())
        .chain(&[0])
    {
        buffer.extend_from_slice(&unit.to_le_bytes());
    }
    Some(buffer)
}

/// Creates `link` as a junction to the absolute folder `target`, removing it again on failure.
#[cfg(windows)]
pub(super) fn create(link: &std::path::Path, target: &std::path::Path) -> std::io::Result<()> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    use windows_sys::Win32::System::IO::DeviceIoControl;
    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    let buffer = reparse_data(&target.to_string_lossy()).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "A junction needs an absolute folder on a local drive",
        )
    })?;
    std::fs::create_dir(link)?;
    let result = std::fs::OpenOptions::new()
        .write(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(link)
        .and_then(|directory| {
            let mut returned = 0u32;
            // SAFETY: the handle is open for the call's duration and `buffer` outlives it.
            let ok = unsafe {
                DeviceIoControl(
                    directory.as_raw_handle() as _,
                    FSCTL_SET_REPARSE_POINT,
                    buffer.as_ptr().cast(),
                    buffer.len() as u32,
                    std::ptr::null_mut(),
                    0,
                    &mut returned,
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 {
                Err(std::io::Error::last_os_error())
            } else {
                Ok(())
            }
        });
    if result.is_err() {
        let _ = std::fs::remove_dir(link);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::reparse_data;

    fn utf16(bytes: &[u8]) -> String {
        let (pairs, rest) = bytes.as_chunks::<2>();
        assert!(rest.is_empty());
        let units: Vec<u16> = pairs.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
        String::from_utf16(&units).unwrap()
    }

    #[test]
    fn a_junction_names_its_absolute_target_without_any_shell_quoting() {
        // `&` and `%` reached cmd.exe unquoted when the junction was made with `mklink`.
        let buffer = reparse_data(r"\\?\C:\work\R&D\%PATH%/web").unwrap();
        let field = |at: usize| u16::from_le_bytes([buffer[at], buffer[at + 1]]) as usize;
        assert_eq!(&buffer[..4], &0xA000_0003u32.to_le_bytes());
        assert_eq!(field(4), buffer.len() - 8);
        let names = &buffer[16..];
        let (substitute, print) = ((field(8), field(10)), (field(12), field(14)));
        assert_eq!(
            utf16(&names[substitute.0..substitute.0 + substitute.1]),
            r"\??\C:\work\R&D\%PATH%\web"
        );
        assert_eq!(
            utf16(&names[print.0..print.0 + print.1]),
            r"C:\work\R&D\%PATH%\web"
        );
        assert_eq!(&names[substitute.1..substitute.1 + 2], &[0, 0]);
        assert_eq!(&names[names.len() - 2..], &[0, 0]);
    }

    #[test]
    fn only_an_absolute_local_folder_can_be_a_junction_target() {
        for target in [
            r"..\x",
            r"x\y",
            r"\\server\share\x",
            r"\\?\UNC\server\share",
            r"C:x",
        ] {
            assert!(reparse_data(target).is_none(), "{target}");
        }
    }
}
