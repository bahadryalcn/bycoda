//! Native filesystem grants. Renderer paths propose access; only native chooser,
//! drop/clipboard results, produced assets, or an explicit native consent can grant it.
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Grant {
    path: PathBuf,
    selected: PathBuf,
    directory: bool,
    writable: bool,
}

const RECOVERIES_FILE: &str = "recoveries.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RecoveryKind {
    Mode,
    Grants,
}

/// A registry file that was corrupt and moved to its quarantine copy. The notice
/// stays until the owner dismisses it; the copy itself is never deleted.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileAccessRecovery {
    id: String,
    kind: RecoveryKind,
    quarantine: PathBuf,
}

impl FileAccessRecovery {
    fn new(kind: RecoveryKind, quarantine: PathBuf) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            kind,
            quarantine,
        }
    }
}

struct Registry {
    mode: FileAccessMode,
    persistent: Vec<Grant>,
    transient: Vec<Grant>,
    protected: PathBuf,
    recoveries: Vec<FileAccessRecovery>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FileAccessMode {
    #[default]
    Unconfigured,
    AllFiles,
    SelectedFolders,
}

pub(crate) struct FileAccess {
    registry: Mutex<Registry>,
    approval: Mutex<()>,
    denied: Mutex<HashSet<PathBuf>>,
}

// Canonicalize the existing ancestor as well as every existing symlink. New files
// and their missing parent folders never turn '..' or a dangling link into a grant.
pub(crate) fn canonical_target(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("File access requires an absolute path without parent traversal".into());
    }
    let mut ancestor = path;
    let mut missing = Vec::new();
    loop {
        match std::fs::symlink_metadata(ancestor) {
            Ok(_) => break,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                missing.push(
                    ancestor
                        .file_name()
                        .ok_or("Invalid file path")?
                        .to_os_string(),
                );
                ancestor = ancestor.parent().ok_or("Invalid file path")?;
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    // A dangling symlink reaches this call and fails closed.
    let mut result = std::fs::canonicalize(ancestor).map_err(|error| error.to_string())?;
    for component in missing.into_iter().rev() {
        result.push(component);
    }
    Ok(result)
}

/// True when `parent` already grants everything `child` grants: a directory
/// grant at or above the child's path, with write access if the child has it.
fn covers(parent: &Grant, child: &Grant) -> bool {
    parent.directory
        && (parent.writable || !child.writable)
        && normalized(&child.path).starts_with(normalized(&parent.path))
}

/// Returns the grant list with `granted` added, or `None` when an existing grant
/// already covers it. A new directory grant absorbs the grants it covers, so
/// the list does not grow with redundant entries under one folder.
fn coalesced(grants: &[Grant], granted: Grant) -> Option<Vec<Grant>> {
    if grants.iter().any(|old| covers(old, &granted)) {
        return None;
    }
    let mut next: Vec<Grant> = grants
        .iter()
        .filter(|old| !covers(&granted, old))
        .cloned()
        .collect();
    next.push(granted);
    Some(next)
}

fn normalized(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy().replace('/', "\\");
        let text = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{unc}")
        } else {
            text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
        };
        PathBuf::from(text)
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

// Alias matching is conservative: a case-insensitive apparent descent may
// reject an escape, but never grants authority. Canonical allow boundaries
// preserve filesystem case so case-sensitive NTFS siblings stay distinct.
fn alias_key(path: &Path) -> PathBuf {
    let path = normalized(path);
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path
    }
}

pub(crate) fn durable_write(file: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let parent = file.parent().ok_or("Missing registry directory")?;
    let next = parent.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> std::io::Result<()> {
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&next)?;
        output.write_all(bytes)?;
        output.sync_all()?;
        drop(output);
        std::fs::rename(&next, file)?;
        #[cfg(unix)]
        std::fs::File::open(parent)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&next);
    }
    result.map_err(|error| error.to_string())
}
fn link_quarantine(source: &Path, destination: &Path) -> std::io::Result<()> {
    std::fs::hard_link(source, destination)
}

/// A loaded registry file. `quarantine` is set only when the file was corrupt and
/// its evidence was moved aside; a missing file loads the default with no notice.
struct Loaded<T> {
    value: T,
    quarantine: Option<PathBuf>,
}

// Called during initialization before the registry is published. Mutations after
// initialization are serialized by FileAccess::registry.
fn read_recoverable<T>(
    path: &Path,
    description: &str,
    parse: impl Fn(&[u8]) -> Result<T, String>,
    default: impl Fn() -> T,
) -> Result<Loaded<T>, String> {
    for _ in 0..4 {
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Loaded {
                    value: default(),
                    quarantine: None,
                })
            }
            Err(error) => return Err(format!("{description} could not be read: {error}")),
        };
        match parse(&bytes) {
            Ok(value) => {
                return Ok(Loaded {
                    value,
                    quarantine: None,
                })
            }
            Err(reason) => {
                // Reload when another writer replaced the observed bytes. Never
                // intentionally quarantine a replacement we have not parsed.
                match std::fs::read(path) {
                    Ok(current) if current != bytes => continue,
                    Ok(_) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(error) => {
                        return Err(format!("{description} could not be rechecked: {error}"))
                    }
                }
                let name = path
                    .file_name()
                    .ok_or("Missing registry file name")?
                    .to_string_lossy();
                let quarantine =
                    path.with_file_name(format!("{name}.corrupt-{}", uuid::Uuid::new_v4()));
                // Reserve a unique recovery name, sync it, then recheck before unlink.
                link_quarantine(path, &quarantine)
                    .map_err(|error| format!("{description} quarantine failed: {error}"))?;
                let evidence = std::fs::OpenOptions::new()
                    .read(true)
                    .write(cfg!(windows))
                    .open(&quarantine)
                    .map_err(|error| format!("{description} quarantine sync failed: {error}"))?;
                evidence
                    .sync_all()
                    .map_err(|error| format!("{description} quarantine sync failed: {error}"))?;
                #[cfg(unix)]
                std::fs::File::open(path.parent().ok_or("Missing registry directory")?)
                    .and_then(|dir| dir.sync_all())
                    .map_err(|error| format!("{description} quarantine sync failed: {error}"))?;
                match std::fs::read(path) {
                    Ok(current) if current == bytes => {
                        std::fs::remove_file(path)
                            .map_err(|error| format!("{description} quarantine failed: {error}"))?;
                        #[cfg(unix)]
                        std::fs::File::open(path.parent().ok_or("Missing registry directory")?)
                            .and_then(|dir| dir.sync_all())
                            .map_err(|error| {
                                format!("{description} quarantine sync failed: {error}")
                            })?;
                        log::warn!(
                            "{description} was corrupt ({reason}); recovery copy: {}",
                            quarantine.display()
                        );
                        return Ok(Loaded {
                            value: default(),
                            quarantine: Some(quarantine),
                        });
                    }
                    Ok(_) => continue,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(error) => {
                        return Err(format!("{description} could not be rechecked: {error}"))
                    }
                }
            }
        }
    }
    Err(format!("{description} changed during recovery"))
}
impl Registry {
    fn open(protected: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&protected).map_err(|error| error.to_string())?;
        let protected = canonical_target(&protected)?;
        // shortcut: a corrupt notice list is quarantined and logged only, so its own
        // corruption is not shown as a notice; the copy still stays on disk.
        let mut recoveries: Vec<FileAccessRecovery> = read_recoverable(
            &protected.join(RECOVERIES_FILE),
            "File access recovery notices",
            |bytes| serde_json::from_slice(bytes).map_err(|error| error.to_string()),
            Vec::new,
        )?
        .value;
        let mode = read_recoverable(
            &protected.join("access-mode.json"),
            "File access mode",
            |bytes| serde_json::from_slice(bytes).map_err(|error| error.to_string()),
            || FileAccessMode::Unconfigured,
        )?;
        let grants = read_recoverable(
            &protected.join("grants.json"),
            "File permissions",
            |bytes| {
                let grants: Vec<Grant> =
                    serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
                if grants.iter().any(|grant| {
                    !grant.path.is_absolute()
                        || grant
                            .path
                            .components()
                            .any(|part| matches!(part, Component::ParentDir))
                }) {
                    return Err("Invalid saved file permission".into());
                }
                Ok(grants)
            },
            Vec::new,
        )?;
        let fresh: Vec<FileAccessRecovery> = [
            (RecoveryKind::Mode, mode.quarantine),
            (RecoveryKind::Grants, grants.quarantine),
        ]
        .into_iter()
        .filter_map(|(kind, quarantine)| quarantine.map(|path| FileAccessRecovery::new(kind, path)))
        .collect();
        let recorded = !fresh.is_empty();
        recoveries.extend(fresh);
        let registry = Self {
            mode: mode.value,
            persistent: grants.value,
            transient: Vec::new(),
            protected,
            recoveries,
        };
        if recorded {
            // A notice that cannot be made durable fails startup rather than letting
            // the next launch silently forget the quarantined grants.
            registry.save_recoveries()?;
        }
        Ok(registry)
    }

    fn mode_recovery_pending(&self) -> bool {
        self.recoveries
            .iter()
            .any(|recovery| recovery.kind == RecoveryKind::Mode)
    }

    /// An owner review is always allowed. The automatic first-run prompt stays off
    /// while a corrupt saved choice is unacknowledged: the app fails closed and waits.
    fn consent_prompt_allowed(&self, review: bool) -> bool {
        review || (self.mode == FileAccessMode::Unconfigured && !self.mode_recovery_pending())
    }

    fn save_recoveries(&self) -> Result<(), String> {
        let bytes = serde_json::to_vec(&self.recoveries).map_err(|error| error.to_string())?;
        durable_write(&self.protected.join(RECOVERIES_FILE), &bytes)
    }

    // Dismissing removes only the notice. The quarantine copy is evidence and stays.
    fn dismiss_recovery(&mut self, id: &str) -> Result<(), String> {
        let next: Vec<FileAccessRecovery> = self
            .recoveries
            .iter()
            .filter(|recovery| recovery.id != id)
            .cloned()
            .collect();
        if next.len() == self.recoveries.len() {
            return Ok(());
        }
        let previous = std::mem::replace(&mut self.recoveries, next);
        if let Err(error) = self.save_recoveries() {
            self.recoveries = previous;
            return Err(error);
        }
        Ok(())
    }

    fn blocked(&self, path: &Path, mutation: bool) -> bool {
        let path = normalized(path);
        let protected = normalized(&self.protected);
        path.starts_with(&protected) || (mutation && protected.starts_with(&path))
    }

    fn allowed(&self, path: &Path, mutation: bool) -> bool {
        if self.blocked(path, mutation) {
            return false;
        }
        if self.mode == FileAccessMode::AllFiles {
            return true;
        }
        let path = normalized(path);
        self.persistent.iter().chain(&self.transient).any(|grant| {
            let granted = normalized(&grant.path);
            (!mutation || grant.writable)
                && (path == granted || (grant.directory && path.starts_with(granted)))
        })
    }

    fn escaped_existing_grant(&self, original: &Path, canonical: &Path) -> bool {
        if self.mode == FileAccessMode::AllFiles {
            return false;
        }
        let original = alias_key(original);
        let canonical = normalized(canonical);
        self.persistent.iter().chain(&self.transient).any(|grant| {
            let root = normalized(&grant.path);
            grant.directory
                && (original.starts_with(alias_key(&grant.path))
                    || original.starts_with(alias_key(&grant.selected)))
                && !canonical.starts_with(&root)
        })
    }

    fn save(&self, grants: &[Grant]) -> Result<(), String> {
        let file = self.protected.join("grants.json");
        let bytes = serde_json::to_vec(grants).map_err(|error| error.to_string())?;
        durable_write(&file, &bytes)
    }

    fn revoke_full_access(&mut self) -> Result<FileAccessMode, String> {
        if self.mode == FileAccessMode::AllFiles {
            self.set_mode(FileAccessMode::SelectedFolders)?;
        }
        Ok(self.mode)
    }

    fn set_mode(&mut self, mode: FileAccessMode) -> Result<(), String> {
        let bytes = serde_json::to_vec(&mode).map_err(|error| error.to_string())?;
        durable_write(&self.protected.join("access-mode.json"), &bytes)?;
        self.mode = mode;
        Ok(())
    }
    fn grant(&mut self, path: &Path, directory: bool, persistent: bool) -> Result<(), String> {
        self.grant_access(path, directory, persistent, true)
    }

    fn grant_access(
        &mut self,
        path: &Path,
        directory: bool,
        persistent: bool,
        writable: bool,
    ) -> Result<(), String> {
        let selected = path.to_path_buf();
        let path = canonical_target(path)?;
        if self.blocked(&path, false) {
            return Err("The file permission registry is private".into());
        }
        if directory && !path.is_dir() {
            return Err("Selected folder does not exist".into());
        }
        let granted = Grant {
            path,
            selected,
            directory,
            writable,
        };
        if persistent {
            if let Some(next) = coalesced(&self.persistent, granted) {
                self.save(&next)?;
                self.persistent = next;
            }
        } else if let Some(next) = coalesced(&self.transient, granted) {
            self.transient = next;
        }
        Ok(())
    }

    fn consent(
        &mut self,
        path: &Path,
        directory: bool,
        confirm: impl FnOnce() -> bool,
    ) -> Result<(), String> {
        let canonical = canonical_target(path)?;
        if self.blocked(&canonical, false) || self.escaped_existing_grant(path, &canonical) {
            return Err("File path is outside the approved folder".into());
        }
        if self.allowed(&canonical, true) {
            return Ok(());
        }
        if !confirm() {
            return Err("File access was not approved".into());
        }
        self.grant(path, directory, true)
    }

    fn revoke(&mut self, path: &Path) -> Result<(), String> {
        let path = normalized(&canonical_target(path)?);
        let next: Vec<_> = self
            .persistent
            .iter()
            .filter(|grant| !normalized(&grant.path).starts_with(&path))
            .cloned()
            .collect();
        self.save(&next)?;
        self.persistent = next;
        self.transient
            .retain(|grant| !normalized(&grant.path).starts_with(&path));
        Ok(())
    }
}

pub(crate) fn init(app: &AppHandle) -> Result<(), String> {
    let registry = Registry::open(
        app.path()
            .app_data_dir()
            .map_err(|error| error.to_string())?
            .join("file-permissions"),
    )?;
    app.manage(FileAccess {
        registry: Mutex::new(registry),
        approval: Mutex::new(()),
        denied: Mutex::new(HashSet::new()),
    });
    let handle = app.clone();
    // This plugin scope can only be extended by native dialogs and drop events:
    // no fs frontend permissions are exposed in the application capability.
    app.fs_scope().listen(move |event| {
        let result = match event {
            tauri::scope::fs::Event::PathAllowed(path) => {
                grant_native(&handle, path, path.is_dir(), true)
            }
            tauri::scope::fs::Event::PathForbidden(path) => revoke_native(&handle, path),
        };
        if let Err(error) = result {
            log::warn!("Native file permission update failed: {error}");
        }
    });
    Ok(())
}

// A fixed native storage directory must not become authority through a symlink.
pub(crate) fn produced_target(path: &Path, base: &Path, storage: &str) -> Result<PathBuf, String> {
    let root = std::fs::canonicalize(base)
        .map_err(|e| e.to_string())?
        .join(storage);
    let candidate = canonical_target(path)?;
    if !normalized(&candidate).starts_with(normalized(&root)) {
        return Err("Native asset path escaped its storage directory".into());
    }
    Ok(candidate)
}

pub(crate) fn grant_produced_file(
    app: &AppHandle,
    path: &Path,
    base: &Path,
    storage: &str,
) -> Result<(), String> {
    produced_target(path, base, storage)?;
    grant_native(app, path, false, false)
}

// Called only by native producers, never registered as a renderer command.
pub(crate) fn grant_native(
    app: &AppHandle,
    path: &Path,
    directory: bool,
    persist: bool,
) -> Result<(), String> {
    app.state::<FileAccess>()
        .registry
        .lock()
        .map_err(|_| "File permissions are unavailable")?
        .grant(path, directory, persist)
}

pub(crate) fn grant_readonly_native(app: &AppHandle, path: &Path) -> Result<(), String> {
    app.state::<FileAccess>()
        .registry
        .lock()
        .map_err(|_| "File permissions are unavailable")?
        .grant_access(path, path.is_dir(), false, false)
}

fn revoke_native(app: &AppHandle, path: &Path) -> Result<(), String> {
    app.state::<FileAccess>()
        .registry
        .lock()
        .map_err(|_| "File permissions are unavailable")?
        .revoke(path)
}

pub(crate) fn check(app: &AppHandle, path: &Path, mutation: bool) -> Result<PathBuf, String> {
    let canonical = canonical_target(path)?;
    let state = app.state::<FileAccess>();
    let registry = state
        .registry
        .lock()
        .map_err(|_| "File permissions are unavailable")?;
    if registry.allowed(&canonical, mutation) && !registry.escaped_existing_grant(path, &canonical)
    {
        Ok(canonical)
    } else {
        Err("File path is outside the approved folder".into())
    }
}

pub(crate) fn authorize(app: &AppHandle, path: &Path, directory: bool) -> Result<(), String> {
    let state = app.state::<FileAccess>();
    let _approval = state
        .approval
        .lock()
        .map_err(|_| "File approval is unavailable")?;
    let canonical = canonical_target(path)?;
    {
        let registry = state
            .registry
            .lock()
            .map_err(|_| "File permissions are unavailable")?;
        if registry.blocked(&canonical, false) || registry.escaped_existing_grant(path, &canonical)
        {
            return Err("File path is outside the approved folder".into());
        }
        if registry.allowed(&canonical, true) {
            return Ok(());
        }
    }
    if state
        .denied
        .lock()
        .map_err(|_| "File approval is unavailable")?
        .contains(&normalized(&canonical))
    {
        return Err("File access was not approved".into());
    }
    let approved = crate::control::owner_approval::ask_focused(
        app,
        crate::control::owner_approval::Prompt {
            title: "File access",
            message: &(format!(
                "Allow bycoda to access this {}?\n\n{}",
                if directory {
                    "folder and its files"
                } else {
                    "file"
                },
                path.display()
            )),
            confirm: "Allow",
            cancel: "Cancel",
        },
    );
    if !approved {
        state
            .denied
            .lock()
            .map_err(|_| "File approval is unavailable")?
            .insert(normalized(&canonical));
    }
    let result = state
        .registry
        .lock()
        .map_err(|_| "File permissions are unavailable")?
        .consent(path, directory, || approved);
    result
}

// Unknown legacy/external files need native consent. Existing grants never widen
// to follow an escaping symlink, and denials return before any filesystem mutation.
pub(crate) fn require(app: &AppHandle, path: &Path, mutation: bool) -> Result<PathBuf, String> {
    if let Ok(canonical) = check(app, path, mutation) {
        return Ok(canonical);
    }
    // Reading an imported/clipboard source does not authorize editing it. A
    // writable upgrade requires an explicit folder selection and native consent.
    if mutation && check(app, path, false).is_ok() {
        return Err("Imported file access is read-only".into());
    }
    authorize(app, path, path.is_dir())?;
    check(app, path, mutation)
}

// The approval mutex, consent dialogs and registry writes block, so these
// commands run on the blocking pool instead of pinning a tokio worker.
#[tauri::command]
pub async fn authorize_project_path(app: AppHandle, path: String) -> Result<(), String> {
    crate::harness::run_blocking("authorize_project_path", move || {
        let path = crate::fs::expand_home(&path);
        if !path.is_dir() {
            return Err("Selected folder does not exist".into());
        }
        app.state::<FileAccess>()
            .denied
            .lock()
            .map_err(|_| "File approval is unavailable")?
            .remove(&normalized(&canonical_target(&path)?));
        authorize(&app, &path, true)
    })
    .await
}

#[tauri::command]
pub async fn revoke_file_access(app: AppHandle, path: String) -> Result<(), String> {
    crate::harness::run_blocking("revoke_file_access", move || {
        revoke_native(&app, &crate::fs::expand_home(&path))
    })
    .await
}

#[tauri::command]
pub fn get_file_access_mode(app: AppHandle) -> Result<FileAccessMode, String> {
    Ok(app
        .state::<FileAccess>()
        .registry
        .lock()
        .map_err(|_| "File permissions are unavailable")?
        .mode)
}

#[tauri::command]
pub fn get_file_access_recoveries(app: AppHandle) -> Result<Vec<FileAccessRecovery>, String> {
    let state = app.state::<FileAccess>();
    let recoveries = state
        .registry
        .lock()
        .map_err(|_| "File permissions are unavailable")?
        .recoveries
        .clone();
    Ok(recoveries)
}

#[tauri::command]
pub async fn dismiss_file_access_recovery(app: AppHandle, id: String) -> Result<(), String> {
    crate::harness::run_blocking("dismiss_file_access_recovery", move || {
        let state = app.state::<FileAccess>();
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "File permissions are unavailable")?;
        registry.dismiss_recovery(&id)
    })
    .await
}

// Native retains the fixed-text consent request; the owning application window answers it.
// The modal waits for the user, so it occupies a blocking-pool thread, never a tokio worker.
#[tauri::command]
pub async fn configure_file_access(
    app: AppHandle,
    review: bool,
    language: String,
    revoke_full_access: Option<bool>,
) -> Result<FileAccessMode, String> {
    crate::harness::run_blocking("configure_file_access", move || {
        configure_file_access_sync(&app, review, &language, revoke_full_access.unwrap_or(false))
    })
    .await
}

fn configure_file_access_sync(
    app: &AppHandle,
    review: bool,
    language: &str,
    revoke_full_access: bool,
) -> Result<FileAccessMode, String> {
    let state = app.state::<FileAccess>();
    let _approval = state
        .approval
        .lock()
        .map_err(|_| "File approval is unavailable")?;
    // Serialize with consent prompts. A stale revoke must never open a grant prompt.
    if revoke_full_access {
        return state
            .registry
            .lock()
            .map_err(|_| "File permissions are unavailable")?
            .revoke_full_access();
    }
    let (current, prompt_allowed) = {
        let registry = state
            .registry
            .lock()
            .map_err(|_| "File permissions are unavailable")?;
        (registry.mode, registry.consent_prompt_allowed(review))
    };
    if !prompt_allowed {
        return Ok(current);
    }
    let turkish = language == "tr";
    let approved = crate::control::owner_approval::ask_focused_result(
        app,
        crate::control::owner_approval::Prompt {
            title: if turkish {
                "Dosya erişimi"
            } else {
                "File access"
            },
            message: if turkish {
                "bycoda'nın bu bilgisayardaki tüm dosyalara, projelere ve skill'lere okuma ve düzenleme erişimine izin verilsin mi?\n\nSeçiminiz kalıcı olarak kaydedilir; her dosya veya klasör için tekrar onay istenmez. Ayarlar'da Dosya erişimi aramasıyla değiştirebilirsiniz. Ajanların komut çalıştırma izinleri ayrıca yapılandırılır."
            } else {
                "Allow bycoda to read and edit all files, projects and skills on this computer?\n\nThis choice is saved across app restarts, so you will not be asked for each file or folder. Search for File access in Settings to change it. Agent execution permissions are configured separately."
            },
            confirm: if turkish {
                "Tüm dosyalara izin ver"
            } else {
                "Allow all files"
            },
            cancel: if turkish {
                "Yalnızca seçilen klasörler"
            } else {
                "Selected folders only"
            },
        },
    )?;
    let mode = if approved {
        FileAccessMode::AllFiles
    } else {
        FileAccessMode::SelectedFolders
    };
    state
        .registry
        .lock()
        .map_err(|_| "File permissions are unavailable")?
        .set_mode(mode)?;
    state
        .denied
        .lock()
        .map_err(|_| "File approval is unavailable")?
        .clear();
    Ok(mode)
}

fn validate_copy_paths(
    from: &Path,
    to: &Path,
    check_path: &impl Fn(&Path, bool) -> Result<PathBuf, String>,
) -> Result<(), String> {
    fn visit(
        from: &Path,
        to: &Path,
        check_path: &impl Fn(&Path, bool) -> Result<PathBuf, String>,
        ancestors: &mut HashSet<PathBuf>,
    ) -> Result<(), String> {
        let metadata = std::fs::symlink_metadata(from).map_err(|error| error.to_string())?;
        if metadata.file_type().is_symlink() {
            // Copy the link itself, not its target or descendants. Authorize the
            // containing directory and the new link location.
            check_path(from.parent().ok_or("Link has no parent")?, false)?;
            check_path(to, true)?;
            return Ok(());
        }
        let source = check_path(from, false)?;
        check_path(to, true)?;
        if metadata.is_dir() {
            if !ancestors.insert(source.clone()) {
                return Err("Cannot copy a cyclic symbolic link".into());
            }
            for entry in std::fs::read_dir(from).map_err(|error| error.to_string())? {
                let entry = entry.map_err(|error| error.to_string())?;
                visit(
                    &entry.path(),
                    &to.join(entry.file_name()),
                    check_path,
                    ancestors,
                )?;
            }
            ancestors.remove(&source);
        }
        Ok(())
    }
    visit(from, to, check_path, &mut HashSet::new())
}

pub(crate) fn validate_copy_tree(app: &AppHandle, from: &Path, to: &Path) -> Result<(), String> {
    validate_copy_paths(from, to, &|path, mutation| check(app, path, mutation))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Tmp(PathBuf);
    impl Tmp {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Tmp, Registry, PathBuf) {
        let tmp =
            Tmp(std::env::temp_dir().join(format!("bycoda-file-access-{}", uuid::Uuid::new_v4())));
        std::fs::create_dir(tmp.path()).unwrap();
        let folder = tmp.path().join("project");
        std::fs::create_dir(&folder).unwrap();
        let registry = Registry::open(tmp.path().join("private")).unwrap();
        (tmp, registry, folder)
    }

    #[test]
    fn broad_consent_survives_restart_and_can_be_downgraded() {
        let (_tmp, mut registry, folder) = fixture();
        let target = canonical_target(&folder.join("new/file.txt")).unwrap();
        assert_eq!(registry.mode, FileAccessMode::Unconfigured);
        assert!(!registry.allowed(&target, false));
        registry.set_mode(FileAccessMode::AllFiles).unwrap();
        let mut restored = Registry::open(registry.protected.clone()).unwrap();
        assert!(restored.allowed(&target, false));
        assert!(restored.allowed(&target, true));
        assert!(!restored.allowed(&restored.protected.join("access-mode.json"), false));
        assert!(!restored.allowed(restored.protected.parent().unwrap(), true));
        restored.revoke_full_access().unwrap();
        let scoped = Registry::open(restored.protected.clone()).unwrap();
        assert_eq!(scoped.mode, FileAccessMode::SelectedFolders);
        assert!(!scoped.allowed(&target, false));
    }

    #[test]
    fn revoke_keeps_explicit_grants_and_never_configures_an_unset_mode() {
        let (_tmp, mut registry, folder) = fixture();
        assert_eq!(
            registry.revoke_full_access().unwrap(),
            FileAccessMode::Unconfigured
        );
        registry.grant(&folder, true, true).unwrap();
        registry.set_mode(FileAccessMode::AllFiles).unwrap();
        registry.revoke_full_access().unwrap();
        assert_eq!(
            registry.revoke_full_access().unwrap(),
            FileAccessMode::SelectedFolders
        );
        let restored = Registry::open(registry.protected.clone()).unwrap();
        assert!(restored.allowed(&canonical_target(&folder).unwrap(), true));
    }

    #[test]
    fn saved_scoped_choice_and_existing_grants_survive_restart() {
        let (_tmp, mut registry, folder) = fixture();
        registry.grant(&folder, true, true).unwrap();
        registry.set_mode(FileAccessMode::SelectedFolders).unwrap();
        let restored = Registry::open(registry.protected.clone()).unwrap();
        assert_eq!(restored.mode, FileAccessMode::SelectedFolders);
        assert!(restored.allowed(&canonical_target(&folder).unwrap(), true));
        assert!(!restored.allowed(
            &canonical_target(&folder.parent().unwrap().join("skills")).unwrap(),
            false
        ));
    }

    #[test]
    fn malformed_broad_consent_fails_closed() {
        let (_tmp, registry, _folder) = fixture();
        std::fs::write(registry.protected.join("access-mode.json"), "invalid").unwrap();
        let restored = Registry::open(registry.protected.clone()).unwrap();
        assert_eq!(restored.mode, FileAccessMode::Unconfigured);
        assert!(!restored.allowed(&canonical_target(&_folder).unwrap(), false));
    }

    #[test]
    fn missing_registry_files_report_no_recovery() {
        let (_tmp, registry, _folder) = fixture();
        let restored = Registry::open(registry.protected.clone()).unwrap();
        assert!(restored.recoveries.is_empty());
        assert!(restored.consent_prompt_allowed(false));
        assert!(!registry.protected.join(RECOVERIES_FILE).exists());
    }

    #[test]
    fn corrupt_registry_files_are_reported_until_dismissed_and_stay_closed() {
        let (_tmp, registry, folder) = fixture();
        std::fs::write(registry.protected.join("access-mode.json"), "invalid").unwrap();
        std::fs::write(registry.protected.join("grants.json"), "{").unwrap();
        let mut restored = Registry::open(registry.protected.clone()).unwrap();
        assert_eq!(restored.recoveries.len(), 2);
        assert!(restored.mode_recovery_pending());
        // Fail closed: the corrupt saved mode grants nothing and no first-run prompt runs.
        assert_eq!(restored.mode, FileAccessMode::Unconfigured);
        assert!(!restored.consent_prompt_allowed(false));
        assert!(restored.consent_prompt_allowed(true));
        assert!(!restored.allowed(&canonical_target(&folder).unwrap(), false));
        for recovery in &restored.recoveries {
            assert!(recovery.quarantine.exists());
        }
        let pending = restored.recoveries.clone();
        assert_eq!(
            Registry::open(registry.protected.clone())
                .unwrap()
                .recoveries,
            pending
        );
        restored.dismiss_recovery(&pending[0].id).unwrap();
        // Dismissal removes the notice only; the evidence copy is never deleted.
        assert!(pending[0].quarantine.exists());
        let after = Registry::open(registry.protected.clone()).unwrap();
        assert_eq!(after.recoveries, pending[1..].to_vec());
        assert!(!after.mode_recovery_pending());
        assert!(after.consent_prompt_allowed(false));
    }

    #[test]
    fn dismissing_an_unknown_notice_changes_nothing() {
        let (_tmp, registry, _folder) = fixture();
        std::fs::write(registry.protected.join("grants.json"), "{").unwrap();
        let mut restored = Registry::open(registry.protected.clone()).unwrap();
        let before = restored.recoveries.clone();
        restored.dismiss_recovery("not-a-notice").unwrap();
        assert_eq!(restored.recoveries, before);
    }

    #[test]
    fn corrupt_grants_are_quarantined_and_new_consent_survives_restart() {
        for bytes in ["", "{", "[{}]", "[{\"path\":\"relative\",\"selected\":\"relative\",\"directory\":true,\"writable\":true}]"] {
            let (_tmp, registry, folder) = fixture();
            let path = registry.protected.join("grants.json");
            std::fs::write(&path, bytes).unwrap();
            let mut restored = Registry::open(registry.protected.clone()).unwrap();
            assert!(!restored.allowed(&canonical_target(&folder).unwrap(), false));
            let copies: Vec<_> = std::fs::read_dir(&registry.protected)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.to_string_lossy().contains(".corrupt-"))
                .collect();
            assert_eq!(copies.len(), 1);
            assert_eq!(std::fs::read(&copies[0]).unwrap(), bytes.as_bytes());
            restored.grant(&folder, true, true).unwrap();
            assert!(Registry::open(registry.protected.clone()).unwrap().allowed(&canonical_target(&folder).unwrap(), true));
        }
    }

    #[test]
    fn recovery_reloads_changed_valid_file_before_quarantine() {
        let (_tmp, registry, _folder) = fixture();
        let path = registry.protected.join("grants.json");
        std::fs::write(&path, b"broken").unwrap();
        let replaced = std::cell::Cell::new(false);
        let grants = read_recoverable(
            &path,
            "File permissions",
            |bytes| {
                if !replaced.replace(true) {
                    std::fs::write(&path, b"[]").unwrap();
                }
                serde_json::from_slice::<Vec<Grant>>(bytes).map_err(|e| e.to_string())
            },
            Vec::new,
        )
        .unwrap()
        .value;
        assert!(grants.is_empty());
        assert_eq!(std::fs::read(&path).unwrap(), b"[]");
        assert_eq!(std::fs::read_dir(registry.protected).unwrap().count(), 1);
    }

    #[test]
    fn repeated_replacement_stops_recovery_without_removing_file() {
        let (_tmp, registry, _folder) = fixture();
        let path = registry.protected.join("grants.json");
        std::fs::write(&path, b"broken").unwrap();
        let attempts = std::cell::Cell::new(0);
        let result = read_recoverable(
            &path,
            "File permissions",
            |_| {
                let next = attempts.get() + 1;
                attempts.set(next);
                std::fs::write(&path, format!("broken-{next}")).unwrap();
                Err::<Vec<Grant>, _>("invalid".into())
            },
            Vec::new,
        );
        assert!(matches!(result, Err(error) if error.contains("changed during recovery")));
        assert_eq!(attempts.get(), 4);
        assert_eq!(std::fs::read(&path).unwrap(), b"broken-4");
    }
    #[test]
    fn quarantine_collision_and_failure_preserve_existing_evidence() {
        let (_tmp, registry, _folder) = fixture();
        let source = registry.protected.join("grants.json");
        let destination = registry.protected.join("grants.json.corrupt-existing");
        std::fs::write(&source, b"broken").unwrap();
        std::fs::write(&destination, b"earlier evidence").unwrap();
        assert!(link_quarantine(&source, &destination).is_err());
        assert_eq!(std::fs::read(&source).unwrap(), b"broken");
        assert_eq!(std::fs::read(&destination).unwrap(), b"earlier evidence");
        assert!(
            link_quarantine(&source, &registry.protected.join("missing").join("copy")).is_err()
        );
        assert_eq!(std::fs::read(&source).unwrap(), b"broken");
    }
    #[test]
    fn failed_write_retains_existing_destination() {
        let (_tmp, registry, _folder) = fixture();
        let destination = registry.protected.join("grants.json");
        std::fs::create_dir(&destination).unwrap();
        assert!(durable_write(&destination, b"[]").is_err());
        assert!(destination.is_dir());
        assert_eq!(std::fs::read_dir(registry.protected).unwrap().count(), 1);
    }
    #[test]
    fn denial_does_not_grant_or_write_permissions() {
        let (_tmp, mut registry, folder) = fixture();
        assert!(registry.consent(&folder, true, || false).is_err());
        assert!(!registry.allowed(&canonical_target(&folder).unwrap(), true));
        assert!(!registry.protected.join("grants.json").exists());
    }

    #[test]
    fn native_selected_file_is_exact_and_folder_survives_restore_and_revocation() {
        let (_tmp, mut registry, folder) = fixture();
        let file = folder.join("chosen.txt");
        std::fs::write(&file, "chosen").unwrap();
        registry.grant(&file, false, true).unwrap();
        assert!(registry.allowed(&canonical_target(&file).unwrap(), false));
        assert!(!registry.allowed(&canonical_target(&folder.join("other.txt")).unwrap(), false));
        registry.consent(&folder, true, || true).unwrap();
        let mut restored = Registry::open(registry.protected.clone()).unwrap();
        assert!(restored.allowed(
            &canonical_target(&folder.join("new/deep/file.txt")).unwrap(),
            true
        ));
        restored.revoke(&folder).unwrap();
        let revoked = Registry::open(registry.protected.clone()).unwrap();
        assert!(!revoked.allowed(&canonical_target(&file).unwrap(), false));
    }

    #[test]
    fn native_import_grants_cannot_modify_the_original_transcript() {
        let (_tmp, mut registry, folder) = fixture();
        let file = folder.join("transcript.jsonl");
        std::fs::write(&file, "transcript").unwrap();
        registry.grant_access(&file, false, false, false).unwrap();
        let file = canonical_target(&file).unwrap();
        assert!(registry.allowed(&file, false));
        assert!(!registry.allowed(&file, true));
    }

    #[test]
    fn explicitly_selecting_a_readonly_folder_requires_consent_to_upgrade() {
        let (_tmp, mut registry, folder) = fixture();
        registry.grant_access(&folder, true, false, false).unwrap();
        assert!(registry.consent(&folder, true, || false).is_err());
        assert!(!registry.allowed(&canonical_target(&folder).unwrap(), true));
        let prompted = std::cell::Cell::new(false);
        registry
            .consent(&folder, true, || {
                prompted.set(true);
                true
            })
            .unwrap();
        assert!(prompted.get());
        assert!(registry.allowed(&canonical_target(&folder).unwrap(), true));
    }

    #[test]
    fn malformed_permissions_fail_closed_and_registry_cannot_grant_itself() {
        let (_tmp, mut registry, _folder) = fixture();
        assert!(registry
            .grant(&registry.protected.clone(), true, true)
            .is_err());
        std::fs::write(registry.protected.join("grants.json"), "invalid").unwrap();
        let restored = Registry::open(registry.protected.clone()).unwrap();
        assert_eq!(restored.mode, FileAccessMode::Unconfigured);
        assert!(!restored.allowed(&canonical_target(&_folder).unwrap(), false));
    }

    #[test]
    fn native_asset_paths_cannot_authorize_siblings_or_private_registry() {
        let (_tmp, registry, folder) = fixture();
        assert!(produced_target(&folder.join("assets/new.txt"), &folder, "assets").is_ok());
        assert!(
            produced_target(&registry.protected.join("grants.json"), &folder, "assets").is_err()
        );
        assert!(produced_target(&folder.join("other.txt"), &folder, "assets").is_err());
    }

    #[test]
    fn missing_parent_paths_stay_inside_grant_and_traversal_is_rejected() {
        let (_tmp, mut registry, folder) = fixture();
        registry.grant(&folder, true, false).unwrap();
        assert!(registry.allowed(
            &canonical_target(&folder.join("new/deep/file.txt")).unwrap(),
            true
        ));
        assert!(canonical_target(&folder.join("../private/grants.json")).is_err());
    }

    #[test]
    fn copy_preflight_rejects_an_ungranted_child_before_destination_creation() {
        let (_tmp, mut registry, folder) = fixture();
        let source = folder.join("source");
        let destination = folder.join("destination");
        std::fs::create_dir(&source).unwrap();
        std::fs::create_dir(&destination).unwrap();
        std::fs::write(source.join("private.txt"), "secret").unwrap();
        registry.grant(&source, false, false).unwrap();
        registry.grant(&destination, true, false).unwrap();
        let target = destination.join("copy");
        let result = validate_copy_paths(&source, &target, &|path, mutation| {
            let canonical = canonical_target(path)?;
            if registry.allowed(&canonical, mutation) {
                Ok(canonical)
            } else {
                Err("denied".into())
            }
        });
        assert!(result.is_err());
        assert!(!target.exists());
    }

    #[cfg(windows)]
    #[test]
    fn windows_canonical_boundaries_preserve_case_and_strip_verbatim_prefixes() {
        let (_tmp, mut registry, folder) = fixture();
        let upper = folder.join("Foo");
        std::fs::create_dir(&upper).unwrap();
        registry.grant(&upper, true, false).unwrap();
        let canonical = canonical_target(&upper).unwrap();
        let sibling = canonical.parent().unwrap().join("foo").join("secret.txt");
        assert!(!registry.allowed(&sibling, true));
        let lower = upper.parent().unwrap().join("foo");
        match std::fs::create_dir(&lower) {
            Ok(()) => assert!(!registry.allowed(&canonical_target(&lower).unwrap(), true)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                // This fixture volume is case-insensitive; distinct canonical
                // path input above still proves the policy cannot case-fold.
            }
            Err(error) => panic!("case-sensitive fixture failed: {error}"),
        }
        assert_eq!(
            normalized(Path::new(r"\\?\UNC\server\share\Foo")),
            PathBuf::from(r"\\server\share\Foo")
        );
        assert_ne!(
            normalized(Path::new(r"C:\Foo")),
            normalized(Path::new(r"C:\foo"))
        );
        let mixed = PathBuf::from(upper.to_string_lossy().to_uppercase());
        assert_eq!(canonical_target(&mixed).unwrap(), canonical);
        assert!(registry.allowed(&canonical_target(&mixed).unwrap(), true));
    }

    #[cfg(windows)]
    #[test]
    fn windows_junction_escape_and_missing_target_are_denied() {
        use std::os::windows::process::CommandExt;
        let (tmp, mut registry, folder) = fixture();
        let outside = tmp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        let create_junction = |link: &Path, target: &Path| {
            let status = std::process::Command::new("cmd.exe")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .creation_flags(0x08000000)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        };
        create_junction(&folder.join("escape"), &outside);
        create_junction(&folder.join("dangling"), &tmp.path().join("missing"));
        // Native asset provenance must reject the same junction even before a grant exists.
        assert!(produced_target(&folder.join("escape/new.txt"), &folder, "escape").is_err());
        assert!(produced_target(&folder.join("assets/new/deep.txt"), &folder, "assets").is_ok());
        registry.grant(&folder, true, false).unwrap();
        let requested = folder.join("escape/new/deep/file.txt");
        let canonical = canonical_target(&requested).unwrap();
        assert!(!registry.allowed(&canonical, true));
        assert!(registry.escaped_existing_grant(&requested, &canonical));
        assert!(canonical_target(&folder.join("dangling/new.txt")).is_err());
        let destination = folder.join("copy");
        let visited = std::cell::RefCell::new(Vec::new());
        // Copy recreates link entries without traversing their targets. Direct
        // reads through the escaping or dangling junction remain denied above.
        assert!(
            validate_copy_paths(&folder, &destination, &|path, mutation| {
                visited.borrow_mut().push(path.to_path_buf());
                let canonical = canonical_target(path)?;
                if registry.allowed(&canonical, mutation) {
                    Ok(canonical)
                } else {
                    Err("denied".into())
                }
            })
            .is_ok()
        );
        assert!(visited
            .borrow()
            .iter()
            .all(|path| path.starts_with(&folder)));
        assert!(!destination.exists());
    }

    #[cfg(unix)]
    #[test]
    fn symlink_escape_and_dangling_links_are_denied() {
        let (tmp, mut registry, folder) = fixture();
        let outside = tmp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, folder.join("escape")).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("missing"), folder.join("dangling")).unwrap();
        registry.grant(&folder, true, false).unwrap();
        let requested = folder.join("escape/new.txt");
        let canonical = canonical_target(&requested).unwrap();
        assert!(!registry.allowed(&canonical, true));
        assert!(registry.escaped_existing_grant(&requested, &canonical));
        assert!(canonical_target(&folder.join("dangling/new.txt")).is_err());
    }
}
