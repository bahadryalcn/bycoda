use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::dirs_home;
use crate::fs::expand_home;

const MAX_SKILLS: usize = 5_000;
const MAX_FRONTMATTER_BYTES: usize = 16 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillPolicy {
    pub disabled_names: Vec<String>,
    pub disabled_paths: Vec<String>,
}

static SKILL_POLICY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

struct SkillPolicyFileLock {
    database: rusqlite::Connection,
    path: PathBuf,
}
impl Drop for SkillPolicyFileLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        let _ = self.database.execute_batch("ROLLBACK");
    }
}
fn lock_policy(file: &Path) -> Result<SkillPolicyFileLock, String> {
    let parent = file.parent().ok_or("Invalid skill policy location")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let path = parent.join("skill-policy.lock");
    let marker = "bycoda-sqlite-policy-lock-v1\n";
    // The host uses the same process lock. Keep this file so every writer locks
    // the same inode; SQLite releases the lock even after an abrupt exit.
    let database = rusqlite::Connection::open(parent.join("skill-policy-lock.sqlite3"))
        .map_err(|e| e.to_string())?;
    database
        .busy_timeout(std::time::Duration::ZERO)
        .map_err(|e| e.to_string())?;
    database.execute_batch("BEGIN IMMEDIATE").map_err(|_| {
        "Another skill preference save is in progress. Try again after it finishes."
    })?;
    if path.exists() {
        // The acquired SQLite lock proves a v1 marker was abandoned. An old
        // anonymous sentinel cannot be safely distinguished from a live owner.
        if std::fs::read_to_string(&path).map_err(|e| e.to_string())? != marker {
            return Err("Another skill preference save is in progress. A legacy lock remains; close legacy writers and verify its owner before recovery.".into());
        }
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    let temporary = parent.join(format!("skill-policy-lock-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&temporary, marker).map_err(|e| e.to_string())?;
    // Publish initialized metadata exclusively, retaining exclusion with older
    // writers without a crash window that could produce an empty new sentinel.
    let result = std::fs::hard_link(&temporary, &path);
    let _ = std::fs::remove_file(&temporary);
    result.map_err(|e| e.to_string())?;
    Ok(SkillPolicyFileLock { database, path })
}

fn policy_file() -> Result<PathBuf, String> {
    Ok(
        PathBuf::from(dirs_home().ok_or("Home directory is unavailable")?)
            .join(".bycoda-host")
            .join("skill-policy.json"),
    )
}

fn read_policy(file: &Path) -> Result<SkillPolicy, String> {
    match std::fs::read(file) {
        Ok(bytes) => {
            let policy: SkillPolicy = serde_json::from_slice(&bytes)
                .map_err(|_| "Could not read bycoda skill restrictions")?;
            validate_policy(&policy)?;
            Ok(policy)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !policy_exists(file)? => {
            Ok(SkillPolicy::default())
        }
        Err(_) => Err("Could not read bycoda skill restrictions".into()),
    }
}

fn policy_exists(file: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(file) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("Could not read bycoda skill restrictions".into()),
    }
}

fn validate_policy(policy: &SkillPolicy) -> Result<(), String> {
    if policy.disabled_names.len() > 5000
        || policy.disabled_paths.len() > 5000
        || policy.disabled_names.iter().any(|n| {
            n.is_empty()
                || n.len() > 300
                || !n
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "_.:-".contains(c))
        })
        || policy
            .disabled_paths
            .iter()
            .any(|p| p.is_empty() || p.len() > 4096)
    {
        return Err("Invalid skill policy".into());
    }
    Ok(())
}

fn legacy_skill_name(path: &str) -> Option<String> {
    let normalized = path.replace('\\', "/");
    let fallback = Path::new(&normalized).parent()?.file_name()?.to_str()?;
    Some(if normalized.to_lowercase().ends_with("/skill.md") {
        read_prefix(Path::new(path), MAX_FRONTMATTER_BYTES)
            .ok()
            .map(|bytes| parse_frontmatter(&String::from_utf8_lossy(&bytes), fallback).0)
            .unwrap_or_else(|| fallback.to_owned())
    } else {
        fallback.to_owned()
    })
}

fn write_policy(file: &Path, policy: &SkillPolicy) -> Result<(), String> {
    validate_policy(policy)?;
    let parent = file.parent().ok_or("Invalid skill policy location")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    crate::file_access::durable_write(
        file,
        &serde_json::to_vec(policy).map_err(|e| e.to_string())?,
    )
}

/// Owner UI only. Never expose mutation through conversation tools.
#[tauri::command(async)]
pub fn skill_policy_get(legacy_disabled_paths: Option<Vec<String>>) -> Result<SkillPolicy, String> {
    let _guard = SKILL_POLICY_LOCK.lock().map_err(|e| e.to_string())?;
    let file = policy_file()?;
    if policy_exists(&file)? {
        return read_policy(&file);
    }
    let _file_guard = lock_policy(&file)?;
    if policy_exists(&file)? {
        return read_policy(&file);
    }
    let paths: Vec<String> = legacy_disabled_paths
        .unwrap_or_default()
        .into_iter()
        .filter(|p| !p.starts_with("remote://"))
        .collect();
    let mut names: Vec<String> = paths.iter().filter_map(|p| legacy_skill_name(p)).collect();
    names.sort();
    names.dedup();
    let policy = SkillPolicy {
        disabled_names: names,
        disabled_paths: paths,
    };
    write_policy(&file, &policy)?;
    Ok(policy)
}

#[tauri::command(async)]
pub fn skill_policy_set(name: String, enabled: bool) -> Result<SkillPolicy, String> {
    if name.is_empty()
        || name.len() > 300
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.:-".contains(c))
    {
        return Err("Invalid skill name".into());
    }
    let _guard = SKILL_POLICY_LOCK.lock().map_err(|e| e.to_string())?;
    let file = policy_file()?;
    let _file_guard = lock_policy(&file)?;
    let mut policy = read_policy(&file)?;
    apply_skill_switch(&mut policy, name, enabled);
    write_policy(&file, &policy)?;
    Ok(policy)
}

/// A plugin's skill can be off because of the name it shares, so turning it on clears both
/// (the same rule as host/skills/skill-policy.ts).
fn apply_skill_switch(policy: &mut SkillPolicy, name: String, enabled: bool) {
    if enabled {
        let shared = name.rsplit(':').next().unwrap_or(&name).to_owned();
        let cleared = |entry: &str| entry == name || entry == shared;
        policy.disabled_names.retain(|entry| !cleared(entry));
        policy
            .disabled_paths
            .retain(|path| !legacy_skill_name(path).is_some_and(|entry| cleared(&entry)));
    } else if !policy.disabled_names.contains(&name) {
        policy.disabled_names.push(name);
    }
    policy.disabled_names.sort();
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSkill {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_invocable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_invocable: Option<bool>,
    pub name: String,
    pub description: String,
    pub path: String,
    pub scope: String,
    pub source: String,
}

struct DisabledFilter {
    normalized: HashSet<String>,
    canonical: HashSet<PathBuf>,
}

impl DisabledFilter {
    fn new(paths: Option<&[String]>) -> Option<Self> {
        let paths = paths?;
        if paths.is_empty() {
            return None;
        }
        let normalized = paths
            .iter()
            .map(|p| normalize_path_for_compare(p))
            .collect();
        let canonical = paths
            .iter()
            .filter_map(|p| std::fs::canonicalize(expand_home(p)).ok())
            .collect();
        Some(Self {
            normalized,
            canonical,
        })
    }

    fn is_disabled(&self, path: &str) -> bool {
        let normalized = normalize_path_for_compare(path);
        if self.normalized.contains(&normalized) {
            return true;
        }
        if !self.canonical.is_empty() {
            if let Ok(canon) = std::fs::canonicalize(path) {
                if self.canonical.contains(&canon) {
                    return true;
                }
            }
        }
        false
    }
}

#[cfg(windows)]
fn normalize_path_for_compare(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    if let Some(stripped) = s.strip_prefix("//?/") {
        s = stripped.to_string();
    }
    while s.contains("//") {
        s = s.replace("//", "/");
    }
    s.to_lowercase()
}

#[cfg(not(windows))]
fn normalize_path_for_compare(path: &str) -> String {
    path.to_string()
}

/// Skills visible for the open project: `.agents/skills` first, then native
/// harness folders. Same name: earlier roots win.
/// Excludes disabled paths before deduplication so lower-priority enabled
/// same-name files can fall through.
#[tauri::command(async)]
pub fn list_skills(
    cwd: String,
    disabled_paths: Option<Vec<String>>,
    provider: Option<String>,
) -> Result<Vec<DiscoveredSkill>, String> {
    // No folder: this computer's own skills only, as for a project that
    // lives on another machine.
    let project = (!cwd.trim().is_empty()).then(|| expand_home(&cwd));
    let home = dirs_home().map(PathBuf::from);
    Ok(list_skills_from_provider(
        project.as_deref(),
        home.as_deref(),
        disabled_paths.as_deref(),
        provider.as_deref(),
    ))
}

pub(crate) fn list_skills_from(
    project: Option<&Path>,
    home: Option<&Path>,
    disabled_paths: Option<&[String]>,
) -> Vec<DiscoveredSkill> {
    list_skills_from_provider(project, home, disabled_paths, None)
}

fn list_skills_from_provider(
    project: Option<&Path>,
    home: Option<&Path>,
    disabled_paths: Option<&[String]>,
    provider: Option<&str>,
) -> Vec<DiscoveredSkill> {
    let disabled_filter = DisabledFilter::new(disabled_paths);
    let mut by_name: HashMap<String, DiscoveredSkill> = HashMap::new();
    let mut seen_roots: HashSet<PathBuf> = HashSet::new();

    let mut add_root = |root: PathBuf, scope: &str, source: &str| {
        if by_name.len() >= MAX_SKILLS {
            return;
        }
        let key = std::fs::canonicalize(&root).unwrap_or(root.clone());
        if !seen_roots.insert(key) {
            return;
        }
        for skill in scan_root(&root, scope, source) {
            if provider.is_some_and(|provider| {
                skill
                    .install_provider
                    .as_deref()
                    .is_some_and(|target| target != "all" && target != provider)
            }) {
                continue;
            }
            if disabled_filter
                .as_ref()
                .is_some_and(|f| f.is_disabled(&skill.path))
            {
                continue;
            }
            if by_name.len() >= MAX_SKILLS {
                break;
            }
            by_name.entry(skill.name.clone()).or_insert(skill);
        }
    };

    // Highest priority first so later roots cannot replace a name.
    // App guides the host installs come first; `.system` keeps them out of deletion.
    if let Some(home) = home {
        add_root(home.join(".bycoda-host/skills/.system"), "user", "bycoda");
    }
    if let Some(project) = project {
        add_root(project.join(".agents/skills"), "project", "agents");
    }
    if let Some(home) = home {
        add_root(home.join(".agents/skills"), "user", "agents");
    }

    for (dir, source) in [
        (".claude/skills", "claude"),
        (".cursor/skills", "cursor"),
        (".codex/skills", "codex"),
        (".opencode/skills", "opencode"),
        (".pi/skills", "pi"),
        (".omp/skills", "omp"),
        (".fx/skills", "fx"),
        (".grok/skills", "grok"),
        (".hermes/skills", "hermes"),
    ] {
        if let Some(project) = project {
            add_root(project.join(dir), "project", source);
        }
        if let Some(home) = home {
            add_root(home.join(dir), "user", source);
        }
    }
    if let Some(home) = home {
        add_root(home.join(".pi/agent/skills"), "user", "pi");
        add_root(home.join(".omp/agent/skills"), "user", "omp");
        // Codex ships its own skills (imagegen, ...) in a dot folder that the
        // generic scan skips, so name it directly.
        add_root(home.join(".codex/skills/.system"), "user", "codex");
        // New-provider roots come after every pre-existing root so an
        // identically named skill can never shadow an established provider.
        if let Some(project) = project {
            add_root(
                project.join(".gemini/antigravity/skills"),
                "project",
                "antigravity",
            );
        }
        let root = home.join(".gemini/antigravity/skills");
        if root.is_dir() {
            add_root(root, "user", "antigravity");
        }
        // What the `agy` CLI reads besides `.agents`; the desktop app uses the folder above.
        for dir in [
            ".gemini/config/skills",
            ".gemini/antigravity-cli/skills",
            ".gemini/skills",
        ] {
            add_root(home.join(dir), "user", "antigravity");
        }
        let no_project = PathBuf::new();
        for (root, scope, namespace) in
            claude_plugin_skill_roots(home, project.unwrap_or(&no_project))
        {
            add_namespaced_root(
                &mut by_name,
                root,
                scope,
                "claude",
                &namespace,
                disabled_filter.as_ref(),
            );
        }
    }

    let mut out: Vec<DiscoveredSkill> = by_name.into_values().collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn add_namespaced_root(
    by_name: &mut HashMap<String, DiscoveredSkill>,
    root: PathBuf,
    scope: &str,
    source: &str,
    namespace: &str,
    disabled_filter: Option<&DisabledFilter>,
) {
    if by_name.len() >= MAX_SKILLS {
        return;
    }
    for mut skill in scan_root(&root, scope, source) {
        if disabled_filter.is_some_and(|f| f.is_disabled(&skill.path)) {
            continue;
        }
        if by_name.len() >= MAX_SKILLS {
            break;
        }
        skill.name = format!("{namespace}:{}", skill.name);
        by_name.entry(skill.name.clone()).or_insert(skill);
    }
}

pub(crate) fn claude_plugin_skill_roots(
    home: &Path,
    project: &Path,
) -> Vec<(PathBuf, &'static str, String)> {
    let mut roots = Vec::new();
    let registry = home.join(".claude/plugins/installed_plugins.json");
    if let Some(plugins) = std::fs::read_to_string(registry)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|value| value.get("plugins").and_then(|v| v.as_object()).cloned())
    {
        for (plugin_id, installed) in plugins {
            if !claude_plugin_enabled(home, project, &plugin_id) {
                continue;
            }
            let namespace = plugin_id
                .rsplit_once('@')
                .map(|(name, _)| name)
                .unwrap_or(&plugin_id);
            if !is_valid_skill_name(namespace) {
                continue;
            }
            let entries: Vec<&serde_json::Value> = match installed.as_array() {
                Some(entries) => entries.iter().collect(),
                None if installed.is_object() => vec![&installed],
                None => continue,
            };
            for entry in entries {
                let Some(install_path) = entry.get("installPath").and_then(|value| value.as_str())
                else {
                    continue;
                };
                let scope = match entry.get("scope").and_then(|value| value.as_str()) {
                    Some("project" | "local") => {
                        let Some(project_path) =
                            entry.get("projectPath").and_then(|value| value.as_str())
                        else {
                            continue;
                        };
                        if !path_is_within(project, &resolve_home_path(project_path, home)) {
                            continue;
                        }
                        "project"
                    }
                    Some("user") | None => "user",
                    Some(_) => continue,
                };
                roots.push((
                    resolve_home_path(install_path, home).join("skills"),
                    scope,
                    namespace.to_string(),
                ));
            }
        }
    }

    let synced = home.join(".claude/plugins/synced");
    if let Ok(reader) = std::fs::read_dir(&synced) {
        let mut buckets: Vec<PathBuf> = reader
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| !name.starts_with('.'))
            })
            .collect();
        buckets.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
        for bucket in buckets {
            let Some(entries) = std::fs::read_to_string(bucket.join("manifest.json"))
                .ok()
                .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                .and_then(|value| value.get("plugins").and_then(|v| v.as_array()).cloned())
            else {
                continue;
            };
            for entry in entries {
                let Some(name) = entry.get("name").and_then(|value| value.as_str()) else {
                    continue;
                };
                if name.is_empty()
                    || name.contains('/')
                    || name.contains('\\')
                    || name.chars().all(|ch| ch == '.')
                {
                    continue;
                }
                let dir = synced_generation_dir(&bucket, name, entry.get("generation"));
                let declared = std::fs::read_to_string(dir.join(".claude-plugin/plugin.json"))
                    .ok()
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                    .and_then(|value| {
                        value
                            .get("name")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                    });
                let namespace = declared.as_deref().unwrap_or(name);
                if !is_valid_skill_name(namespace) {
                    continue;
                }
                let plugin_id = format!("{namespace}@synced");
                if !claude_synced_plugin_enabled(home, project, &plugin_id) {
                    continue;
                }
                roots.push((dir.join("skills"), "user", namespace.to_string()));
            }
        }
    }

    roots.sort_by_key(|(_, scope, _)| if *scope == "project" { 0 } else { 1 });
    roots
}

fn synced_generation_dir(
    bucket: &Path,
    name: &str,
    generation: Option<&serde_json::Value>,
) -> PathBuf {
    let gen_num = generation.and_then(|v| {
        v.as_f64()
            .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
    });
    if let Some(n) = gen_num.filter(|n| n.is_finite() && *n > 1.0) {
        if n.fract() == 0.0 && n <= u64::MAX as f64 {
            return bucket.join(format!("{name}~g{}", n as u64));
        }
        return bucket.join(format!("{name}~g{n}"));
    }
    bucket.join(name)
}

fn resolve_home_path(raw: &str, home: &Path) -> PathBuf {
    if raw == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        return home.join(rest);
    }
    let path = PathBuf::from(raw);
    if path.is_absolute() {
        path
    } else {
        home.join(path)
    }
}

fn claude_plugin_setting(home: &Path, project: &Path, plugin_id: &str) -> Option<bool> {
    if let Some(enabled) = managed_plugin_setting(plugin_id) {
        return Some(enabled);
    }
    if let Some(project_root) = claude_settings_project_root(project, home) {
        for settings in [
            project_root.join(".claude/settings.local.json"),
            project_root.join(".claude/settings.json"),
        ] {
            if let Some(enabled) = plugin_setting(&settings, plugin_id) {
                return Some(enabled);
            }
        }
    }
    plugin_setting(&home.join(".claude/settings.json"), plugin_id)
}

fn claude_plugin_enabled(home: &Path, project: &Path, plugin_id: &str) -> bool {
    // Claude loads an installed plugin only once a settings file enables it.
    claude_plugin_setting(home, project, plugin_id).unwrap_or(false)
}

fn claude_synced_plugin_enabled(home: &Path, project: &Path, plugin_id: &str) -> bool {
    // claude.ai synced plugins stay on until a settings file turns them off.
    claude_plugin_setting(home, project, plugin_id).unwrap_or(true)
}

fn same_dir(candidate: &Path, home: &Path, canonical_home: Option<&Path>) -> bool {
    if candidate == home {
        return true;
    }
    match (canonical_home, std::fs::canonicalize(candidate).ok()) {
        (Some(home_canon), Some(candidate_canon)) => candidate_canon == home_canon,
        _ => false,
    }
}

fn claude_settings_project_root(project: &Path, home: &Path) -> Option<PathBuf> {
    if project.as_os_str().is_empty() {
        return None;
    }
    let canonical_home = std::fs::canonicalize(home).ok();
    let start = std::fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    for candidate in start.ancestors() {
        if same_dir(candidate, home, canonical_home.as_deref()) {
            return None;
        }
        let claude = candidate.join(".claude");
        if claude.join("settings.local.json").is_file() || claude.join("settings.json").is_file() {
            return Some(candidate.to_path_buf());
        }
        if candidate.join(".git").exists() {
            return None;
        }
    }
    None
}

fn plugin_setting(path: &Path, plugin_id: &str) -> Option<bool> {
    let raw = std::fs::read_to_string(path).ok()?;
    let value = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    value.get("enabledPlugins")?.get(plugin_id)?.as_bool()
}

fn managed_plugin_setting(plugin_id: &str) -> Option<bool> {
    let root = managed_settings_root()?;
    managed_plugin_setting_from_root(&root, plugin_id)
}

fn managed_plugin_setting_from_root(root: &Path, plugin_id: &str) -> Option<bool> {
    let mut value = plugin_setting(&root.join("managed-settings.json"), plugin_id);
    let dir = root.join("managed-settings.d");
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension().and_then(|ext| ext.to_str()) == Some("json")
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| !name.starts_with('.'))
        })
        .collect();
    files.sort();
    for file in files {
        if let Some(enabled) = plugin_setting(&file, plugin_id) {
            value = Some(enabled);
        }
    }
    value
}

fn managed_settings_root() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        return Some(PathBuf::from("/Library/Application Support/ClaudeCode"));
    }
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        return Some(PathBuf::from("/etc/claude-code"));
    }
    #[cfg(target_os = "windows")]
    {
        return Some(PathBuf::from(r"C:\Program Files\ClaudeCode"));
    }
    #[allow(unreachable_code)]
    None
}

fn path_is_within(path: &Path, root: &Path) -> bool {
    let Ok(path) = std::fs::canonicalize(path) else {
        return false;
    };
    let Ok(root) = std::fs::canonicalize(root) else {
        return false;
    };
    path == root || path.starts_with(root)
}

fn scan_root(root: &Path, scope: &str, source: &str) -> Vec<DiscoveredSkill> {
    let Ok(reader) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for ent in reader.flatten() {
        let dir = ent.path();
        if !dir.is_dir() {
            continue;
        }
        let Some(folder) = dir.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if folder.starts_with('.') || folder == "skills-cursor" {
            continue;
        }
        let Ok(install_provider) = installed_provider(&dir) else {
            continue;
        };
        let skill_md = skill_md_path(&dir);
        let Some(skill_md) = skill_md else { continue };
        let Ok(bytes) = read_prefix(&skill_md, MAX_FRONTMATTER_BYTES) else {
            continue;
        };
        let Some(text) = utf8_prefix(bytes) else {
            continue;
        };
        let fallback = slug_name(folder);
        if fallback.is_empty() {
            continue;
        }
        let (name, description) = parse_frontmatter(&text, &fallback);
        if name.is_empty() {
            continue;
        }
        let (model_invocable, user_invocable) = skill_invocation_flags(&text);
        out.push(DiscoveredSkill {
            install_provider,
            model_invocable,
            user_invocable,
            name,
            description,
            path: crate::fs::path_to_js(&skill_md),
            scope: scope.to_string(),
            source: source.to_string(),
        });
    }
    out
}

fn installed_provider(dir: &Path) -> Result<Option<String>, ()> {
    let marker = dir.join(".bycoda-install.json");
    let info = match std::fs::symlink_metadata(&marker) {
        Ok(info) => info,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    if !info.is_file() || info.len() > MAX_FRONTMATTER_BYTES as u64 {
        return Err(());
    }
    let bytes = read_prefix(&marker, MAX_FRONTMATTER_BYTES).map_err(|_| ())?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| ())?;
    let provider = value
        .get("provider")
        .and_then(|value| value.as_str())
        .ok_or(())?;
    if value.get("schemaVersion").and_then(|value| value.as_u64()) != Some(1)
        || ![
            "all",
            "claude",
            "codex",
            "cursor",
            "opencode",
            "pi",
            "omp",
            "fx",
            "grok",
            "hermes",
            "antigravity",
        ]
        .contains(&provider)
    {
        return Err(());
    }
    Ok(Some(provider.to_string()))
}

fn skill_md_path(dir: &Path) -> Option<PathBuf> {
    let upper = dir.join("SKILL.md");
    if upper.is_file() {
        return Some(upper);
    }
    let lower = dir.join("skill.md");
    if lower.is_file() {
        return Some(lower);
    }
    None
}

pub(crate) fn read_prefix(path: &Path, max: usize) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let file = std::fs::File::open(path)?;
    let mut buf = Vec::with_capacity(max.min(4096));
    file.take(max as u64).read_to_end(&mut buf)?;
    Ok(buf)
}

/// Decodes the bytes from `read_prefix`, which can stop in the middle of a
/// multi-byte character. Removes an incomplete character at the end.
/// Rejects other invalid UTF-8.
pub(crate) fn utf8_prefix(bytes: Vec<u8>) -> Option<String> {
    match String::from_utf8(bytes) {
        Ok(text) => Some(text),
        Err(err) if err.utf8_error().error_len().is_none() => {
            let valid = err.utf8_error().valid_up_to();
            let mut bytes = err.into_bytes();
            bytes.truncate(valid);
            String::from_utf8(bytes).ok()
        }
        Err(_) => None,
    }
}

fn parse_frontmatter(text: &str, fallback: &str) -> (String, String) {
    let trimmed = text.trim_start_matches('\u{feff}');
    let Some(rest) = trimmed.strip_prefix("---") else {
        return (fallback.to_string(), String::new());
    };
    let rest = rest.strip_prefix('\r').unwrap_or(rest);
    let rest = rest.strip_prefix('\n').unwrap_or(rest);
    let end = rest
        .find("\n---")
        .or_else(|| rest.find("\r\n---"))
        .unwrap_or(rest.len());
    let yaml = &rest[..end];

    let mut name: Option<String> = None;
    let mut description = String::new();
    let mut in_desc = false;
    let mut fold_desc = false;

    for raw in yaml.lines() {
        if in_desc {
            if is_yaml_indent(raw) {
                let piece = raw.trim();
                if piece.is_empty() {
                    continue;
                }
                if !description.is_empty() {
                    description.push(if fold_desc { ' ' } else { '\n' });
                }
                description.push_str(piece);
                continue;
            }
            in_desc = false;
        }

        let line = raw.trim_end();
        if let Some(value) = yaml_value(line, "name") {
            name = Some(unquote(&value));
        } else if let Some(value) = yaml_value(line, "description") {
            let value = value.trim();
            if is_folded_scalar(value) {
                in_desc = true;
                fold_desc = value.starts_with('>');
                description.clear();
            } else {
                description = unquote(value);
            }
        }
    }

    let folder = fallback.to_string();
    let name = name.filter(|n| is_valid_skill_name(n)).unwrap_or(folder);
    (name, description.trim().to_string())
}

fn skill_invocation_flags(text: &str) -> (Option<bool>, Option<bool>) {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next() != Some("---") {
        return (None, None);
    }
    let mut model = None;
    let mut user = None;
    for line in lines.take_while(|line| *line != "---") {
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        let value = line.split('#').next().unwrap_or("").trim();
        if value
            .strip_prefix("disable-model-invocation:")
            .is_some_and(|v| v.trim() == "true")
        {
            model = Some(false);
        }
        if value
            .strip_prefix("user-invocable:")
            .is_some_and(|v| v.trim() == "false")
        {
            user = Some(false);
        }
    }
    (model, user)
}

pub(crate) fn yaml_value(line: &str, key: &str) -> Option<String> {
    let line = line.trim_start();
    let prefix = format!("{key}:");
    line.strip_prefix(&prefix)
        .map(|rest| rest.trim().to_string())
}

fn is_folded_scalar(value: &str) -> bool {
    value.starts_with('>') || value.starts_with('|')
}

fn is_yaml_indent(line: &str) -> bool {
    line.starts_with(' ') || line.starts_with('\t')
}

pub(crate) fn unquote(value: &str) -> String {
    let value = value.trim();
    let bytes = value.as_bytes();
    if bytes.len() >= 2 {
        let first = bytes[0];
        let last = bytes[bytes.len() - 1];
        if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
            return value[1..value.len() - 1].to_string();
        }
    }
    value.to_string()
}

fn is_valid_skill_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 64 {
        return false;
    }
    let mut prev_dash = true;
    for (i, ch) in name.chars().enumerate() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            prev_dash = false;
            continue;
        }
        if ch == '-' && i > 0 && !prev_dash {
            prev_dash = true;
            continue;
        }
        return false;
    }
    !prev_dash
}

fn slug_name(raw: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            dash = false;
        } else if !out.is_empty() && !dash {
            out.push('-');
            dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 64 {
        out.truncate(64);
        while out.ends_with('-') {
            out.pop();
        }
    }
    out
}

// ---- Copying a skill between machines -------------------------------------
// `skill_export` / `skill_import` have the same names, arguments and results as
// the host's workspace commands (host/skills/skills.ts), so one UI call works on
// either machine.

const MAX_TRANSFER_FILES: usize = 200;
const MAX_TRANSFER_FILE_BYTES: usize = 32 * 1024 * 1024;
const MAX_TRANSFER_TOTAL_BYTES: usize = 64 * 1024 * 1024;
const MAX_TRANSFER_PATH_LEN: usize = 240;
const MAX_TRANSFER_DEPTH: usize = 16;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SkillFile {
    /// Relative, `/`-separated.
    pub path: String,
    /// Base64 of the file's bytes.
    pub data: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SkillBundle {
    pub name: String,
    pub files: Vec<SkillFile>,
}

/// Every regular file of one listed skill's folder. Only folders that
/// `list_skills` itself returns for this project can be read.
#[tauri::command(async)]
pub fn skill_export(path: String, cwd: String) -> Result<SkillBundle, String> {
    let project = (!cwd.trim().is_empty()).then(|| expand_home(&cwd));
    let home = dirs_home().map(PathBuf::from);
    skill_export_from(&path, project.as_deref(), home.as_deref())
}

#[tauri::command(async)]
pub fn skill_delete(path: String, cwd: String) -> Result<(), String> {
    let project = (!cwd.trim().is_empty()).then(|| expand_home(&cwd));
    let home = dirs_home().map(PathBuf::from);
    skill_delete_from(&path, project.as_deref(), home.as_deref())
}

pub(crate) fn skill_delete_from(
    path: &str,
    project: Option<&Path>,
    home: Option<&Path>,
) -> Result<(), String> {
    let requested = expand_home(path);
    let listed = list_skills_from(project, home, None)
        .into_iter()
        .find(|skill| {
            normalize_path_for_compare(&skill.path)
                == normalize_path_for_compare(&requested.to_string_lossy())
        })
        .ok_or_else(|| "That skill is not one of the skills found on this machine.".to_string())?;
    let file = Path::new(&listed.path);
    if listed.name.contains(':')
        || file.components().any(|part| {
            let name = part.as_os_str().to_string_lossy();
            name.eq_ignore_ascii_case(".system") || name.eq_ignore_ascii_case("plugins")
        })
    {
        return Err(
            "System and plugin skills are managed by their provider and cannot be deleted here."
                .into(),
        );
    }
    let dir = file.parent().ok_or("Could not find the skill folder.")?;
    let root = dir.parent().ok_or("Could not find the skills root.")?;
    let inspect = |path| {
        std::fs::symlink_metadata(path).map_err(|e| format!("Could not inspect the skill: {e}"))
    };
    // Links above the project or home folder (such as macOS's /var) are the
    // system's own layout and do not redirect a skill.
    let boundary = [project, home]
        .into_iter()
        .flatten()
        .find(|base| dir.starts_with(base) && dir != *base);
    for ancestor in dir.ancestors() {
        if boundary.is_some_and(|base| ancestor == base) {
            break;
        }
        if inspect(ancestor)?.file_type().is_symlink() {
            return Err("Linked skill folders cannot be deleted here.".into());
        }
    }
    let real_root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let real_dir = std::fs::canonicalize(dir).map_err(|e| e.to_string())?;
    if inspect(dir)?.file_type().is_symlink()
        || inspect(file)?.file_type().is_symlink()
        || real_dir != real_root.join(dir.file_name().ok_or("Invalid skill folder.")?)
    {
        return Err("Linked skill folders cannot be deleted here.".into());
    }
    std::fs::remove_dir_all(dir).map_err(|e| format!("Could not delete the skill: {e}"))
}

/// Writes a skill to `~/.agents/skills/<name>` and returns its SKILL.md path.
/// Fails with a `SKILL_EXISTS:` message when it is already there, unless
/// `overwrite`. Any `cwd` argument is only used to route the call.
#[tauri::command(async)]
pub fn skill_import(
    name: String,
    files: Vec<SkillFile>,
    overwrite: Option<bool>,
) -> Result<String, String> {
    let home = dirs_home()
        .map(PathBuf::from)
        .ok_or_else(|| "Could not find the home folder.".to_string())?;
    skill_import_into(&home, &name, &files, overwrite == Some(true))
}

fn same_file_for_compare(a: &Path, b: &Path) -> bool {
    let (Ok(a), Ok(b)) = (std::fs::canonicalize(a), std::fs::canonicalize(b)) else {
        return false;
    };
    normalize_path_for_compare(&a.to_string_lossy())
        == normalize_path_for_compare(&b.to_string_lossy())
}

pub(crate) fn skill_export_from(
    path: &str,
    project: Option<&Path>,
    home: Option<&Path>,
) -> Result<SkillBundle, String> {
    let requested = expand_home(path);
    let listed = list_skills_from(project, home, None)
        .into_iter()
        .find(|skill| same_file_for_compare(Path::new(&skill.path), &requested))
        .ok_or_else(|| "That skill is not one of the skills found on this machine.".to_string())?;
    if !is_valid_skill_name(&listed.name) {
        return Err(format!(
            "{} cannot be copied: plugin skills are managed by their plugin.",
            listed.name
        ));
    }
    // Resolve first so a skill folder that is itself a link is read in place.
    let dir = std::fs::canonicalize(&requested)
        .map_err(|e| format!("Could not read the skill: {e}"))?
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "Could not find the skill folder.".to_string())?;
    let mut files = Vec::new();
    let mut total = 0usize;
    collect_skill_files(&dir, "", 0, &mut files, &mut total)?;
    Ok(SkillBundle {
        name: listed.name,
        files,
    })
}

fn collect_skill_files(
    dir: &Path,
    rel: &str,
    depth: usize,
    out: &mut Vec<SkillFile>,
    total: &mut usize,
) -> Result<(), String> {
    use base64::Engine as _;
    if depth > MAX_TRANSFER_DEPTH {
        return Err(format!(
            "This skill has folders nested deeper than {MAX_TRANSFER_DEPTH} levels."
        ));
    }
    let mut entries = std::fs::read_dir(dir)
        .map_err(|e| format!("Could not read the skill folder: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Could not read the skill folder: {e}"))?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            return Err(format!(
                "A file name in this skill is not valid text: {}",
                file_name.to_string_lossy()
            ));
        };
        if name == ".DS_Store" {
            continue;
        }
        let full = entry.path();
        let meta =
            std::fs::symlink_metadata(&full).map_err(|e| format!("Could not read {name}: {e}"))?;
        // Links could lead out of the skill folder; they are not copied.
        if meta.file_type().is_symlink() {
            continue;
        }
        let rel_path = if rel.is_empty() {
            name.to_string()
        } else {
            format!("{rel}/{name}")
        };
        if meta.is_dir() {
            collect_skill_files(&full, &rel_path, depth + 1, out, total)?;
        } else if meta.is_file() {
            validate_transfer_path(&rel_path)?;
            if out.len() >= MAX_TRANSFER_FILES {
                return Err(format!(
                    "This skill has more than {MAX_TRANSFER_FILES} files, which is the most that can be copied."
                ));
            }
            if meta.len() > MAX_TRANSFER_FILE_BYTES as u64 {
                return Err(too_large_file(&rel_path));
            }
            let bytes =
                std::fs::read(&full).map_err(|e| format!("Could not read {rel_path}: {e}"))?;
            if bytes.len() > MAX_TRANSFER_FILE_BYTES {
                return Err(too_large_file(&rel_path));
            }
            *total += bytes.len();
            if *total > MAX_TRANSFER_TOTAL_BYTES {
                return Err(too_large_total());
            }
            out.push(SkillFile {
                path: rel_path,
                data: base64::engine::general_purpose::STANDARD.encode(bytes),
            });
        }
    }
    Ok(())
}

fn too_large_file(path: &str) -> String {
    format!("{path} is larger than 32 MiB, which is the most one file can be when copying a skill.")
}

fn too_large_total() -> String {
    "This skill is more than 64 MiB in total, which is the most that can be copied.".to_string()
}

const WINDOWS_DEVICE_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// A relative, `/`-separated path that stays inside the skill folder on every
/// platform (the same rules as host/skills/skills.ts).
fn validate_transfer_path(path: &str) -> Result<(), String> {
    let bad = |why: &str| Err(format!("Cannot copy file \"{path}\": {why}."));
    if path.is_empty() || path.len() > MAX_TRANSFER_PATH_LEN {
        return bad("its path is empty or too long");
    }
    if path.starts_with('/') {
        return bad("its path is not relative");
    }
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return bad("its path has an empty, \".\" or \"..\" part");
        }
        if segment.len() > 255 {
            return bad("a name in its path is too long");
        }
        if segment
            .chars()
            .any(|c| c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        {
            return bad("its name has a character that is not allowed");
        }
        if segment.ends_with('.') || segment.ends_with(' ') {
            return bad("a name in its path ends with a dot or space");
        }
        let stem = segment.split('.').next().unwrap_or("").to_ascii_uppercase();
        if WINDOWS_DEVICE_NAMES.contains(&stem.as_str()) {
            return bad("its name is reserved on Windows");
        }
    }
    Ok(())
}

pub(crate) fn skill_import_into(
    home: &Path,
    name: &str,
    files: &[SkillFile],
    overwrite: bool,
) -> Result<String, String> {
    use base64::Engine as _;
    if !is_valid_skill_name(name) {
        return Err(
            "Use a lowercase name with letters, numbers, and single hyphens (at most 64 characters)."
                .to_string(),
        );
    }
    if files.len() > MAX_TRANSFER_FILES {
        return Err(format!(
            "This skill has more than {MAX_TRANSFER_FILES} files, which is the most that can be copied."
        ));
    }
    let mut decoded: Vec<(&str, Vec<u8>)> = Vec::with_capacity(files.len());
    let mut seen = HashSet::new();
    let mut total = 0usize;
    for file in files {
        validate_transfer_path(&file.path)?;
        if !seen.insert(file.path.to_lowercase()) {
            return Err(format!("The file \"{}\" appears twice.", file.path));
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&file.data)
            .map_err(|_| format!("The file \"{}\" is not valid data.", file.path))?;
        if bytes.len() > MAX_TRANSFER_FILE_BYTES {
            return Err(too_large_file(&file.path));
        }
        total += bytes.len();
        if total > MAX_TRANSFER_TOTAL_BYTES {
            return Err(too_large_total());
        }
        decoded.push((&file.path, bytes));
    }
    let main = ["SKILL.md", "skill.md"]
        .into_iter()
        .find(|candidate| decoded.iter().any(|(path, _)| path == candidate))
        .ok_or_else(|| "A skill needs a SKILL.md file at its top level.".to_string())?;

    let root = home.join(".agents/skills");
    std::fs::create_dir_all(&root)
        .map_err(|e| format!("Could not create {}: {e}", root.display()))?;
    let dest = root.join(name);
    let exists = std::fs::symlink_metadata(&dest).is_ok();
    if exists && !overwrite {
        return Err(format!(
            "SKILL_EXISTS: A skill named {name} already exists."
        ));
    }

    // Dot-prefixed siblings are never listed as skills.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tag = format!("{}-{stamp}", std::process::id());
    let staging = root.join(format!(".{name}.import-{tag}"));
    let write_all = || -> Result<(), String> {
        std::fs::create_dir(&staging)
            .map_err(|e| format!("Could not create {}: {e}", staging.display()))?;
        for (path, bytes) in &decoded {
            let target = staging.join(path);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create a folder for {path}: {e}"))?;
            }
            std::fs::write(&target, bytes).map_err(|e| format!("Could not write {path}: {e}"))?;
        }
        Ok(())
    };
    if let Err(error) = write_all() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(error);
    }

    if exists {
        let old = root.join(format!(".{name}.old-{tag}"));
        if let Err(e) = std::fs::rename(&dest, &old) {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(format!("Could not replace the existing skill: {e}"));
        }
        if let Err(e) = std::fs::rename(&staging, &dest) {
            let _ = std::fs::rename(&old, &dest);
            let _ = std::fs::remove_dir_all(&staging);
            return Err(format!("Could not replace the existing skill: {e}"));
        }
        let _ = std::fs::remove_dir_all(&old);
    } else if let Err(e) = std::fs::rename(&staging, &dest) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(if std::fs::symlink_metadata(&dest).is_ok() {
            format!("SKILL_EXISTS: A skill named {name} already exists.")
        } else {
            format!("Could not save the skill: {e}")
        });
    }
    Ok(crate::fs::path_to_js(&dest.join(main)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::ErrorKind;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn tmp(label: &str) -> Tmp {
        loop {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "bycoda-skills-{label}-{}-{stamp}-{seq}",
                std::process::id()
            ));
            match std::fs::create_dir(&dir) {
                Ok(()) => return Tmp(dir),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("{}", error),
            }
        }
    }

    fn write_skill(root: &Path, folder: &str, body: &str) {
        let dir = root.join(folder);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), body).unwrap();
    }

    #[test]
    fn catalog_provider_filter_preserves_same_name_fallback_and_legacy_skills() {
        let project = tmp("provider-project");
        let home = tmp("provider-home");
        write_skill(&project.0.join(".agents/skills"), "review", "# Codex copy");
        write_skill(&home.0.join(".agents/skills"), "review", "# Legacy copy");
        let marker = project.0.join(".agents/skills/review/.bycoda-install.json");
        std::fs::write(&marker, r#"{"schemaVersion":1,"provider":"codex"}"#).unwrap();
        let claude =
            list_skills_from_provider(Some(&project.0), Some(&home.0), None, Some("claude"));
        assert_eq!(claude.len(), 1);
        assert!(claude[0].path.contains(&crate::fs::path_to_js(&home.0)));
        let codex = list_skills_from_provider(Some(&project.0), Some(&home.0), None, Some("codex"));
        assert_eq!(codex[0].install_provider.as_deref(), Some("codex"));
        for invalid in ["broken", r#"{"schemaVersion":2,"provider":"all"}"#] {
            std::fs::write(&marker, invalid).unwrap();
            let listed =
                list_skills_from_provider(Some(&project.0), Some(&home.0), None, Some("codex"));
            assert_eq!(listed.len(), 1);
            assert!(listed[0].path.contains(&crate::fs::path_to_js(&home.0)));
        }
    }

    #[test]
    fn skill_policy_round_trips_and_replaces_existing_state() {
        let root = tmp("policy");
        let file = root.0.join("settings/skill-policy.json");
        assert!(read_policy(&file).unwrap().disabled_names.is_empty());
        write_policy(
            &file,
            &SkillPolicy {
                disabled_names: vec!["good-css".into()],
                disabled_paths: vec![],
            },
        )
        .unwrap();
        assert_eq!(read_policy(&file).unwrap().disabled_names, vec!["good-css"]);
        write_policy(&file, &SkillPolicy::default()).unwrap();
        assert!(read_policy(&file).unwrap().disabled_names.is_empty());
        std::fs::write(&file, "broken").unwrap();
        assert!(read_policy(&file).is_err());
        assert!(read_policy(&file).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "broken");
        assert!(write_policy(
            &file,
            &SkillPolicy {
                disabled_names: vec!["*".into()],
                disabled_paths: vec![]
            }
        )
        .is_err());
    }

    #[test]
    fn skill_policy_failed_replacement_preserves_existing_target() {
        let root = tmp("policy-write-failure");
        let file = root.0.join("skill-policy.json");
        std::fs::create_dir(&file).unwrap();
        let evidence = file.join("original");
        std::fs::write(&evidence, "keep").unwrap();
        assert!(write_policy(&file, &SkillPolicy::default()).is_err());
        assert_eq!(std::fs::read_to_string(evidence).unwrap(), "keep");
    }

    #[cfg(unix)]
    #[test]
    fn dangling_policy_symlink_is_not_treated_as_missing() {
        use std::os::unix::fs::symlink;
        let root = tmp("policy-dangling");
        let file = root.0.join("skill-policy.json");
        symlink(root.0.join("missing"), &file).unwrap();
        assert!(policy_exists(&file).unwrap());
        assert!(read_policy(&file).is_err());
        assert!(std::fs::symlink_metadata(&file)
            .unwrap()
            .file_type()
            .is_symlink());
    }

    #[test]
    fn skill_policy_lock_recovers_initialized_abandoned_markers_and_excludes_live_writers() {
        let root = tmp("policy-lock");
        let file = root.0.join("skill-policy.json");
        let marker = root.0.join("skill-policy.lock");
        let guard = lock_policy(&file).unwrap();
        assert!(lock_policy(&file).is_err());
        assert!(std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&marker)
            .is_err());
        drop(guard);
        assert!(!marker.exists());
        std::fs::write(&marker, "bycoda-sqlite-policy-lock-v1\n").unwrap();
        let recovered = lock_policy(&file).unwrap();
        assert!(marker.exists());
        drop(recovered);
        assert!(!marker.exists());
        assert!(root.0.join("skill-policy-lock.sqlite3").exists());
    }

    #[test]
    fn skill_policy_lock_never_removes_anonymous_legacy_sentinels() {
        let root = tmp("policy-legacy-lock");
        let marker = root.0.join("skill-policy.lock");
        std::fs::write(&marker, "").unwrap();
        assert!(lock_policy(&root.0.join("skill-policy.json")).is_err());
        assert_eq!(std::fs::read(&marker).unwrap(), b"");
    }

    #[test]
    fn turning_on_a_plugin_skill_clears_the_name_it_shares() {
        let mut policy = SkillPolicy {
            disabled_names: vec!["other".into(), "review".into()],
            disabled_paths: vec!["/gone/kit/0.9/review/SKILL.md".into()],
        };
        apply_skill_switch(&mut policy, "kit:review".into(), true);
        assert_eq!(policy.disabled_names, ["other"]);
        assert!(policy.disabled_paths.is_empty());
        apply_skill_switch(&mut policy, "kit:review".into(), false);
        assert_eq!(policy.disabled_names, ["kit:review", "other"]);
    }

    #[test]
    fn skill_policy_migration_uses_declared_name() {
        let root = tmp("policy-name");
        write_skill(&root.0, "folder-alias", "---\nname: actual-name\n---\nbody");
        let path = root.0.join("folder-alias/SKILL.md");
        assert_eq!(
            legacy_skill_name(&path.to_string_lossy()).as_deref(),
            Some("actual-name")
        );
    }

    #[test]
    fn invocation_flags_are_separate_from_enablement_and_ignore_description_text() {
        assert_eq!(
            skill_invocation_flags(
                "---\ndisable-model-invocation: true\nuser-invocable: false\n---\nbody"
            ),
            (Some(false), Some(false))
        );
        assert_eq!(
            skill_invocation_flags(
                "---\ndescription: |\n  disable-model-invocation: true\n---\nuser-invocable: false"
            ),
            (None, None)
        );
    }

    #[test]
    fn delete_skill_accepts_a_project_below_a_linked_system_folder() {
        // macOS keeps temporary and many user folders under /var -> /private/var.
        let real = tmp("delete-real-parent");
        let linked = PathBuf::from(format!("{}-link", real.0.display()));
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real.0, &linked).unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&linked)
            .arg(&real.0)
            .output()
            .unwrap()
            .status
            .success());
        let project = linked.join("project");
        let home = linked.join("home");
        write_skill(&project.join(".agents/skills"), "tool", "# tool");
        std::fs::create_dir_all(&home).unwrap();
        let result = skill_delete_from(
            &project
                .join(".agents/skills/tool/SKILL.md")
                .to_string_lossy(),
            Some(&project),
            Some(&home),
        );
        let removed = !project.join(".agents/skills/tool").exists();
        #[cfg(unix)]
        std::fs::remove_file(&linked).unwrap();
        #[cfg(windows)]
        std::fs::remove_dir(&linked).unwrap();
        result.unwrap();
        assert!(removed);
    }

    #[test]
    fn delete_skill_removes_supporting_files_and_preserves_other_skills() {
        let project = tmp("delete-project");
        let home = tmp("delete-home");
        let root = project.0.join(".agents/skills");
        write_skill(&root, "tool", "# tool");
        write_skill(&root, "keep", "# keep");
        write_skill(&home.0.join(".agents/skills"), "tool", "# fallback");
        std::fs::create_dir_all(root.join("tool/scripts")).unwrap();
        std::fs::write(root.join("tool/scripts/run.sh"), "support").unwrap();
        skill_delete_from(
            &root.join("tool/SKILL.md").to_string_lossy(),
            Some(&project.0),
            Some(&home.0),
        )
        .unwrap();
        assert!(!root.join("tool").exists());
        assert!(root.join("keep/SKILL.md").exists());
        assert_eq!(
            list_skills_from(Some(&project.0), Some(&home.0), None)
                .iter()
                .find(|skill| skill.name == "tool")
                .unwrap()
                .scope,
            "user"
        );
    }

    #[test]
    fn delete_skill_rejects_unlisted_and_provider_managed_paths() {
        let home = tmp("delete-protected");
        let root = home.0.join(".codex/skills/.system");
        write_skill(&root, "tool", "# system");
        std::fs::write(home.0.join("SKILL.md"), "# unrelated").unwrap();
        assert!(skill_delete_from(
            &home.0.join("SKILL.md").to_string_lossy(),
            None,
            Some(&home.0)
        )
        .is_err());
        assert!(skill_delete_from(
            &root.join("tool/SKILL.md").to_string_lossy(),
            None,
            Some(&home.0)
        )
        .unwrap_err()
        .contains("managed by their provider"));
        assert!(root.join("tool/SKILL.md").exists());
    }

    #[cfg(unix)]
    #[test]
    fn delete_skill_refuses_linked_folders_and_documents() {
        let home = tmp("delete-links");
        let outside = tmp("delete-target");
        let root = home.0.join(".agents/skills");
        std::fs::create_dir_all(&root).unwrap();
        write_skill(&outside.0, "tool", "# target");
        std::os::unix::fs::symlink(outside.0.join("tool"), root.join("tool")).unwrap();
        assert!(skill_delete_from(
            &root.join("tool/SKILL.md").to_string_lossy(),
            None,
            Some(&home.0)
        )
        .unwrap_err()
        .contains("Linked"));
        std::fs::create_dir(root.join("document-link")).unwrap();
        std::os::unix::fs::symlink(
            outside.0.join("tool/SKILL.md"),
            root.join("document-link/SKILL.md"),
        )
        .unwrap();
        assert!(skill_delete_from(
            &root.join("document-link/SKILL.md").to_string_lossy(),
            None,
            Some(&home.0)
        )
        .is_err());
        assert!(outside.0.join("tool/SKILL.md").exists());
    }

    fn write_plugin_setting(root: &Path, file: &str, plugin_id: &str, enabled: bool) {
        let dir = root.join(".claude");
        std::fs::create_dir_all(&dir).unwrap();
        let settings = serde_json::json!({
            "enabledPlugins": { plugin_id: enabled }
        });
        std::fs::write(dir.join(file), serde_json::to_vec(&settings).unwrap()).unwrap();
    }

    #[test]
    fn parse_frontmatter_reads_name_and_folded_description() {
        let (name, desc) = parse_frontmatter(
            "---\nname: review-pr\ndescription: >\n  Review pull requests.\n  Use when asked to review.\n---\n\n# hi\n",
            "fallback",
        );
        assert_eq!(name, "review-pr");
        assert_eq!(desc, "Review pull requests. Use when asked to review.");
    }

    #[test]
    fn parse_frontmatter_falls_back_to_folder_name() {
        let (name, desc) = parse_frontmatter("# no yaml\n", "create-skill");
        assert_eq!(name, "create-skill");
        assert_eq!(desc, "");
    }

    #[test]
    fn utf8_prefix_drops_only_a_cut_character() {
        // 2-byte, 3-byte and 4-byte characters, with each possible cut.
        for text in ["abж", "ab€", "ab😀"] {
            let bytes = text.as_bytes();
            let last = text.chars().last().unwrap().len_utf8();
            for removed in 1..last {
                let cut = bytes[..bytes.len() - removed].to_vec();
                assert_eq!(utf8_prefix(cut).as_deref(), Some("ab"));
            }
            assert_eq!(utf8_prefix(bytes.to_vec()).as_deref(), Some(text));
        }
        assert_eq!(utf8_prefix(vec![b'a', 0xff, b'b']), None);
    }

    #[test]
    fn lists_large_skill_when_prefix_cuts_a_character() {
        let project = tmp("proj");
        let home = tmp("home");
        let mut body = String::from("---\nname: big-cyrillic\ndescription: Big skill\n---\n");
        // Put the first byte of a 2-byte character at the last byte of the prefix.
        while body.len() < MAX_FRONTMATTER_BYTES - 1 {
            body.push('x');
        }
        body.push_str(&"ж".repeat(1_000));
        write_skill(&home.0.join(".agents/skills"), "big-cyrillic", &body);

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let skill = skills.iter().find(|s| s.name == "big-cyrillic").unwrap();
        assert_eq!(skill.description, "Big skill");
    }

    #[test]
    fn agents_skills_win_over_provider_dirs() {
        let project = tmp("proj");
        let home = tmp("home");
        write_skill(
            &project.0.join(".agents/skills"),
            "ship",
            "---\nname: ship\ndescription: Bycoda ship\n---\n",
        );
        write_skill(
            &project.0.join(".claude/skills"),
            "ship",
            "---\nname: ship\ndescription: Claude ship\n---\n",
        );
        write_skill(
            &home.0.join(".agents/skills"),
            "greet",
            "---\nname: greet\ndescription: Hello\n---\n",
        );
        write_skill(
            &project.0.join(".cursor/skills"),
            "cursor-only",
            "---\nname: cursor-only\ndescription: Cursor native\n---\n",
        );

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let ship = skills.iter().find(|s| s.name == "ship").unwrap();
        assert_eq!(ship.description, "Bycoda ship");
        assert_eq!(ship.source, "agents");
        assert_eq!(ship.scope, "project");

        let greet = skills.iter().find(|s| s.name == "greet").unwrap();
        assert_eq!(greet.scope, "user");
        assert_eq!(greet.source, "agents");

        let native = skills.iter().find(|s| s.name == "cursor-only").unwrap();
        assert_eq!(native.source, "cursor");
        assert_eq!(native.scope, "project");
    }

    #[test]
    fn lists_large_catalogs_from_every_root() {
        let project = tmp("proj");
        let home = tmp("home");
        for index in 0..1_400 {
            let name = format!("shared-{index:04}");
            write_skill(
                &home.0.join(".agents/skills"),
                &name,
                &format!("---\nname: {name}\ndescription: Shared skill {index}\n---\n"),
            );
        }
        write_skill(
            &home.0.join(".codex/skills"),
            "codex-only",
            "---\nname: codex-only\ndescription: Codex native\n---\n",
        );

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        assert_eq!(skills.len(), 1_401);
        assert!(skills.iter().any(|s| s.name == "shared-1399"));
        let codex = skills.iter().find(|s| s.name == "codex-only").unwrap();
        assert_eq!(codex.source, "codex");
    }

    #[test]
    fn discovers_pi_project_and_user_skills() {
        let project = tmp("proj-pi");
        let home = tmp("home-pi");
        write_skill(
            &project.0.join(".pi/skills"),
            "pi-review",
            "---\nname: pi-review\ndescription: Pi project skill\n---\n",
        );
        write_skill(
            &home.0.join(".pi/agent/skills"),
            "pi-global",
            "---\nname: pi-global\ndescription: Pi user skill\n---\n",
        );

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let project_skill = skills.iter().find(|s| s.name == "pi-review").unwrap();
        assert_eq!(project_skill.source, "pi");
        assert_eq!(project_skill.scope, "project");
        let user_skill = skills.iter().find(|s| s.name == "pi-global").unwrap();
        assert_eq!(user_skill.source, "pi");
        assert_eq!(user_skill.scope, "user");
    }

    #[test]
    fn discovers_fx_project_and_user_skills() {
        let project = tmp("proj-fx");
        let home = tmp("home-fx");
        write_skill(
            &project.0.join(".fx/skills"),
            "fx-review",
            "---\nname: fx-review\ndescription: fx project skill\n---\n",
        );
        write_skill(
            &home.0.join(".fx/skills"),
            "fx-global",
            "---\nname: fx-global\ndescription: fx user skill\n---\n",
        );

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let project_skill = skills.iter().find(|s| s.name == "fx-review").unwrap();
        assert_eq!(project_skill.source, "fx");
        assert_eq!(project_skill.scope, "project");
        let user_skill = skills.iter().find(|s| s.name == "fx-global").unwrap();
        assert_eq!(user_skill.source, "fx");
        assert_eq!(user_skill.scope, "user");
    }

    #[test]
    fn discovers_grok_project_and_user_skills() {
        let project = tmp("proj-grok");
        let home = tmp("home-grok");
        write_skill(
            &project.0.join(".grok/skills"),
            "grok-review",
            "---\nname: grok-review\ndescription: grok project skill\n---\n",
        );
        write_skill(
            &home.0.join(".grok/skills"),
            "grok-global",
            "---\nname: grok-global\ndescription: grok user skill\n---\n",
        );

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let project_skill = skills.iter().find(|s| s.name == "grok-review").unwrap();
        assert_eq!(project_skill.source, "grok");
        assert_eq!(project_skill.scope, "project");
        let user_skill = skills.iter().find(|s| s.name == "grok-global").unwrap();
        assert_eq!(user_skill.source, "grok");
        assert_eq!(user_skill.scope, "user");
    }

    #[test]
    fn discovers_hermes_project_and_user_skills() {
        let project = tmp("proj-hermes");
        let home = tmp("home-hermes");
        write_skill(
            &project.0.join(".hermes/skills"),
            "hermes-review",
            "---\nname: hermes-review\ndescription: Hermes project skill\n---\n",
        );
        write_skill(
            &home.0.join(".hermes/skills"),
            "hermes-global",
            "---\nname: hermes-global\ndescription: Hermes user skill\n---\n",
        );

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let project_skill = skills.iter().find(|s| s.name == "hermes-review").unwrap();
        assert_eq!(project_skill.source, "hermes");
        assert_eq!(project_skill.scope, "project");
        let user_skill = skills.iter().find(|s| s.name == "hermes-global").unwrap();
        assert_eq!(user_skill.source, "hermes");
        assert_eq!(user_skill.scope, "user");
    }

    #[test]
    fn discovers_antigravity_user_skills() {
        let project = tmp("proj-agy");
        let home = tmp("home-agy");
        write_skill(
            &home.0.join(".gemini/antigravity/skills"),
            "agy-review",
            "---\nname: agy-review\ndescription: Antigravity user skill\n---\n",
        );
        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let agy = skills.iter().find(|s| s.name == "agy-review").unwrap();
        assert_eq!(agy.source, "antigravity");
        assert_eq!(agy.scope, "user");
        for dir in [
            ".gemini/config/skills",
            ".gemini/antigravity-cli/skills",
            ".gemini/skills",
        ] {
            let name = dir.replace(['.', '/'], "-").trim_matches('-').to_string();
            write_skill(
                &home.0.join(dir),
                &name,
                &format!("---\nname: {name}\ndescription: agy CLI skill\n---\n"),
            );
            let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
            let found = skills.iter().find(|s| s.name == name).unwrap();
            assert_eq!(found.source, "antigravity");
        }
    }

    #[test]
    fn antigravity_skills_do_not_shadow_existing_providers() {
        let project = tmp("proj-agy-shadow");
        let home = tmp("home-agy-shadow");
        for (root, desc) in [
            (home.0.join(".omp/agent/skills"), "OMP agent skill"),
            (
                home.0.join(".gemini/antigravity/skills"),
                "Antigravity user skill",
            ),
        ] {
            write_skill(
                &root,
                "shared-name",
                &format!("---\nname: shared-name\ndescription: {desc}\n---\n"),
            );
        }
        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let skill = skills.iter().find(|s| s.name == "shared-name").unwrap();
        assert_eq!(skill.description, "OMP agent skill");
        assert_eq!(skill.source, "omp");
    }

    #[test]
    fn discovers_installed_claude_plugin_skills() {
        let project = tmp("proj-claude-plugin");
        let home = tmp("home-claude-plugin");
        let plugin = home
            .0
            .join(".claude/plugins/cache/community/workflow-kit/1.2.3");
        write_skill(
            &plugin.join("skills"),
            "quick-plan",
            "---\nname: quick-plan\ndescription: Plan from plugin\n---\n",
        );
        write_skill(
            &home.0.join(".claude/skills"),
            "quick-plan",
            "---\nname: quick-plan\ndescription: Personal plan\n---\n",
        );
        std::fs::create_dir_all(home.0.join(".claude/plugins")).unwrap();
        std::fs::write(
            home.0.join(".claude/plugins/installed_plugins.json"),
            r#"{"version":2,"plugins":{"workflow-kit@community":[{"scope":"user","installPath":"~/.claude/plugins/cache/community/workflow-kit/1.2.3","version":"1.2.3"}]}}"#,
        )
        .unwrap();

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        assert!(!skills
            .iter()
            .any(|skill| skill.name.starts_with("workflow-kit:")));
        write_plugin_setting(&home.0, "settings.json", "workflow-kit@community", true);

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let skill = skills
            .iter()
            .find(|skill| skill.name == "workflow-kit:quick-plan")
            .unwrap();
        assert_eq!(skill.description, "Plan from plugin");
        assert_eq!(skill.source, "claude");
        assert_eq!(skill.scope, "user");
        assert!(skill
            .path
            .ends_with("workflow-kit/1.2.3/skills/quick-plan/SKILL.md"));
        assert!(skills.iter().any(|skill| skill.name == "quick-plan"));
    }

    #[test]
    fn discovers_synced_only_claude_plugin_skills_with_settings_precedence() {
        let home = tmp("home-claude-synced");
        let project = home.0.join("repo");
        std::fs::create_dir_all(project.join(".git")).unwrap();

        let bucket = home.0.join(".claude/plugins/synced/org_bucket");
        let gen2 = bucket.join("design~g2");
        write_skill(
            &gen2.join("skills"),
            "layout",
            "---\nname: layout\ndescription: Synced layout\n---\n",
        );
        std::fs::create_dir_all(gen2.join(".claude-plugin")).unwrap();
        std::fs::write(
            gen2.join(".claude-plugin/plugin.json"),
            r#"{"name":"studio-kit"}"#,
        )
        .unwrap();
        std::fs::write(
            bucket.join("manifest.json"),
            r#"{"plugins":[{"name":"design","generation":2}]}"#,
        )
        .unwrap();

        // Absent installed_plugins.json and absent settings: synced plugins default to on.
        let skills = list_skills_from(Some(&project), Some(&home.0), None);
        let skill = skills
            .iter()
            .find(|skill| skill.name == "studio-kit:layout")
            .unwrap();
        assert_eq!(skill.source, "claude");
        assert_eq!(skill.scope, "user");

        // User false is overridden by project-local true (first boolean wins).
        write_plugin_setting(&home.0, "settings.json", "studio-kit@synced", false);
        assert!(!list_skills_from(Some(&project), Some(&home.0), None)
            .iter()
            .any(|skill| skill.name == "studio-kit:layout"));
        write_plugin_setting(&project, "settings.local.json", "studio-kit@synced", true);
        assert!(list_skills_from(Some(&project), Some(&home.0), None)
            .iter()
            .any(|skill| skill.name == "studio-kit:layout"));

        // Project-local false overrides user true.
        write_plugin_setting(&home.0, "settings.json", "studio-kit@synced", true);
        write_plugin_setting(&project, "settings.local.json", "studio-kit@synced", false);
        assert!(!list_skills_from(Some(&project), Some(&home.0), None)
            .iter()
            .any(|skill| skill.name == "studio-kit:layout"));
    }

    #[test]
    fn claude_project_plugins_only_apply_to_their_project() {
        let project = tmp("proj-claude-scoped");
        let other = tmp("other-claude-scoped");
        let home = tmp("home-claude-scoped");
        let plugin = home
            .0
            .join(".claude/plugins/cache/community/workflow-kit/2.0.0");
        write_skill(
            &plugin.join("skills"),
            "feature-delivery",
            "---\nname: feature-delivery\ndescription: Deliver feature\n---\n",
        );
        std::fs::create_dir_all(home.0.join(".claude/plugins")).unwrap();
        let registry = serde_json::json!({
            "version": 2,
            "plugins": {
                "workflow-kit@community": [{
                    "scope": "project",
                    "projectPath": project.0.to_string_lossy(),
                    "installPath": plugin.to_string_lossy(),
                    "version": "2.0.0"
                }]
            }
        });
        std::fs::write(
            home.0.join(".claude/plugins/installed_plugins.json"),
            serde_json::to_vec(&registry).unwrap(),
        )
        .unwrap();

        let nested = project.0.join("src");
        std::fs::create_dir_all(&nested).unwrap();
        write_plugin_setting(&project.0, "settings.json", "workflow-kit@community", true);
        let matching = list_skills_from(Some(&nested), Some(&home.0), None);
        let skill = matching
            .iter()
            .find(|skill| skill.name == "workflow-kit:feature-delivery")
            .unwrap();
        assert_eq!(skill.scope, "project");

        let unrelated = list_skills_from(Some(&other.0), Some(&home.0), None);
        assert!(!unrelated
            .iter()
            .any(|skill| skill.name == "workflow-kit:feature-delivery"));
    }

    #[test]
    fn disabled_claude_plugin_skills_are_hidden() {
        let project = tmp("proj-claude-disabled");
        let home = tmp("home-claude-disabled");
        let plugin = home
            .0
            .join(".claude/plugins/cache/community/workflow-kit/1.2.3");
        write_skill(
            &plugin.join("skills"),
            "quick-plan",
            "---\nname: quick-plan\ndescription: Plan from plugin\n---\n",
        );
        std::fs::create_dir_all(home.0.join(".claude/plugins")).unwrap();
        std::fs::write(
            home.0.join(".claude/plugins/installed_plugins.json"),
            r#"{"version":2,"plugins":{"workflow-kit@community":[{"scope":"user","installPath":"~/.claude/plugins/cache/community/workflow-kit/1.2.3","version":"1.2.3"}]}}"#,
        )
        .unwrap();
        write_plugin_setting(&home.0, "settings.json", "workflow-kit@community", false);

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        assert!(!skills
            .iter()
            .any(|skill| skill.name == "workflow-kit:quick-plan"));
    }

    #[test]
    fn claude_plugin_enablement_uses_local_project_user_precedence() {
        let project = tmp("proj-claude-precedence");
        let nested = project.0.join("src");
        let home = tmp("home-claude-precedence");
        std::fs::create_dir_all(&nested).unwrap();
        write_plugin_setting(&home.0, "settings.json", "workflow-kit@community", false);
        write_plugin_setting(&project.0, "settings.json", "workflow-kit@community", true);
        assert!(claude_plugin_enabled(
            &home.0,
            &nested,
            "workflow-kit@community"
        ));
        write_plugin_setting(
            &project.0,
            "settings.local.json",
            "workflow-kit@community",
            false,
        );
        assert!(!claude_plugin_enabled(
            &home.0,
            &nested,
            "workflow-kit@community"
        ));
    }

    #[test]
    fn claude_plugin_settings_stop_at_git_and_home_boundaries() {
        let home = tmp("home-claude-boundary");
        let parent = home.0.join("workspace");
        let repo = parent.join("repo");
        let nested = repo.join("packages/app");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::create_dir_all(repo.join(".git")).unwrap();

        let id = "workflow-kit@community";
        write_plugin_setting(&home.0, "settings.json", id, true);
        write_plugin_setting(&home.0, "settings.local.json", id, false);
        write_plugin_setting(&parent, "settings.json", id, false);

        // Nested repo must not inherit parent settings above `.git` or home-local settings.
        assert!(claude_plugin_enabled(&home.0, &nested, id));

        // In-repo settings at the `.git` root still override profile settings.
        write_plugin_setting(&repo, "settings.json", id, false);
        assert!(!claude_plugin_enabled(&home.0, &nested, id));

        // A `.git` file (worktree/submodule) also stops parent lookup.
        let worktree = parent.join("wt");
        let wt_nested = worktree.join("src");
        std::fs::create_dir_all(&wt_nested).unwrap();
        std::fs::write(worktree.join(".git"), "gitdir: ../repo/.git/worktrees/wt\n").unwrap();
        assert!(claude_plugin_enabled(&home.0, &wt_nested, id));
        write_plugin_setting(&worktree, "settings.local.json", id, false);
        assert!(!claude_plugin_enabled(&home.0, &wt_nested, id));

        // Unversioned folder under home stops before home so home-local never overrides profile.
        let loose = home.0.join("scratch/notes");
        std::fs::create_dir_all(&loose).unwrap();
        assert!(claude_plugin_enabled(&home.0, &loose, id));

        // Home itself and empty cwd (no project) skip project files and use profile settings.
        assert!(claude_plugin_enabled(&home.0, &home.0, id));
        assert!(claude_plugin_enabled(&home.0, Path::new(""), id));
    }

    #[test]
    fn managed_plugin_settings_apply_dropins_in_order() {
        let root = tmp("managed-settings");
        let plugin_id = "workflow-kit@community";
        let base = serde_json::json!({ "enabledPlugins": { plugin_id: true } });
        std::fs::write(
            root.0.join("managed-settings.json"),
            serde_json::to_vec(&base).unwrap(),
        )
        .unwrap();
        let dropins = root.0.join("managed-settings.d");
        std::fs::create_dir_all(&dropins).unwrap();
        let earlier = serde_json::json!({ "enabledPlugins": { plugin_id: true } });
        let later = serde_json::json!({ "enabledPlugins": { plugin_id: false } });
        std::fs::write(
            dropins.join("10-enable.json"),
            serde_json::to_vec(&earlier).unwrap(),
        )
        .unwrap();
        std::fs::write(
            dropins.join("20-disable.json"),
            serde_json::to_vec(&later).unwrap(),
        )
        .unwrap();

        assert_eq!(
            managed_plugin_setting_from_root(&root.0, plugin_id),
            Some(false)
        );
    }

    #[test]
    fn without_a_project_only_this_computers_own_skills_are_listed() {
        let project = tmp("no-project-skills-project");
        let home = tmp("no-project-skills-home");
        write_skill(
            &project.0.join(".agents/skills"),
            "in-project",
            "# in project",
        );
        write_skill(&home.0.join(".agents/skills"), "personal", "# personal");
        let skills = list_skills_from(None, Some(&home.0), None);
        let names: Vec<_> = skills.iter().map(|skill| skill.name.as_str()).collect();
        assert_eq!(names, ["personal"]);
        assert_eq!(skills[0].scope, "user");
    }

    #[test]
    fn path_is_within_fails_closed_when_either_path_is_missing() {
        let root = tmp("path-root");
        let nested = root.0.join("src");
        std::fs::create_dir_all(&nested).unwrap();
        assert!(path_is_within(&nested, &root.0));
        assert!(!path_is_within(&root.0.join("missing"), &root.0));
        assert!(!path_is_within(&nested, &root.0.join("missing")));
    }

    #[test]
    fn ignores_unregistered_claude_plugin_cache_versions() {
        let project = tmp("proj-claude-stale");
        let home = tmp("home-claude-stale");
        let stale = home
            .0
            .join(".claude/plugins/cache/community/workflow-kit/0.9.0");
        write_skill(
            &stale.join("skills"),
            "stale-skill",
            "---\nname: stale-skill\ndescription: Old cached skill\n---\n",
        );
        std::fs::create_dir_all(home.0.join(".claude/plugins")).unwrap();
        std::fs::write(
            home.0.join(".claude/plugins/installed_plugins.json"),
            r#"{"version":2,"plugins":{}}"#,
        )
        .unwrap();

        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        assert!(!skills.iter().any(|skill| skill.name == "stale-skill"));
    }

    #[test]
    fn skips_dirs_without_skill_md() {
        let project = tmp("empty");
        std::fs::create_dir_all(project.0.join(".agents/skills/nope")).unwrap();
        let skills = list_skills_from(Some(&project.0), None, None);
        assert!(skills.is_empty());
    }
    #[test]
    fn disabled_project_skill_falls_back_to_same_name_personal_skill() {
        let project = tmp("proj-fallback");
        let home = tmp("home-fallback");
        write_skill(
            &project.0.join(".agents/skills"),
            "review",
            "---\nname: review\ndescription: Project review\n---\n",
        );
        write_skill(
            &home.0.join(".agents/skills"),
            "review",
            "---\nname: review\ndescription: Personal review\n---\n",
        );

        let project_skill_path =
            crate::fs::path_to_js(&project.0.join(".agents/skills/review/SKILL.md"));
        let personal_skill_path =
            crate::fs::path_to_js(&home.0.join(".agents/skills/review/SKILL.md"));

        // 1. When neither is disabled, project skill wins.
        let enabled_skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let review = enabled_skills.iter().find(|s| s.name == "review").unwrap();
        assert_eq!(review.description, "Project review");
        assert_eq!(review.path, project_skill_path);
        assert_eq!(review.scope, "project");

        // 2. When only project skill is disabled, personal skill is active fallback.
        let fallback_skills = list_skills_from(
            Some(&project.0),
            Some(&home.0),
            Some(std::slice::from_ref(&project_skill_path)),
        );
        let review = fallback_skills.iter().find(|s| s.name == "review").unwrap();
        assert_eq!(review.description, "Personal review");
        assert_eq!(review.path, personal_skill_path);
        assert_eq!(review.scope, "user");

        // 3. When project skill is re-enabled, project skill wins again.
        let restored_skills = list_skills_from(Some(&project.0), Some(&home.0), Some(&[]));
        let review = restored_skills.iter().find(|s| s.name == "review").unwrap();
        assert_eq!(review.description, "Project review");
        assert_eq!(review.path, project_skill_path);

        // 4. When both are disabled, skill is omitted from catalog.
        let none_skills = list_skills_from(
            Some(&project.0),
            Some(&home.0),
            Some(&[project_skill_path.clone(), personal_skill_path.clone()]),
        );
        assert!(none_skills.iter().all(|s| s.name != "review"));

        // 5. When lower-priority personal skill is disabled, project winner is unaffected.
        let winner_skills = list_skills_from(
            Some(&project.0),
            Some(&home.0),
            Some(std::slice::from_ref(&personal_skill_path)),
        );
        let review = winner_skills.iter().find(|s| s.name == "review").unwrap();
        assert_eq!(review.description, "Project review");
        assert_eq!(review.path, project_skill_path);
    }

    #[cfg(windows)]
    #[test]
    fn disabled_skill_matching_handles_windows_separators_and_case() {
        let project = tmp("proj-sep");
        let home = tmp("home-sep");
        write_skill(
            &project.0.join(".agents/skills"),
            "fmt",
            "---\nname: fmt\ndescription: Project fmt\n---\n",
        );
        write_skill(
            &home.0.join(".agents/skills"),
            "fmt",
            "---\nname: fmt\ndescription: Personal fmt\n---\n",
        );

        // Windows: verify both backslash separator handling and case-insensitivity
        let raw_project_path = project
            .0
            .join(".agents/skills/fmt/SKILL.md")
            .to_string_lossy()
            .replace('/', "\\")
            .to_uppercase();
        let skills = list_skills_from(Some(&project.0), Some(&home.0), Some(&[raw_project_path]));
        let fmt = skills.iter().find(|s| s.name == "fmt").unwrap();
        assert_eq!(fmt.description, "Personal fmt");
        assert_eq!(fmt.scope, "user");
    }

    #[cfg(unix)]
    #[test]
    fn disabled_skill_matching_preserves_distinct_unix_paths_with_backslashes() {
        let project = tmp("proj-unix-bs");
        let skill_with_bs_dir = project.0.join(".agents/skills/a\\b");
        write_skill(
            skill_with_bs_dir.parent().unwrap(),
            "a\\b",
            "---\nname: slash-skill\ndescription: Slash skill\n---\n",
        );
        let nested_file = project.0.join(".agents/skills/a/b/SKILL.md");
        std::fs::create_dir_all(nested_file.parent().unwrap()).unwrap();
        std::fs::write(
            &nested_file,
            "---\nname: nested-skill\ndescription: Nested\n---\n",
        )
        .unwrap();

        assert!(skill_with_bs_dir.join("SKILL.md").exists());
        assert!(nested_file.exists());

        let nested_path = crate::fs::path_to_js(&nested_file);
        let skills = list_skills_from(Some(&project.0), None, Some(&[nested_path]));
        let slash_skill = skills.iter().find(|s| s.name == "slash-skill");
        assert!(
            slash_skill.is_some(),
            "distinct backslash path on Unix must not be disabled by colliding slash path"
        );
    }

    #[test]
    fn lists_codex_system_skills_from_the_hidden_folder() {
        let project = tmp("codex-proj");
        let home = tmp("codex-home");
        write_skill(
            &home.0.join(".codex/skills/.system"),
            "imagegen",
            "---
name: imagegen
description: Make images
---
",
        );
        let skills = list_skills_from(Some(&project.0), Some(&home.0), None);
        let imagegen = skills
            .iter()
            .find(|skill| skill.name == "imagegen")
            .unwrap();
        assert_eq!(
            (imagegen.source.as_str(), imagegen.scope.as_str()),
            ("codex", "user")
        );
    }

    fn b64(bytes: &[u8]) -> String {
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)
    }

    fn file(path: &str, bytes: &[u8]) -> SkillFile {
        SkillFile {
            path: path.to_string(),
            data: b64(bytes),
        }
    }

    fn skill_md_in(home: &Path, folder: &str) -> String {
        crate::fs::path_to_js(&home.join(".agents/skills").join(folder).join("SKILL.md"))
    }

    #[test]
    fn export_returns_every_file_with_relative_paths() {
        let project = tmp("exp-proj");
        let home = tmp("exp-home");
        let root = home.0.join(".agents/skills");
        write_skill(&root, "tool", "---\nname: tool\n---\nbody");
        std::fs::create_dir_all(root.join("tool/scripts/deep")).unwrap();
        std::fs::write(root.join("tool/scripts/run.sh"), b"echo hi").unwrap();
        std::fs::write(root.join("tool/scripts/deep/data.bin"), [0u8, 255, 7]).unwrap();
        std::fs::write(root.join("tool/.DS_Store"), b"junk").unwrap();

        let bundle = skill_export_from(
            &skill_md_in(&home.0, "tool"),
            Some(&project.0),
            Some(&home.0),
        )
        .unwrap();
        assert_eq!(bundle.name, "tool");
        let paths: Vec<_> = bundle.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(
            paths,
            ["SKILL.md", "scripts/deep/data.bin", "scripts/run.sh"]
        );
        let data = bundle
            .files
            .iter()
            .find(|f| f.path.ends_with("data.bin"))
            .unwrap();
        assert_eq!(data.data, b64(&[0u8, 255, 7]));
    }

    #[test]
    fn export_refuses_paths_that_are_not_listed_skills() {
        let project = tmp("exp-ref-proj");
        let home = tmp("exp-ref-home");
        std::fs::write(home.0.join("secret.md"), "x").unwrap();
        let stray = project.0.join("notes");
        write_skill(&stray, "idea", "# idea");
        for path in [
            crate::fs::path_to_js(&home.0.join("secret.md")),
            crate::fs::path_to_js(&stray.join("idea/SKILL.md")),
        ] {
            let error = skill_export_from(&path, Some(&project.0), Some(&home.0)).unwrap_err();
            assert!(error.contains("not one of the skills"), "{error}");
        }
    }

    #[test]
    fn export_without_a_project_covers_personal_skills_only() {
        let project = tmp("exp-nop-proj");
        let home = tmp("exp-nop-home");
        write_skill(&home.0.join(".agents/skills"), "mine", "# mine");
        write_skill(&project.0.join(".agents/skills"), "theirs", "# theirs");
        let mine = skill_md_in(&home.0, "mine");
        assert_eq!(
            skill_export_from(&mine, None, Some(&home.0)).unwrap().name,
            "mine"
        );
        let theirs = skill_md_in(&project.0, "theirs");
        let error = skill_export_from(&theirs, None, Some(&home.0)).unwrap_err();
        assert!(error.contains("not one of the skills"), "{error}");
        assert!(skill_export_from(&theirs, Some(&project.0), Some(&home.0)).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn export_does_not_follow_links_out_of_the_skill_folder() {
        let project = tmp("exp-link-proj");
        let home = tmp("exp-link-home");
        let outside = tmp("exp-link-outside");
        std::fs::write(outside.0.join("secret.txt"), "secret").unwrap();
        let root = home.0.join(".agents/skills");
        write_skill(&root, "linked", "# linked");
        std::os::unix::fs::symlink(outside.0.join("secret.txt"), root.join("linked/leak.txt"))
            .unwrap();
        std::os::unix::fs::symlink(&outside.0, root.join("linked/dir")).unwrap();
        let bundle = skill_export_from(
            &skill_md_in(&home.0, "linked"),
            Some(&project.0),
            Some(&home.0),
        )
        .unwrap();
        let paths: Vec<_> = bundle.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["SKILL.md"]);
    }

    #[test]
    fn export_enforces_count_and_size_limits() {
        let project = tmp("exp-lim-proj");
        let home = tmp("exp-lim-home");
        let root = home.0.join(".agents/skills");
        let export = |folder: &str| {
            skill_export_from(
                &skill_md_in(&home.0, folder),
                Some(&project.0),
                Some(&home.0),
            )
        };

        write_skill(&root, "many", "# many");
        for i in 0..200 {
            std::fs::write(root.join(format!("many/f{i:03}.txt")), "x").unwrap();
        }
        assert!(export("many").unwrap_err().contains("more than 200 files"));

        write_skill(&root, "big", "# big");
        std::fs::write(root.join("big/blob.bin"), vec![1u8; 32 * 1024 * 1024 + 1]).unwrap();
        assert!(export("big").unwrap_err().contains("larger than 32 MiB"));

        write_skill(&root, "huge", "# huge");
        for i in 0..5 {
            std::fs::write(
                root.join(format!("huge/p{i}.bin")),
                vec![1u8; 32 * 1024 * 1024],
            )
            .unwrap();
        }
        assert!(export("huge").unwrap_err().contains("64 MiB in total"));
    }

    #[test]
    fn import_writes_under_the_personal_agents_folder_and_round_trips() {
        let project = tmp("imp-proj");
        let source = tmp("imp-src");
        let target = tmp("imp-dst");
        let root = source.0.join(".agents/skills");
        write_skill(&root, "tool", "---\nname: tool\n---\nbody");
        std::fs::create_dir_all(root.join("tool/refs")).unwrap();
        let blob: Vec<u8> = (0..=255u8).collect();
        std::fs::write(root.join("tool/refs/blob.bin"), &blob).unwrap();
        let bundle = skill_export_from(
            &skill_md_in(&source.0, "tool"),
            Some(&project.0),
            Some(&source.0),
        )
        .unwrap();

        let written = skill_import_into(&target.0, &bundle.name, &bundle.files, false).unwrap();
        assert_eq!(written, skill_md_in(&target.0, "tool"));
        let dest = target.0.join(".agents/skills/tool");
        assert_eq!(std::fs::read(dest.join("refs/blob.bin")).unwrap(), blob);
        assert_eq!(
            std::fs::read_to_string(dest.join("SKILL.md")).unwrap(),
            "---\nname: tool\n---\nbody"
        );
        let listed = list_skills_from(None, Some(&target.0), None);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].path, written);
    }

    #[test]
    fn import_rejects_bad_names_paths_and_missing_skill_md() {
        let home = tmp("imp-bad");
        let ok = file("SKILL.md", b"# x");
        let import =
            |name: &str, files: &[SkillFile]| skill_import_into(&home.0, name, files, false);
        for name in ["", "Bad", "a--b", "-a", "a/b", "..", &"a".repeat(65)] {
            assert!(
                import(name, std::slice::from_ref(&ok)).is_err(),
                "name {name:?}"
            );
        }
        for path in [
            "../evil.md",
            "a/../../evil.md",
            "/abs.md",
            "C:/abs.md",
            "C:evil.md",
            "a//b.md",
            "./a.md",
            "a\\b.md",
            "nul\0.md",
            "",
            "a/",
            "CON.txt",
        ] {
            let result = import("tool", &[ok.clone(), file(path, b"x")]);
            assert!(result.is_err(), "path {path:?}");
        }
        assert!(import("tool", &[file("docs/SKILL.md", b"x")])
            .unwrap_err()
            .contains("top level"));
        let dup = import(
            "tool",
            &[ok.clone(), file("a.md", b"1"), file("A.md", b"2")],
        );
        assert!(dup.is_err());
        let invalid = SkillFile {
            path: "SKILL.md".into(),
            data: "***".into(),
        };
        assert!(import("tool", &[invalid]).is_err());
        assert!(!home.0.join(".agents/skills/tool").exists());
        assert!(!home.0.join("evil.md").exists());
    }

    #[test]
    fn import_enforces_limits_on_decoded_bytes() {
        let home = tmp("imp-lim");
        let ok = file("SKILL.md", b"# x");
        let mut many = vec![ok.clone()];
        many.extend((0..200).map(|i| file(&format!("f{i}.txt"), b"x")));
        assert!(skill_import_into(&home.0, "tool", &many, false)
            .unwrap_err()
            .contains("more than 200 files"));
        let big = file("blob.bin", &vec![1u8; 32 * 1024 * 1024 + 1]);
        assert!(
            skill_import_into(&home.0, "tool", &[ok.clone(), big], false)
                .unwrap_err()
                .contains("32 MiB")
        );
        let mut all = vec![ok];
        all.extend((0..5).map(|i| file(&format!("p{i}.bin"), &vec![1u8; 32 * 1024 * 1024])));
        assert!(skill_import_into(&home.0, "tool", &all, false)
            .unwrap_err()
            .contains("64 MiB in total"));
    }

    #[test]
    fn import_refuses_an_existing_skill_unless_overwriting_and_swaps_cleanly() {
        let home = tmp("imp-over");
        let first = [file("SKILL.md", b"# one"), file("old.txt", b"old")];
        skill_import_into(&home.0, "tool", &first, false).unwrap();

        let second = [file("SKILL.md", b"# two"), file("new.txt", b"new")];
        let error = skill_import_into(&home.0, "tool", &second, false).unwrap_err();
        assert!(error.starts_with("SKILL_EXISTS:"), "{error}");
        let dest = home.0.join(".agents/skills/tool");
        assert_eq!(
            std::fs::read_to_string(dest.join("SKILL.md")).unwrap(),
            "# one"
        );

        skill_import_into(&home.0, "tool", &second, true).unwrap();
        assert_eq!(
            std::fs::read_to_string(dest.join("SKILL.md")).unwrap(),
            "# two"
        );
        assert!(dest.join("new.txt").exists());
        assert!(!dest.join("old.txt").exists());
        let leftovers: Vec<_> = std::fs::read_dir(home.0.join(".agents/skills"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(leftovers, ["tool"]);
    }

    #[test]
    fn a_failed_import_leaves_the_existing_skill_untouched() {
        let home = tmp("imp-fail");
        skill_import_into(&home.0, "tool", &[file("SKILL.md", b"# one")], false).unwrap();
        // A file and a folder with the same name cannot both be written.
        let broken = [
            file("SKILL.md", b"# two"),
            file("a", b"file"),
            file("a/b.txt", b"nested"),
        ];
        assert!(skill_import_into(&home.0, "tool", &broken, true).is_err());
        let dest = home.0.join(".agents/skills/tool");
        assert_eq!(
            std::fs::read_to_string(dest.join("SKILL.md")).unwrap(),
            "# one"
        );
        let entries = std::fs::read_dir(home.0.join(".agents/skills"))
            .unwrap()
            .count();
        assert_eq!(entries, 1);
    }
}
