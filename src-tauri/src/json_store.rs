//! Small JSON state files in the app data directory. Writes are atomic (temp
//! file, fsync, rename); a corrupt file is an error that names the file, never
//! an empty default.
use serde::{de::DeserializeOwned, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// `name` inside the app data directory.
pub(crate) fn state_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join(name))
}

/// A missing file is `Ok(None)`. An unreadable or corrupt file is an error.
pub(crate) fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not read {name}: {error}")),
    };
    serde_json::from_slice(&bytes).map(Some).map_err(|error| {
        format!("{name} is corrupt ({error}). Move it aside to start with an empty file.")
    })
}

/// Replaces `path` with the JSON form of `value`.
pub(crate) fn write<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(|error| error.to_string())?;
    let parent = path.parent().ok_or("Invalid storage path.")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    let result = (|| -> Result<(), String> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|error| error.to_string())?;
        file.write_all(&bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        std::fs::rename(&temp, path).map_err(|error| error.to_string())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str) -> PathBuf {
        std::env::temp_dir()
            .join(format!("bycoda-json-store-{}", uuid::Uuid::new_v4()))
            .join(name)
    }

    #[test]
    fn missing_file_reads_as_none_and_roundtrips() {
        let path = temp_file("state.json");
        assert_eq!(read::<Vec<u32>>(&path).unwrap(), None);
        write(&path, &vec![1u32, 2]).unwrap();
        assert_eq!(read::<Vec<u32>>(&path).unwrap(), Some(vec![1, 2]));
        write(&path, &vec![3u32]).unwrap();
        assert_eq!(read::<Vec<u32>>(&path).unwrap(), Some(vec![3]));
    }

    #[test]
    fn corrupt_file_is_an_error_naming_the_file() {
        let path = temp_file("state.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"{not json").unwrap();
        let error = read::<Vec<u32>>(&path).unwrap_err();
        assert!(error.contains("state.json is corrupt"));
    }
}
