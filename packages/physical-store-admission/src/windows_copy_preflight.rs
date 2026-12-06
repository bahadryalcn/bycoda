//! Windows preflight for data and security that the guarded copier cannot recreate.
use std::{
    fs::File,
    io,
    mem::{offset_of, size_of},
    os::windows::io::AsRawHandle,
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_HANDLE_EOF, ERROR_INSUFFICIENT_BUFFER},
    Security::{
        GetAce, GetAclInformation, GetKernelObjectSecurity, GetLengthSid,
        GetSecurityDescriptorControl, GetSecurityDescriptorDacl, GetSecurityDescriptorGroup,
        GetSecurityDescriptorOwner, ACE_HEADER, ACL, ACL_SIZE_INFORMATION,
        DACL_SECURITY_INFORMATION, GROUP_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
    },
    Storage::FileSystem::{FileStreamInfo, GetFileInformationByHandleEx, FILE_STREAM_INFO},
};

#[repr(C)]
struct IoStatus {
    status_or_pointer: usize,
    information: usize,
}
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQueryInformationFile(
        handle: *mut core::ffi::c_void,
        status: *mut IoStatus,
        information: *mut core::ffi::c_void,
        length: u32,
        class: u32,
    ) -> i32;
}

/// What a move could actually lose: owner, group, whether the DACL is protected and the explicit
/// (non-inherited) ACEs. Inherited ACEs are left out because the destination folder supplies
/// them, as in any Windows move between folders with different inheritance (profile to another
/// drive), and are never part of the file itself.
pub(crate) fn security(file: &File) -> io::Result<Vec<u8>> {
    let mut descriptor = raw_security(file)?;
    let descriptor = descriptor.as_mut_ptr().cast::<core::ffi::c_void>();
    let mut out = Vec::new();
    for owner in [true, false] {
        let mut sid: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut defaulted = 0;
        let found = unsafe {
            if owner {
                GetSecurityDescriptorOwner(descriptor, &mut sid, &mut defaulted)
            } else {
                GetSecurityDescriptorGroup(descriptor, &mut sid, &mut defaulted)
            }
        };
        if found == 0 {
            return Err(io::Error::last_os_error());
        }
        let length = if sid.is_null() {
            0
        } else {
            unsafe { GetLengthSid(sid) as usize }
        };
        out.extend_from_slice(&(length as u32).to_le_bytes());
        if length != 0 {
            out.extend_from_slice(unsafe { std::slice::from_raw_parts(sid.cast::<u8>(), length) });
        }
    }
    let mut control = 0u16;
    let mut revision = 0u32;
    if unsafe { GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SE_DACL_PROTECTED: the DACL does not take ACEs from its parent.
    out.push(u8::from(control & 0x1000 != 0));
    let mut present = 0;
    let mut acl: *mut ACL = std::ptr::null_mut();
    let mut defaulted = 0;
    if unsafe { GetSecurityDescriptorDacl(descriptor, &mut present, &mut acl, &mut defaulted) } == 0
    {
        return Err(io::Error::last_os_error());
    }
    out.push(u8::from(present != 0 && !acl.is_null()));
    if present != 0 && !acl.is_null() {
        let mut info = ACL_SIZE_INFORMATION {
            AceCount: 0,
            AclBytesInUse: 0,
            AclBytesFree: 0,
        };
        // 2 is AclSizeInformation.
        if unsafe {
            GetAclInformation(
                acl,
                (&mut info as *mut ACL_SIZE_INFORMATION).cast(),
                size_of::<ACL_SIZE_INFORMATION>() as u32,
                2,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        for index in 0..info.AceCount {
            let mut ace: *mut core::ffi::c_void = std::ptr::null_mut();
            if unsafe { GetAce(acl, index, &mut ace) } == 0 || ace.is_null() {
                return Err(io::Error::last_os_error());
            }
            let header = unsafe { std::ptr::read_unaligned(ace.cast::<ACE_HEADER>()) };
            // INHERITED_ACE
            if header.AceFlags & 0x10 != 0 {
                continue;
            }
            out.extend_from_slice(unsafe {
                std::slice::from_raw_parts(ace.cast::<u8>(), header.AceSize as usize)
            });
        }
    }
    Ok(out)
}

fn raw_security(file: &File) -> io::Result<Vec<u8>> {
    let flags = OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
    let mut size = 0;
    unsafe {
        GetKernelObjectSecurity(
            file.as_raw_handle(),
            flags,
            std::ptr::null_mut(),
            0,
            &mut size,
        );
    }
    if size == 0 || unsafe { GetLastError() } != ERROR_INSUFFICIENT_BUFFER {
        return Err(io::Error::last_os_error());
    }
    let mut data = vec![0; size as usize];
    if unsafe {
        GetKernelObjectSecurity(
            file.as_raw_handle(),
            flags,
            data.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(data)
}

pub(crate) fn reject_unpreserved_attributes(file: &File) -> io::Result<()> {
    let mut status = IoStatus {
        status_or_pointer: 0,
        information: 0,
    };
    let mut ea_size = 0u32;
    // FileEaInformation reports the complete extended-attribute byte count.
    let result = unsafe {
        NtQueryInformationFile(
            file.as_raw_handle(),
            &mut status,
            (&mut ea_size as *mut u32).cast(),
            size_of::<u32>() as u32,
            7,
        )
    };
    if result < 0 || ea_size != 0 {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Windows extended attributes cannot be preserved",
        ));
    }
    let mut storage = vec![0u64; 8192];
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileStreamInfo,
            storage.as_mut_ptr().cast(),
            (storage.len() * size_of::<u64>()) as u32,
        )
    } == 0
    {
        if unsafe { GetLastError() } == ERROR_HANDLE_EOF {
            return Ok(());
        }
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Windows stream metadata cannot be inspected",
        ));
    }
    let length = storage.len() * size_of::<u64>();
    let mut offset = 0usize;
    loop {
        if offset + size_of::<FILE_STREAM_INFO>() > length {
            return Err(io::Error::other("Invalid Windows stream metadata"));
        }
        let info = unsafe {
            &*(storage
                .as_ptr()
                .cast::<u8>()
                .add(offset)
                .cast::<FILE_STREAM_INFO>())
        };
        let bytes = info.StreamNameLength as usize;
        let start = offset + offset_of!(FILE_STREAM_INFO, StreamName);
        if !bytes.is_multiple_of(2) || start.checked_add(bytes).is_none_or(|end| end > length) {
            return Err(io::Error::other("Invalid Windows stream name"));
        }
        let name = unsafe {
            std::slice::from_raw_parts(
                storage.as_ptr().cast::<u8>().add(start).cast::<u16>(),
                bytes / 2,
            )
        };
        if String::from_utf16(name).ok().as_deref() != Some("::$DATA") {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "Windows alternate streams cannot be preserved",
            ));
        }
        if info.NextEntryOffset == 0 {
            break;
        }
        let next = info.NextEntryOffset as usize;
        if next < size_of::<FILE_STREAM_INFO>() || !next.is_multiple_of(8) {
            return Err(io::Error::other("Invalid Windows stream offset"));
        }
        offset = offset
            .checked_add(next)
            .ok_or_else(|| io::Error::other("Invalid Windows stream offset"))?;
    }
    Ok(())
}

/// Refuse publication if staging would change owner/group/DACL or lose streams/EAs.
pub fn verify(source: &File, staged: &File) -> io::Result<()> {
    reject_unpreserved_attributes(source)?;
    if security(source)? != security(staged)? {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Windows ownership or ACL cannot be preserved",
        ));
    }
    Ok(())
}
