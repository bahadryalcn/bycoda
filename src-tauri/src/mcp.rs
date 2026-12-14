use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::dirs_home;
use crate::fs::expand_home;
mod config;
mod config_read;
#[cfg(test)]
mod discovery_tests;
pub(crate) mod enablement;
#[path = "mcp_jsonc.rs"]
mod jsonc;
pub(crate) mod oauth_callback;
pub(crate) mod remote_config;
pub(crate) mod server_config;
use config::write_json_config;
#[cfg(test)]
use config::{publish_config, publish_new_config, write_json_config_inner};

#[cfg(any(target_os = "windows", test))]
fn windows_byshoot_cli_candidates(
    local_data_dir: Option<PathBuf>,
    program_files: Option<PathBuf>,
) -> Vec<PathBuf> {
    [local_data_dir, program_files]
        .into_iter()
        .flatten()
        .flat_map(|base| {
            [
                base.join("byshoot").join("byshoot-cli.exe"),
                base.join("ByShoot").join("byshoot-cli.exe"),
            ]
        })
        .collect()
}

#[cfg(any(target_os = "macos", test))]
fn macos_byshoot_cli_candidates(home: Option<PathBuf>) -> Vec<PathBuf> {
    [
        Some(PathBuf::from("/Applications")),
        home.map(|dir| dir.join("Applications")),
    ]
    .into_iter()
    .flatten()
    .flat_map(|base| {
        [
            base.join("byshoot.app")
                .join("Contents")
                .join("MacOS")
                .join("byshoot-cli"),
            base.join("ByShoot.app")
                .join("Contents")
                .join("MacOS")
                .join("byshoot-cli"),
        ]
    })
    .collect()
}

#[cfg(any(not(any(target_os = "windows", target_os = "macos")), test))]
fn unix_byshoot_cli_candidates(home: Option<PathBuf>) -> Vec<PathBuf> {
    [
        Some(PathBuf::from("/usr/bin/byshoot-cli")),
        Some(PathBuf::from("/usr/local/bin/byshoot-cli")),
        home.map(|dir| dir.join(".local").join("bin").join("byshoot-cli")),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn find_byshoot_cli(candidates: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    candidates
        .into_iter()
        .find(|path| path.is_absolute() && path.is_file())
}

/// Resolve only the standard local install. The handoff cannot supply executable paths.
#[tauri::command]
pub(crate) fn mcp_byshoot_cli(window: tauri::WebviewWindow) -> Option<PathBuf> {
    if !crate::window::is_workspace_window(window.label()) {
        return None;
    }
    #[cfg(target_os = "windows")]
    let candidates = {
        use tauri::Manager;
        windows_byshoot_cli_candidates(
            window.path().local_data_dir().ok(),
            std::env::var_os("ProgramFiles").map(PathBuf::from),
        )
    };
    #[cfg(target_os = "macos")]
    let candidates = macos_byshoot_cli_candidates(dirs_home().map(PathBuf::from));
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let candidates = unix_byshoot_cli_candidates(dirs_home().map(PathBuf::from));
    find_byshoot_cli(candidates)
}

fn claude_desktop_config(home: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        home.join("Library/Application Support/Claude/claude_desktop_config.json")
    }
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Roaming"))
            .join("Claude/claude_desktop_config.json")
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        home.join(".config/Claude/claude_desktop_config.json")
    }
}

fn server_from_json(provider: &str, name: &str, config: &str) -> Result<(String, Value), String> {
    let value: Value = serde_json::from_str(config).map_err(|e| format!("Invalid JSON: {e}"))?;
    let (name, mut server) = if let Some(servers) = value.get("mcpServers") {
        let servers = servers.as_object().ok_or("mcpServers must be an object")?;
        if servers.len() != 1 {
            return Err("Add one server at a time".into());
        }
        let (server_name, server) = servers.iter().next().unwrap();
        if !name.trim().is_empty() && name.trim() != server_name {
            return Err("Name does not match the mcpServers entry".into());
        }
        (server_name.clone(), server.clone())
    } else {
        (name.trim().to_owned(), value)
    };
    if name.is_empty() || name.chars().any(char::is_control) {
        return Err("Server name cannot be empty or contain control characters".into());
    }
    if provider != "opencode"
        && !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Server name must use letters, numbers, hyphens, or underscores".into());
    }
    if !server.is_object() {
        return Err("Server configuration must be an object".into());
    }
    if provider == "opencode" {
        if let Some(parts) = server.get("command").and_then(Value::as_array) {
            let parts = parts
                .iter()
                .map(|part| {
                    part.as_str()
                        .filter(|text| !text.is_empty())
                        .map(str::to_owned)
                })
                .collect::<Option<Vec<_>>>()
                .ok_or("OpenCode command must contain non-empty strings")?;
            let (command, args) = parts
                .split_first()
                .ok_or("OpenCode command cannot be empty")?;
            let object = server.as_object_mut().unwrap();
            if object.contains_key("args") {
                return Err("Use either a command array or separate args".into());
            }
            object.insert("command".into(), Value::String(command.clone()));
            object.insert("args".into(), serde_json::json!(args));
        }
    }
    let command = server
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    let url = server
        .get("url")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    if command == url {
        return Err("Server needs either a command or a URL".into());
    }
    Ok((name, server))
}

#[tauri::command]
pub async fn mcp_add(
    cwd: String,
    provider: String,
    scope: String,
    name: String,
    config: String,
) -> Result<(), String> {
    add(cwd, provider, scope, name, config, None).await
}

async fn add(
    cwd: String,
    provider: String,
    scope: String,
    name: String,
    config: String,
    binary_path: Option<String>,
) -> Result<(), String> {
    let (name, server) = server_from_json(&provider, &name, &config)?;
    tauri::async_runtime::spawn_blocking(move || {
        let home = dirs_home().ok_or("Home directory not found")?;
        let project = expand_home(&cwd);
        if !project.is_dir() {
            return Err("Project directory does not exist".into());
        }
        match provider.as_str() {
            "cursor" | "claude_desktop" => {
                let path = match (provider.as_str(), scope.as_str()) {
                    ("cursor", "user") => Path::new(&home).join(".cursor/mcp.json"),
                    ("cursor", "project") => project.join(".cursor/mcp.json"),
                    ("claude_desktop", "user") => claude_desktop_config(Path::new(&home)),
                    _ => return Err("Unsupported scope for this provider".into()),
                };
                if provider == "claude_desktop" && server.get("command").is_none() {
                    return Err("Claude Desktop local configuration requires a command".into());
                }
                write_json_server(&path, &name, server)
            }
            "opencode" => {
                if !matches!(scope.as_str(), "user" | "project") {
                    return Err("Invalid OpenCode MCP scope".into());
                }
                let major = crate::harness::opencode_major_version(&cwd, binary_path.as_deref())?;
                let override_path = std::env::var_os("OPENCODE_CONFIG").map(PathBuf::from);
                let path = opencode_config_path(
                    Path::new(&home),
                    &project,
                    &scope,
                    override_path.as_deref(),
                );
                write_opencode_server(&path, &name, server, major)
            }
            "claude" | "codex" => crate::harness::add_mcp_via_cli(
                &provider,
                &scope,
                &cwd,
                &name,
                &server,
                binary_path.as_deref(),
            ),
            _ => Err("Unsupported MCP provider".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn opencode_config_path(
    home: &Path,
    project: &Path,
    scope: &str,
    override_path: Option<&Path>,
) -> PathBuf {
    if scope == "user" {
        if let Some(path) = override_path {
            return path.to_path_buf();
        }
    }
    let directory = if scope == "user" {
        home.join(".config/opencode")
    } else {
        project.to_path_buf()
    };
    let candidates: &[&str] = if scope == "user" {
        &["opencode.json", "opencode.jsonc"]
    } else {
        &[
            "opencode.json",
            "opencode.jsonc",
            ".opencode/opencode.json",
            ".opencode/opencode.jsonc",
        ]
    };
    candidates
        .iter()
        .map(|name| directory.join(name))
        .find(|path| path.exists())
        .unwrap_or_else(|| directory.join("opencode.json"))
}

fn normalize_opencode_server(server: Value, major: u32) -> Result<Value, String> {
    let mut object = server
        .as_object()
        .ok_or("Server configuration must be an object")?
        .clone();
    let local = object.get("command").is_some();
    let allowed: &[&str] = if local {
        &[
            "type",
            "command",
            "args",
            "env",
            "environment",
            "enabled",
            "disabled",
            "cwd",
            "timeout",
            "codemode",
            "protocol",
        ]
    } else {
        &[
            "type", "url", "headers", "enabled", "disabled", "oauth", "timeout", "codemode",
            "protocol",
        ]
    };
    if let Some(key) = object.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(format!("OpenCode configuration cannot preserve '{key}'"));
    }
    let kind = object
        .remove("type")
        .and_then(|value| value.as_str().map(str::to_owned));
    if local {
        if !matches!(kind.as_deref(), None | Some("stdio") | Some("local")) {
            return Err("OpenCode local server type must be local".into());
        }
        let command = object
            .remove("command")
            .ok_or("Local server needs a command")?;
        let mut parts = if let Some(command) = command.as_str() {
            vec![Value::String(command.to_owned())]
        } else {
            command
                .as_array()
                .cloned()
                .ok_or("OpenCode command must be an array or string")?
        };
        if let Some(args) = object.remove("args") {
            parts.extend(
                args.as_array()
                    .ok_or("args must be an array")?
                    .iter()
                    .cloned(),
            );
        }
        if parts.is_empty()
            || parts
                .iter()
                .any(|part| part.as_str().is_none_or(str::is_empty))
        {
            return Err("OpenCode command must contain non-empty strings".into());
        }
        if object.contains_key("env") && object.contains_key("environment") {
            return Err("Use either env or environment".into());
        }
        if let Some(environment) = object
            .remove("env")
            .or_else(|| object.remove("environment"))
        {
            let values = environment
                .as_object()
                .ok_or("environment must be an object")?;
            if values.values().any(|value| !value.is_string()) {
                return Err("environment values must be strings".into());
            }
            object.insert("environment".into(), environment);
        }
        object.insert("command".into(), Value::Array(parts));
        object.insert("type".into(), Value::String("local".into()));
    } else {
        if !matches!(
            kind.as_deref(),
            None | Some("http") | Some("sse") | Some("remote")
        ) {
            return Err("OpenCode remote server type must be remote".into());
        }
        let url = object
            .get("url")
            .and_then(Value::as_str)
            .ok_or("Remote server needs a URL")?;
        let parsed = url::Url::parse(url).map_err(|_| "Invalid server URL")?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err("MCP URL must use HTTP or HTTPS".into());
        }
        object.insert("type".into(), Value::String("remote".into()));
    }
    if major == 1 {
        if let Some(disabled) = object.remove("disabled") {
            object.insert(
                "enabled".into(),
                Value::Bool(!disabled.as_bool().ok_or("disabled must be a boolean")?),
            );
        }
    } else if let Some(enabled) = object.remove("enabled") {
        object.insert(
            "disabled".into(),
            Value::Bool(!enabled.as_bool().ok_or("enabled must be a boolean")?),
        );
    }
    Ok(Value::Object(object))
}

fn is_opencode_timeout_settings(value: &Value) -> bool {
    value.as_object().is_some_and(|timeouts| {
        timeouts.iter().all(|(key, value)| {
            matches!(key.as_str(), "startup" | "catalog" | "execution")
                && value
                    .as_f64()
                    .is_some_and(|milliseconds| milliseconds > 0.0 && milliseconds.fract() == 0.0)
        })
    })
}

fn write_opencode_server(path: &Path, name: &str, server: Value, major: u32) -> Result<(), String> {
    let server = normalize_opencode_server(server, major)?;
    write_json_config(path, |root| {
        let object = root
            .as_object_mut()
            .ok_or("Existing config must be a JSON object")?;
        let mcp = object.entry("mcp").or_insert_with(|| serde_json::json!({}));
        let mcp = mcp
            .as_object_mut()
            .ok_or("Existing mcp must be an object")?;
        let servers = if major == 1 {
            if mcp
                .get("servers")
                .and_then(Value::as_object)
                .is_some_and(|nested| nested.values().all(Value::is_object))
            {
                return Err("Existing OpenCode config uses the 2.x MCP layout".into());
            }
            mcp
        } else {
            if mcp.iter().any(|(key, value)| {
                key != "servers"
                    && value.is_object()
                    && !(key == "timeout" && is_opencode_timeout_settings(value))
            }) {
                return Err("Existing OpenCode config uses the 1.x MCP layout".into());
            }
            mcp.entry("servers")
                .or_insert_with(|| serde_json::json!({}))
                .as_object_mut()
                .ok_or("Existing mcp.servers must be an object")?
        };
        if servers.contains_key(name) {
            return Err(format!("{name} is already configured in this file"));
        }
        servers.insert(name.to_owned(), server);
        Ok(())
    })
}

fn write_json_server(path: &Path, name: &str, server: Value) -> Result<(), String> {
    write_json_config(path, |root| {
        let object = root
            .as_object_mut()
            .ok_or("Existing config must be a JSON object")?;
        let servers = object
            .entry("mcpServers")
            .or_insert_with(|| serde_json::json!({}));
        let servers = servers
            .as_object_mut()
            .ok_or("Existing mcpServers must be an object")?;
        if servers.contains_key(name) {
            return Err(format!("{name} is already configured in this file"));
        }
        servers.insert(name.to_owned(), server);
        Ok(())
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnection {
    provider: String,
    name: String,
    scope: String,
    config_path: String,
    transport: String,
    enabled: bool,
}

/// A configuration file that exists but could not be used. Its servers are missing
/// from the list, which is different from the file configuring none. The message
/// is a parse or I/O reason and never contains file content.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConfigWarning {
    provider: String,
    scope: String,
    config_path: String,
    message: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpDiscovery {
    connections: Vec<McpConnection>,
    warnings: Vec<McpConfigWarning>,
}

impl McpDiscovery {
    fn warn(&mut self, provider: &str, scope: &str, path: &Path, message: String) {
        self.warnings.push(McpConfigWarning {
            provider: provider.into(),
            scope: scope.into(),
            config_path: path.to_string_lossy().into_owned(),
            message,
        });
    }
}

#[tauri::command]
pub async fn mcp_discover(cwd: String, global_only: Option<bool>) -> Result<McpDiscovery, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = dirs_home().ok_or("Home directory not found")?;
        let project = expand_home(&cwd);
        let codex_home = std::env::var_os("CODEX_HOME").map(PathBuf::from);
        let desktop_config = claude_desktop_config(Path::new(&home));
        let opencode_config = std::env::var_os("OPENCODE_CONFIG").map(PathBuf::from);
        discover_with_warnings(
            Path::new(&home),
            (!global_only.unwrap_or(false)).then_some(project.as_path()),
            codex_home.as_deref(),
            &desktop_config,
            opencode_config.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn discover(
    home: &Path,
    project: Option<&Path>,
    codex_home_override: Option<&Path>,
    desktop_config: &Path,
    opencode_config: Option<&Path>,
) -> Result<Vec<McpConnection>, String> {
    discover_with_warnings(
        home,
        project,
        codex_home_override,
        desktop_config,
        opencode_config,
    )
    .map(|found| found.connections)
}

fn discover_with_warnings(
    home: &Path,
    project: Option<&Path>,
    codex_home_override: Option<&Path>,
    desktop_config: &Path,
    opencode_config: Option<&Path>,
) -> Result<McpDiscovery, String> {
    let mut found = McpDiscovery::default();
    let claude = home.join(".claude.json");
    let claude_config = match config_read::read_json(&claude, Some(config_read::claude_view)) {
        Ok(config) => config,
        Err(message) => {
            found.warn("claude", "user", &claude, message);
            None
        }
    };
    // An unreadable file leaves Claude's project opt-outs unknown; servers keep their configured state.
    let claude_project = match (&claude_config, project) {
        (Some(config), Some(project)) => Some(enablement::claude_project_key(
            config,
            &project.to_string_lossy(),
        )?),
        _ => None,
    };
    if let Some(config) = &claude_config {
        add_json_servers(
            &mut found.connections,
            "claude",
            "user",
            &claude,
            config.get("mcpServers"),
        );
        if let Some(claude_project) = &claude_project {
            add_json_servers(
                &mut found.connections,
                "claude",
                "local",
                &claude,
                config
                    .get("projects")
                    .and_then(|projects| projects.get(claude_project))
                    .and_then(|entry| entry.get("mcpServers")),
            );
        }
    }
    let cursor = home.join(".cursor/mcp.json");
    add_json_file(&mut found, "cursor", "user", &cursor, "mcpServers");
    add_json_file(
        &mut found,
        "claude_desktop",
        "user",
        desktop_config,
        "mcpServers",
    );

    let codex_home = codex_home_override
        .map(Path::to_path_buf)
        .unwrap_or_else(|| home.join(".codex"));
    add_toml_servers(&mut found, "codex", "user", &codex_home.join("config.toml"));

    for file in ["opencode.json", "opencode.jsonc"] {
        add_json_file(
            &mut found,
            "opencode",
            "user",
            &home.join(".config/opencode").join(file),
            "mcp",
        );
    }
    if let Some(custom) = opencode_config {
        add_json_file(&mut found, "opencode", "user", custom, "mcp");
    }

    // Project configuration is inherited from parent directories. Stop at the
    // repository boundary so an unrelated parent project is not shown.
    for directory in project.into_iter().flat_map(Path::ancestors) {
        if directory == home {
            break;
        }
        add_json_file(
            &mut found,
            "claude",
            "project",
            &directory.join(".mcp.json"),
            "mcpServers",
        );
        add_json_file(
            &mut found,
            "cursor",
            "project",
            &directory.join(".cursor/mcp.json"),
            "mcpServers",
        );
        add_toml_servers(
            &mut found,
            "codex",
            "project",
            &directory.join(".codex/config.toml"),
        );
        for file in [
            "opencode.json",
            "opencode.jsonc",
            ".opencode/opencode.json",
            ".opencode/opencode.jsonc",
        ] {
            add_json_file(
                &mut found,
                "opencode",
                "project",
                &directory.join(file),
                "mcp",
            );
        }
        if directory.join(".git").exists() {
            break;
        }
    }
    // Claude opt-outs belong to the current project and apply to every scope.
    if let (Some(claude_config), Some(claude_project)) = (&claude_config, &claude_project) {
        for connection in &mut found.connections {
            if connection.provider == "claude" {
                connection.enabled =
                    !enablement::claude_disabled(claude_config, claude_project, &connection.name);
            }
        }
    }
    found.connections.sort_by(|a, b| {
        (&a.provider, &a.name, &a.scope, &a.config_path).cmp(&(
            &b.provider,
            &b.name,
            &b.scope,
            &b.config_path,
        ))
    });
    found
        .warnings
        .sort_by(|a, b| (&a.provider, &a.config_path).cmp(&(&b.provider, &b.config_path)));
    Ok(found)
}

fn add_json_file(found: &mut McpDiscovery, provider: &str, scope: &str, path: &Path, key: &str) {
    match config_read::read_json(path, None) {
        Ok(Some(config)) => add_json_servers(
            &mut found.connections,
            provider,
            scope,
            path,
            config.get(key),
        ),
        Ok(None) => {}
        Err(message) => found.warn(provider, scope, path, message),
    }
}

fn add_json_servers(
    connections: &mut Vec<McpConnection>,
    provider: &str,
    scope: &str,
    path: &Path,
    servers: Option<&Value>,
) {
    // OpenCode 2.x nests the map under mcp.servers; older versions use mcp.
    // A server can itself be named "servers", so inspect the nested shape.
    let servers = servers.map(|value| {
        if provider == "opencode" {
            if let Some(nested) = value.get("servers").and_then(Value::as_object) {
                if nested.values().all(Value::is_object) {
                    return &value["servers"];
                }
            }
        }
        value
    });
    let Some(servers) = servers.and_then(Value::as_object) else {
        return;
    };
    for (name, config) in servers {
        if !config.is_object() {
            continue;
        }
        if provider == "opencode" && name == "timeout" && is_opencode_timeout_settings(config) {
            continue;
        }
        connections.push(McpConnection {
            provider: provider.into(),
            name: name.clone(),
            scope: scope.into(),
            config_path: path.to_string_lossy().into_owned(),
            transport: transport(config).into(),
            enabled: config.get("enabled").and_then(Value::as_bool) != Some(false)
                && config.get("disabled").and_then(Value::as_bool) != Some(true),
        });
    }
}

fn add_toml_servers(found: &mut McpDiscovery, provider: &str, scope: &str, path: &Path) {
    if let Err(message) = add_toml_file(&mut found.connections, provider, scope, path) {
        found.warn(provider, scope, path, message);
    }
}

/// A missing file configures nothing; an unreadable or malformed one is an error.
fn add_toml_file(
    connections: &mut Vec<McpConnection>,
    provider: &str,
    scope: &str,
    path: &Path,
) -> Result<(), String> {
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    // toml's Display quotes the offending line, which may hold a credential: report position only.
    let config = toml::from_str::<toml::Value>(&raw).map_err(|error| {
        let line = error.span().map_or(0, |span| {
            raw.as_bytes()[..span.start.min(raw.len())]
                .iter()
                .filter(|byte| **byte == b'\n')
                .count()
                + 1
        });
        format!("Invalid TOML ({} at line {line})", error.message())
    })?;
    let Some(servers) = config.get("mcp_servers").and_then(toml::Value::as_table) else {
        return Ok(());
    };
    for (name, entry) in servers {
        connections.push(McpConnection {
            provider: provider.into(),
            name: name.clone(),
            scope: scope.into(),
            config_path: path.to_string_lossy().into_owned(),
            transport: if entry.get("url").is_some() {
                "http"
            } else {
                "stdio"
            }
            .into(),
            enabled: entry.get("enabled").and_then(toml::Value::as_bool) != Some(false),
        });
    }
    Ok(())
}

fn transport(config: &Value) -> &str {
    config
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_else(|| {
            if config.get("url").is_some() {
                "http"
            } else {
                "stdio"
            }
        })
}

/// Remove JSONC comments and trailing commas without touching quoted text.
fn strip_jsonc(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut clean = Vec::with_capacity(bytes.len());
    let mut index = 0;
    let mut quoted = false;
    while index < bytes.len() {
        let byte = bytes[index];
        if quoted {
            clean.push(byte);
            if byte == b'\\' && index + 1 < bytes.len() {
                index += 1;
                clean.push(bytes[index]);
            } else if byte == b'"' {
                quoted = false;
            }
        } else if byte == b'"' {
            quoted = true;
            clean.push(byte);
        } else if byte == b'/' && bytes.get(index + 1) == Some(&b'/') {
            index += 2;
            while index < bytes.len() && bytes[index] != b'\n' {
                index += 1;
            }
            clean.push(b'\n');
        } else if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
            index += 2;
            while index + 1 < bytes.len() && !(bytes[index] == b'*' && bytes[index + 1] == b'/') {
                index += 1;
            }
            index = (index + 1).min(bytes.len() - 1);
        } else {
            clean.push(byte);
        }
        index += 1;
    }
    let mut result = Vec::with_capacity(clean.len());
    quoted = false;
    let mut escaped = false;
    for (index, byte) in clean.iter().enumerate() {
        if quoted {
            if escaped {
                escaped = false;
            } else if *byte == b'\\' {
                escaped = true;
            } else if *byte == b'"' {
                quoted = false;
            }
        } else if *byte == b'"' {
            quoted = true;
        }
        if !quoted
            && *byte == b','
            && clean[index + 1..]
                .iter()
                .find(|b| !b.is_ascii_whitespace())
                .is_some_and(|b| *b == b'}' || *b == b']')
        {
            continue;
        }
        result.push(*byte);
    }
    String::from_utf8(result).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byshoot_cli_candidates_cover_lowercase_and_legacy_install_paths_without_mixed_separators() {
        let local_app_data = PathBuf::from(r"C:\Users\dev\AppData\Local");
        let program_files = PathBuf::from(r"C:\Program Files");
        let windows = windows_byshoot_cli_candidates(
            Some(local_app_data.clone()),
            Some(program_files.clone()),
        );
        assert_eq!(
            windows,
            vec![
                local_app_data.join("byshoot").join("byshoot-cli.exe"),
                local_app_data.join("ByShoot").join("byshoot-cli.exe"),
                program_files.join("byshoot").join("byshoot-cli.exe"),
                program_files.join("ByShoot").join("byshoot-cli.exe"),
            ]
        );
        #[cfg(windows)]
        for path in &windows {
            assert!(
                !path.to_string_lossy().contains('/'),
                "Windows candidate must not contain mixed separators: {}",
                path.display()
            );
        }

        let mac_home = PathBuf::from("/Users/dev");
        let macos = macos_byshoot_cli_candidates(Some(mac_home.clone()));
        let system_apps = PathBuf::from("/Applications");
        let user_apps = mac_home.join("Applications");
        assert_eq!(
            macos,
            vec![
                system_apps
                    .join("byshoot.app")
                    .join("Contents")
                    .join("MacOS")
                    .join("byshoot-cli"),
                system_apps
                    .join("ByShoot.app")
                    .join("Contents")
                    .join("MacOS")
                    .join("byshoot-cli"),
                user_apps
                    .join("byshoot.app")
                    .join("Contents")
                    .join("MacOS")
                    .join("byshoot-cli"),
                user_apps
                    .join("ByShoot.app")
                    .join("Contents")
                    .join("MacOS")
                    .join("byshoot-cli"),
            ]
        );

        let unix_home = PathBuf::from("/home/dev");
        let unix = unix_byshoot_cli_candidates(Some(unix_home.clone()));
        assert_eq!(
            unix,
            vec![
                PathBuf::from("/usr/bin/byshoot-cli"),
                PathBuf::from("/usr/local/bin/byshoot-cli"),
                unix_home.join(".local").join("bin").join("byshoot-cli"),
            ]
        );
    }

    #[test]
    fn find_byshoot_cli_requires_an_existing_absolute_file() {
        let root = std::env::temp_dir().join(format!("bycoda-byshoot-{}", uuid::Uuid::new_v4()));
        let dir_candidate = root.join("as-dir");
        let file_candidate = root.join("byshoot").join("byshoot-cli.exe");
        std::fs::create_dir_all(&dir_candidate).unwrap();
        std::fs::create_dir_all(file_candidate.parent().unwrap()).unwrap();
        std::fs::write(&file_candidate, b"stub").unwrap();

        let resolved = find_byshoot_cli([
            PathBuf::from("relative/byshoot-cli.exe"),
            dir_candidate,
            root.join("missing.exe"),
            file_candidate.clone(),
        ]);
        assert_eq!(resolved, Some(file_candidate));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn parses_single_server_from_standard_json() {
        let (name, server) = server_from_json(
            "claude",
            "",
            r#"{"mcpServers":{"docs":{"command":"npx","args":["server"]}}}"#,
        )
        .unwrap();
        assert_eq!(name, "docs");
        assert_eq!(server["command"], "npx");
        assert!(server_from_json(
            "claude",
            "",
            r#"{"mcpServers":{"one":{"command":"npx"},"two":{"command":"node"}}}"#
        )
        .is_err());
        assert!(server_from_json(
            "claude",
            "different",
            r#"{"mcpServers":{"docs":{"command":"npx"}}}"#
        )
        .is_err());
    }

    #[test]
    fn accepts_opencode_names_and_command_arrays() {
        let (name, server) = server_from_json(
            "opencode",
            "docs server",
            r#"{"type":"local","command":["npx","-y","server"]}"#,
        )
        .unwrap();
        assert_eq!(name, "docs server");
        assert_eq!(server["command"], "npx");
        assert_eq!(server["args"], serde_json::json!(["-y", "server"]));
        assert!(server_from_json("claude", "docs server", r#"{"command":"npx"}"#).is_err());
        assert!(server_from_json("opencode", "docs", r#"{"command":[]}"#).is_err());
    }

    #[test]
    fn writes_opencode_one_config_with_environment() {
        let root =
            std::env::temp_dir().join(format!("bycoda-opencode-one-{}", uuid::Uuid::new_v4()));
        let path = root.join("opencode.jsonc");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(&path, "{\n // keep this setting\n \"theme\": \"dark\", \"mcp\": {\"existing\": {\"type\": \"remote\", \"url\": \"https://example.com\"},},\n}").unwrap();
        let (_, server) = server_from_json(
            "opencode",
            "docs",
            r#"{"type":"local","command":["npx","-y","docs"],"environment":{"TOKEN":"{env:DOCS_TOKEN}"},"enabled":true}"#,
        ).unwrap();
        write_opencode_server(&path, "docs", server, 1).unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(raw.contains("// keep this setting"));
        let config: Value = serde_json::from_str(&strip_jsonc(&raw)).unwrap();
        assert_eq!(config["theme"], "dark");
        assert_eq!(config["mcp"]["existing"]["url"], "https://example.com");
        assert_eq!(
            config["mcp"]["docs"]["command"],
            serde_json::json!(["npx", "-y", "docs"])
        );
        assert_eq!(
            config["mcp"]["docs"]["environment"]["TOKEN"],
            "{env:DOCS_TOKEN}"
        );
        assert_eq!(config["mcp"]["docs"]["enabled"], true);
        assert!(
            write_opencode_server(&path, "docs", serde_json::json!({"command":"npx"}), 1).is_err()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn writes_opencode_two_config_and_normalizes_standard_env() {
        let root =
            std::env::temp_dir().join(format!("bycoda-opencode-two-{}", uuid::Uuid::new_v4()));
        let path = root.join("opencode.json");
        let (_, server) = server_from_json(
            "opencode",
            "docs",
            r#"{"mcpServers":{"docs":{"command":"npx","args":["docs"],"env":{"TOKEN":"{env:DOCS_TOKEN}"},"enabled":false}}}"#,
        ).unwrap();
        write_opencode_server(&path, "docs", server, 2).unwrap();
        let config: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            config["mcp"]["servers"]["docs"]["command"],
            serde_json::json!(["npx", "docs"])
        );
        assert_eq!(
            config["mcp"]["servers"]["docs"]["environment"]["TOKEN"],
            "{env:DOCS_TOKEN}"
        );
        assert_eq!(config["mcp"]["servers"]["docs"]["disabled"], true);
        assert!(config["mcp"]["docs"].is_null());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn adds_opencode_two_server_without_changing_existing_timeouts_or_servers() {
        let root =
            std::env::temp_dir().join(format!("bycoda-opencode-timeout-{}", uuid::Uuid::new_v4()));
        let path = root.join("opencode.json");
        std::fs::create_dir_all(&root).unwrap();
        let original = serde_json::json!({
            "mcp": {
                "timeout": {"startup": 45000, "catalog": 30000, "execution": 600000},
                "servers": {
                    "existing": {"type": "local", "command": ["node", "server.js"]}
                }
            }
        });
        std::fs::write(&path, serde_json::to_vec(&original).unwrap()).unwrap();

        let result = write_opencode_server(
            &path,
            "docs",
            serde_json::json!({"url": "https://example.com/mcp"}),
            2,
        );
        let config: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        std::fs::remove_dir_all(root).unwrap();

        result.unwrap();
        assert_eq!(config["mcp"]["timeout"], original["mcp"]["timeout"]);
        assert_eq!(
            config["mcp"]["servers"]["existing"],
            original["mcp"]["servers"]["existing"]
        );
        assert_eq!(
            config["mcp"]["servers"]["docs"],
            serde_json::json!({"type": "remote", "url": "https://example.com/mcp"})
        );
    }

    #[test]
    fn rejects_legacy_server_named_timeout_without_changing_config() {
        for server in [
            serde_json::json!({"type": "remote", "url": "https://old.example/mcp"}),
            serde_json::json!({"type": "local", "command": ["node", "server.js"]}),
        ] {
            let root = std::env::temp_dir().join(format!(
                "bycoda-opencode-legacy-timeout-{}",
                uuid::Uuid::new_v4()
            ));
            let path = root.join("opencode.json");
            std::fs::create_dir_all(&root).unwrap();
            let original = serde_json::to_vec(&serde_json::json!({
                "mcp": {"timeout": server}
            }))
            .unwrap();
            std::fs::write(&path, &original).unwrap();

            let result = write_opencode_server(
                &path,
                "timeout",
                serde_json::json!({"url": "https://new.example/mcp"}),
                2,
            );
            let contents = std::fs::read(&path).unwrap();
            std::fs::remove_dir_all(root).unwrap();

            assert_eq!(
                result,
                Err("Existing OpenCode config uses the 1.x MCP layout".into())
            );
            assert_eq!(contents, original);
        }
    }

    #[test]
    fn adds_opencode_two_server_with_timeouts_and_no_existing_servers_map() {
        for timeout in [
            serde_json::json!({"startup": 45000, "catalog": 30000, "execution": 600000}),
            serde_json::json!({"catalog": 30000.0}),
            serde_json::json!({}),
        ] {
            let root = std::env::temp_dir().join(format!(
                "bycoda-opencode-timeout-only-{}",
                uuid::Uuid::new_v4()
            ));
            let path = root.join("opencode.json");
            std::fs::create_dir_all(&root).unwrap();
            std::fs::write(
                &path,
                serde_json::to_vec(&serde_json::json!({"mcp": {"timeout": timeout}})).unwrap(),
            )
            .unwrap();

            let result = write_opencode_server(
                &path,
                "docs",
                serde_json::json!({"url": "https://example.com/mcp"}),
                2,
            );
            let config: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            std::fs::remove_dir_all(root).unwrap();

            result.unwrap();
            assert_eq!(config["mcp"]["timeout"], timeout);
            assert_eq!(
                config["mcp"]["servers"]["docs"],
                serde_json::json!({"type": "remote", "url": "https://example.com/mcp"})
            );
        }
    }

    #[test]
    fn chooses_existing_opencode_jsonc_and_custom_user_config() {
        let root =
            std::env::temp_dir().join(format!("bycoda-opencode-path-{}", uuid::Uuid::new_v4()));
        let home = root.join("home");
        let project = root.join("project");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("opencode.jsonc"), "{}").unwrap();
        assert_eq!(
            opencode_config_path(&home, &project, "project", None),
            project.join("opencode.jsonc")
        );
        std::fs::remove_file(project.join("opencode.jsonc")).unwrap();
        std::fs::create_dir_all(project.join(".opencode")).unwrap();
        std::fs::write(project.join(".opencode/opencode.jsonc"), "{}").unwrap();
        assert_eq!(
            opencode_config_path(&home, &project, "project", None),
            project.join(".opencode/opencode.jsonc")
        );
        let custom = root.join("custom.jsonc");
        assert_eq!(
            opencode_config_path(&home, &project, "user", Some(&custom)),
            custom
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_additions_keep_every_server() {
        let root = std::env::temp_dir().join(format!("bycoda-mcp-lock-{}", uuid::Uuid::new_v4()));
        let path = root.join(".cursor/mcp.json");
        std::thread::scope(|scope| {
            for index in 0..8 {
                let path = path.clone();
                scope.spawn(move || {
                    write_json_server(
                        &path,
                        &format!("server-{index}"),
                        serde_json::json!({"command":"npx"}),
                    )
                    .unwrap();
                });
            }
        });
        let value: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(value["mcpServers"].as_object().unwrap().len(), 8);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn replacing_config_preserves_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let root = std::env::temp_dir().join(format!("bycoda-mcp-mode-{}", uuid::Uuid::new_v4()));
        let path = root.join("mcp.json");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(&path, r#"{"mcpServers":{}}"#).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_json_server(&path, "new", serde_json::json!({"command":"npx"})).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o644
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn writes_server_without_discarding_other_configuration() {
        let root = std::env::temp_dir().join(format!("bycoda-mcp-write-{}", uuid::Uuid::new_v4()));
        let path = root.join(".cursor/mcp.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            r#"{"otherSetting":true,"mcpServers":{"existing":{"command":"node"}}}"#,
        )
        .unwrap();
        write_json_server(&path, "new", serde_json::json!({"command":"npx"})).unwrap();
        let value: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(value["otherSetting"], true);
        assert_eq!(value["mcpServers"]["existing"]["command"], "node");
        assert_eq!(value["mcpServers"]["new"]["command"], "npx");
        assert!(write_json_server(&path, "new", serde_json::json!({"command":"npx"})).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn adds_to_existing_cursor_jsonc() {
        let root = std::env::temp_dir().join(format!("bycoda-mcp-jsonc-{}", uuid::Uuid::new_v4()));
        let path = root.join(".cursor/mcp.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            "{\n // existing server\n \"mcpServers\": {\"old\": {\"command\": \"node\",},},\n}",
        )
        .unwrap();
        write_json_server(&path, "new", serde_json::json!({"command":"npx"})).unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(raw.contains("// existing server"));
        let value: Value = serde_json::from_str(&strip_jsonc(&raw)).unwrap();
        assert_eq!(value["mcpServers"]["old"]["command"], "node");
        assert_eq!(value["mcpServers"]["new"]["command"], "npx");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn jsonc_preserves_comments_order_crlf_and_string_markers() {
        let root = std::env::temp_dir().join(format!("bycoda-mcp-cst-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("mcp.json");
        let original = "{\r\n  // leave this comment\r\n  \"url\": \"https://example.test/a//b\",\r\n  \"mcpServers\": {\r\n    \"old\": { \"command\": \"node\" }, // old server\r\n  },\r\n  \"after\": true\r\n}\r\n";
        std::fs::write(&path, original).unwrap();
        write_json_server(&path, "new", serde_json::json!({"command":"npx"})).unwrap();
        let output = std::fs::read_to_string(&path).unwrap();
        assert!(output.contains("// leave this comment\r\n"));
        assert!(output.contains("https://example.test/a//b"));
        assert!(output.contains("// old server\r\n"));
        assert!(output.find("\"url\"").unwrap() < output.find("\"mcpServers\"").unwrap());
        assert!(output.find("\"mcpServers\"").unwrap() < output.find("\"after\"").unwrap());
        assert!(!output.replace("\r\n", "").contains('\n'));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn duplicate_or_invalid_jsonc_is_not_rewritten() {
        let root =
            std::env::temp_dir().join(format!("bycoda-mcp-invalid-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("mcp.json");
        for raw in [
            r#"{"mcpServers":{},"mcpServers":{}}"#,
            r#"{"other":{"same":1,"same":2}}"#,
            r#"{"mcpServers": {"#,
        ] {
            std::fs::write(&path, raw).unwrap();
            assert!(write_json_server(&path, "new", serde_json::json!({"command":"npx"})).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), raw);
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn external_change_before_publication_is_not_overwritten() {
        let root = std::env::temp_dir().join(format!("bycoda-mcp-race-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("mcp.json");
        std::fs::write(&path, r#"{"mcpServers":{}}"#).unwrap();
        let result = write_json_config_inner(
            &path,
            |root| {
                root["mcpServers"]["new"] = serde_json::json!({"command":"npx"});
                Ok(())
            },
            || {
                std::fs::write(&path, r#"{"external":true}"#).unwrap();
            },
            publish_config,
        );
        assert!(result.is_err());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            r#"{"external":true}"#
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn publication_failure_does_not_report_success() {
        let root =
            std::env::temp_dir().join(format!("bycoda-mcp-publish-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("mcp.json");
        let original = r#"{"mcpServers":{}}"#;
        std::fs::write(&path, original).unwrap();
        let error = write_json_config_inner(
            &path,
            |value| {
                value["mcpServers"]["new"] = serde_json::json!({"command":"npx"});
                Ok(())
            },
            || {},
            |_, _, _| Err(std::io::Error::other("injected replacement failure")),
        )
        .unwrap_err();
        assert!(error.contains("injected replacement failure"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        #[cfg(windows)]
        assert!(std::fs::read_dir(&root).unwrap().any(|entry| entry
            .unwrap()
            .path()
            .extension()
            .is_some_and(|ext| ext == "tmp")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn successful_new_publication_survives_temporary_cleanup_failure() {
        let root =
            std::env::temp_dir().join(format!("bycoda-mcp-cleanup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let temporary = root.join("config.tmp");
        let target = root.join("config.json");
        std::fs::write(&temporary, b"saved").unwrap();
        publish_new_config(&temporary, &target, |_| {
            Err(std::io::Error::other("injected cleanup failure"))
        })
        .unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"saved");
        assert_eq!(std::fs::read(&temporary).unwrap(), b"saved");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn replacement_preserves_existing_windows_alternate_stream() {
        let root = std::env::temp_dir().join(format!("bycoda-mcp-stream-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("mcp.json");
        let stream = format!("{}:bycoda-mcp-test", path.display());
        std::fs::write(&path, r#"{"mcpServers":{}}"#).unwrap();
        std::fs::write(&stream, b"keep-stream").unwrap();
        write_json_server(&path, "new", serde_json::json!({"command":"npx"})).unwrap();
        assert_eq!(std::fs::read(&stream).unwrap(), b"keep-stream");
        assert!(!std::fs::read_dir(&root).unwrap().any(|entry| entry
            .unwrap()
            .path()
            .extension()
            .is_some_and(|ext| ext == "backup")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn uncertain_replacement_keeps_original_backup_and_new_temporary_file() {
        let root =
            std::env::temp_dir().join(format!("bycoda-mcp-recovery-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("mcp.json");
        let backup = root.join("simulated-replacement.backup");
        let original = r#"{"mcpServers":{}}"#;
        std::fs::write(&path, original).unwrap();
        let error = write_json_config_inner(
            &path,
            |value| {
                value["mcpServers"]["new"] = serde_json::json!({"command":"npx"});
                Ok(())
            },
            || {},
            |_, target, _| {
                // ast-grep-ignore: rust-rename-without-fsync -- fault injection simulates a partial replacement
                std::fs::rename(target, &backup)?;
                Err(std::io::Error::other("injected partial replacement"))
            },
        )
        .unwrap_err();
        assert!(error.contains("replacement recovery file"));
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), original);
        let temp = std::fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| path.extension().is_some_and(|ext| ext == "tmp"))
            .unwrap();
        assert!(std::fs::read_to_string(temp).unwrap().contains("\"new\""));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn follows_existing_symlink_and_refuses_dangling_link() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(format!("bycoda-mcp-link-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let target = root.join("target.json");
        let link = root.join("mcp.json");
        std::fs::write(&target, "{\"mcpServers\":{}} ").unwrap();
        symlink(&target, &link).unwrap();
        write_json_server(&link, "new", serde_json::json!({"command":"npx"})).unwrap();
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(std::fs::read_to_string(&target)
            .unwrap()
            .contains("\"new\""));
        std::fs::remove_file(&target).unwrap();
        assert!(write_json_server(&link, "other", serde_json::json!({"command":"npx"})).is_err());
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_swap_before_publication() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(format!("bycoda-mcp-swap-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let first = root.join("first.json");
        let second = root.join("second.json");
        let link = root.join("mcp.json");
        std::fs::write(&first, r#"{"mcpServers":{}}"#).unwrap();
        std::fs::write(&second, r#"{"other":true}"#).unwrap();
        symlink(&first, &link).unwrap();
        let result = write_json_config_inner(
            &link,
            |value| {
                value["mcpServers"]["new"] = serde_json::json!({"command":"npx"});
                Ok(())
            },
            || {
                std::fs::remove_file(&link).unwrap();
                symlink(&second, &link).unwrap();
            },
            publish_config,
        );
        assert!(result.is_err());
        assert_eq!(
            std::fs::read_to_string(&first).unwrap(),
            r#"{"mcpServers":{}}"#
        );
        assert_eq!(
            std::fs::read_to_string(&second).unwrap(),
            r#"{"other":true}"#
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn jsonc_preserves_urls_and_removes_comments_and_trailing_commas() {
        let input = r#"{"mcp":{"servers":{"docs":{"url":"https://example.com/mcp",},},}, // comment
        }"#;
        let value: Value = serde_json::from_str(&strip_jsonc(input)).unwrap();
        assert_eq!(
            value["mcp"]["servers"]["docs"]["url"],
            "https://example.com/mcp"
        );
    }

    #[test]
    fn discovers_provider_configs_without_exposing_credentials() {
        let root = std::env::temp_dir().join(format!("bycoda-mcp-{}", uuid::Uuid::new_v4()));
        let home = root.join("home");
        let project = root.join("project");
        std::fs::create_dir_all(home.join(".cursor")).unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::create_dir_all(home.join(".config/opencode")).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        // Bound discovery to the fixture repository rather than inheriting
        // configuration from the machine's temp-directory ancestors.
        std::fs::create_dir_all(project.join(".git")).unwrap();
        std::fs::write(
            root.join(".mcp.json"),
            r#"{"mcpServers":{"outside-repository":{"command":"npx"}}}"#,
        )
        .unwrap();
        std::fs::write(home.join(".claude.json"), r#"{"mcpServers":{"one":{"type":"http","url":"https://example.com","headers":{"Authorization":"secret"}}}}"#).unwrap();
        std::fs::write(
            home.join(".cursor/mcp.json"),
            r#"{"mcpServers":{"two":{"command":"npx"}}}"#,
        )
        .unwrap();
        let desktop = root.join("claude_desktop_config.json");
        std::fs::create_dir_all(desktop.parent().unwrap()).unwrap();
        std::fs::write(&desktop, r#"{"mcpServers":{"desktop":{"command":"npx"}}}"#).unwrap();
        std::fs::write(
            home.join(".codex/config.toml"),
            "[mcp_servers.three]\nurl = 'https://example.com'\n",
        )
        .unwrap();
        let codex_raw = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
        let codex_config: toml::Value = toml::from_str(&codex_raw).unwrap();
        assert!(codex_config.get("mcp_servers").is_some());
        std::fs::write(home.join(".config/opencode/opencode.jsonc"), "{\"mcp\": {\"servers\": {\"four\": {\"type\": \"remote\", \"url\": \"https://example.com\",},},}}").unwrap();
        let found = discover(&home, Some(&project), None, &desktop, None).unwrap();
        let names: Vec<_> = found
            .iter()
            .map(|entry| (entry.provider.as_str(), entry.name.as_str()))
            .collect();
        assert_eq!(
            names,
            [
                ("claude", "one"),
                ("claude_desktop", "desktop"),
                ("codex", "three"),
                ("cursor", "two"),
                ("opencode", "four")
            ]
        );
        assert!(!serde_json::to_string(&found).unwrap().contains("secret"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn discovery_preserves_disabled_servers_across_opencode_versions() {
        for servers in [
            serde_json::json!({
                "off": {"type":"local", "command":["node"], "enabled":false},
                "on": {"type":"local", "command":["node"]}
            }),
            serde_json::json!({"servers": {
                "off": {"type":"local", "command":["node"], "disabled":true},
                "on": {"type":"local", "command":["node"], "disabled":false}
            }}),
        ] {
            let mut found = Vec::new();
            add_json_servers(
                &mut found,
                "opencode",
                "project",
                Path::new("opencode.json"),
                Some(&servers),
            );
            assert_eq!(found.len(), 2);
            assert!(
                !found
                    .iter()
                    .find(|server| server.name == "off")
                    .unwrap()
                    .enabled
            );
            assert!(
                found
                    .iter()
                    .find(|server| server.name == "on")
                    .unwrap()
                    .enabled
            );
        }
    }

    #[test]
    fn discovery_does_not_treat_opencode_timeouts_as_servers() {
        for timeouts in [
            serde_json::json!({}),
            serde_json::json!({"startup":45000}),
            serde_json::json!({"startup":45000,"catalog":60000,"execution":60000}),
        ] {
            let mut found = Vec::new();
            add_json_servers(
                &mut found,
                "opencode",
                "project",
                Path::new("opencode.json"),
                Some(&serde_json::json!({"timeout":timeouts})),
            );
            assert!(found.is_empty());
        }
        let mut found = Vec::new();
        add_json_servers(
            &mut found,
            "opencode",
            "project",
            Path::new("opencode.json"),
            Some(&serde_json::json!({"timeout":{"type":"local","command":["node"]}})),
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "timeout");
    }

    #[test]
    fn discovery_preserves_codex_enablement() {
        let root =
            std::env::temp_dir().join(format!("bycoda-mcp-enabled-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("config.toml");
        std::fs::write(
            &path,
            "[mcp_servers.off]\ncommand = 'node'\nenabled = false\n[mcp_servers.on]\ncommand = 'node'\n",
        ).unwrap();
        let mut found = Vec::new();
        add_toml_file(&mut found, "codex", "user", &path).unwrap();
        assert_eq!(found.len(), 2);
        assert!(
            !found
                .iter()
                .find(|server| server.name == "off")
                .unwrap()
                .enabled
        );
        assert!(
            found
                .iter()
                .find(|server| server.name == "on")
                .unwrap()
                .enabled
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn does_not_duplicate_home_configs_or_hide_a_server_named_servers() {
        let root = std::env::temp_dir().join(format!("bycoda-mcp-{}", uuid::Uuid::new_v4()));
        let project = root.join("work/notes");
        std::fs::create_dir_all(root.join(".cursor")).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(
            root.join(".cursor/mcp.json"),
            r#"{"mcpServers":{"servers":{"command":"npx"},"docs":{"command":"node"}}}"#,
        )
        .unwrap();
        let found = discover(
            &root,
            Some(&project),
            None,
            &root.join("desktop.json"),
            None,
        )
        .unwrap();
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|server| server.scope == "user"));
        assert!(found.iter().any(|server| server.name == "servers"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
