//! Folders of the pages' browser data. They are separate from the application's own webview data,
//! so a web page never shares a browser process, cookies or storage with the interface.

use super::protocol::Profile;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use uuid::Uuid;

/// Private pages live in memory, but the engine leaves files for its process and an empty folder
/// for each page. Every run of the app has its own folder and removes those of earlier runs.
fn sweep_private(root: &Path) {
    for (name, path) in folders(root) {
        if name.starts_with("private-") {
            // Fails while another copy of the app uses the folder, which then keeps it.
            // ast-grep-ignore: rust-rename-without-fsync -- marks a folder for removal, replaces nothing
            let _ = fs::rename(path, root.join(name.replacen("private", "old", 1)));
        }
    }
    for (name, path) in folders(root) {
        if name.starts_with("old-") {
            let _ = fs::remove_dir_all(path);
        }
    }
}

fn folders(root: &Path) -> impl Iterator<Item = (String, PathBuf)> {
    fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.path())))
}

/// The data folder for a page. Persistent profiles belong to one Host, named by its environment.
pub(super) fn folder(root: &Path, environment_id: &str, profile: &Profile) -> Option<PathBuf> {
    let Profile::Persistent { id } = profile else {
        static RUN: OnceLock<String> = OnceLock::new();
        let run = RUN.get_or_init(|| {
            sweep_private(root);
            format!("private-{}", Uuid::new_v4())
        });
        return Some(root.join(run));
    };
    let plain = |id: &str| {
        !id.is_empty()
            && id.len() <= 128
            && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    };
    plain(environment_id).then(|| {
        root.join("profiles")
            .join(environment_id)
            .join(id.to_string())
    })
}

/// Deletes the data of profiles the owner removed. Only folders this module names are touched.
pub(super) fn prune(root: &Path, environment_id: &str, keep: &[Uuid]) {
    let Some(parent) = folder(
        root,
        environment_id,
        &Profile::Persistent { id: Uuid::nil() },
    )
    .and_then(|path| path.parent().map(Path::to_owned)) else {
        return;
    };
    for (name, path) in folders(&parent) {
        if Uuid::parse_str(&name).is_ok_and(|id| !keep.contains(&id)) {
            let _ = fs::remove_dir_all(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_folders_of_earlier_runs_are_removed() {
        let root = tempfile::tempdir().unwrap();
        for name in ["private-1/EBWebView", "old-2/EBWebView", "profiles/env"] {
            fs::create_dir_all(root.path().join(name)).unwrap();
        }
        sweep_private(root.path());
        let left: Vec<String> = folders(root.path()).map(|(name, _)| name).collect();
        assert_eq!(left, ["profiles"]);
    }

    #[test]
    fn removed_profiles_lose_their_data_and_nothing_else_does() {
        let root = tempfile::tempdir().unwrap();
        let (kept, removed) = (Uuid::new_v4(), Uuid::new_v4());
        let at = |environment: &str, id| {
            folder(root.path(), environment, &Profile::Persistent { id }).unwrap()
        };
        for path in [
            at("env-1", kept),
            at("env-1", removed),
            at("env-2", removed),
            root.path().join("profiles/env-1/notes"),
        ] {
            fs::create_dir_all(path.join("EBWebView")).unwrap();
        }
        prune(root.path(), "env-1", &[kept]);
        assert!(at("env-1", kept).exists());
        assert!(!at("env-1", removed).exists());
        assert!(at("env-2", removed).exists());
        assert!(root.path().join("profiles/env-1/notes").exists());
    }

    #[test]
    fn an_environment_name_cannot_leave_the_profiles_folder() {
        let profile = Profile::Persistent { id: Uuid::nil() };
        for bad in ["", "..", "a/b", "a\\b", "C:"] {
            assert_eq!(folder(Path::new("root"), bad, &profile), None, "{bad}");
        }
    }
}
