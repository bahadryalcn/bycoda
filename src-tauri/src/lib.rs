use tauri::{Emitter, Manager};

mod account;
mod account_identity;
mod app_update;
#[path = "assistant/assistant_presence.rs"]
mod assistant_presence;
#[path = "assistant/standing_consent.rs"]
mod assistant_standing_consent;
mod attachment_export;
mod azure_devops;
pub mod build_info;
mod bundled_host;
mod chat_background;
mod chat_background_library;
mod claude_commands;
mod control;
pub mod control_cli;
mod conversation_tools_bridge;
mod cursor_store;
mod debug_profile;
#[cfg(debug_assertions)]
mod demo;
mod desktop_control_page;
mod desktop_control_window;
mod desktop_inbox_review;
mod desktop_shortcut;
mod desktop_talk_shortcut;
mod diagnostics;
#[path = "voice/dictation_island.rs"]
mod dictation_island;
mod external_editor;
mod file_access;
mod fs;
mod git_conflicts;
mod git_submodules;
mod git_watch;
mod github_cli;
mod github_mentions;
mod github_review;
mod gitlab;
mod handoff_history;
mod harness;
mod host_lifecycle;
#[cfg(target_os = "macos")]
pub use host_lifecycle::service_launcher::maybe_run as host_service_launcher;
mod host_ws;
mod html_preview;
mod inbox_cache;
mod inbox_media;
mod inline_visual;
mod integrations;
mod jira;
mod json_store;
mod keep_awake;
mod linear;
mod link_preview;
mod local_host;
#[path = "remote/discovery/mod.rs"]
mod machine_discovery;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
mod macos_background;
mod mcp;
pub use mcp::remote_config::maybe_run as maybe_run_mcp_config_helper;
mod embedded_browser;
mod menu;
mod messaging;
mod mobile_pty;
mod native_language;
mod native_window_lifecycle;
mod notifications;
mod oauth_loopback;
mod oauth_loopback_page;
#[cfg(windows)]
mod owned_process_job;
mod package_smoke;
mod pasteboard;
mod pi_usage;
mod presence;
mod privacy_projection;
mod privacy_settings;
mod project_logo;
mod provider_terminal_profiles;
mod provider_usage;
mod pty;
mod pty_runtime_logs;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod quick_composer;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod quick_native;
mod rate_limits;
mod remote;
mod remote_files;
mod remote_routes;
mod remote_ssh;
#[path = "assistant/room/room_browser_panel.rs"]
mod room_browser_panel;
#[path = "assistant/room/room_organization_owner.rs"]
mod room_organization_owner;
mod runtime_logs_bridge;
mod search;
mod server_inventory;
mod session_folder;
mod session_import;
mod session_links;
mod session_tools_bridge;
mod session_transfer;
mod session_window_ownership;
mod skills;
mod social_bridge;
mod ssh_agent_forwarding;
pub mod ssh_askpass;
mod ssh_certificate;
mod ssh_configuration;
mod ssh_environment;
mod ssh_execution;
mod ssh_forward;
mod ssh_group_defaults;
pub mod ssh_http_proxy;
mod ssh_http_proxy_credentials;
mod ssh_jump_config;
mod ssh_keys;
mod ssh_remote_shell;
mod ssh_runbooks;
mod ssh_security;
mod ssh_sftp;
mod ssh_shell_integration;
mod ssh_terminal;
mod ssh_window_lifecycle;
mod system_fonts;
mod system_permissions;
mod terminal_completion;
mod terminal_profiles;
mod termius_command;
mod termius_import;
mod termius_keys;
mod termius_reader;
mod termius_transfer;
mod trackpad_zoom;
mod tray;
mod turn_probe;
mod turn_steps;
mod voice_overlay;
#[path = "voice/screen_marker.rs"]
mod voice_screen;
mod webview_args;
mod webview_recovery;
mod window;
mod window_fullscreen;
mod window_glass_state;
mod window_transfer;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
mod windows_instance;
mod workspace_snapshot;
mod worktree_lifecycle;
mod worktrees;

// Phase 1 seam: spawn / kill harness children per bycoda thread.
// Adapters own the protocol; this host only supervises processes.

/// Project directory for new sessions — prefer cwd, else home.
#[tauri::command]
fn default_cwd() -> String {
    if let Ok(cwd) = std::env::current_dir() {
        return fs::path_to_js(&cwd);
    }
    dirs_home()
        .map(|home| fs::path_to_js(std::path::Path::new(&home)))
        .unwrap_or_else(|| "~".into())
}

#[tauri::command]
fn home_dir() -> String {
    dirs_home()
        .map(|home| fs::path_to_js(std::path::Path::new(&home)))
        .unwrap_or_else(|| "~".into())
}

#[tauri::command]
fn path_environment() -> std::collections::HashMap<String, String> {
    [
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "TEMP",
        "TMP",
        "PROGRAMDATA",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "WINDIR",
    ]
    .into_iter()
    .filter_map(|key| {
        std::env::var(key).ok().map(|value| {
            (
                key.to_string(),
                fs::path_to_js(std::path::Path::new(&value)),
            )
        })
    })
    .collect()
}

pub(crate) struct PasswdIdentity {
    pub home: String,
    pub user: String,
    pub shell: String,
}

pub(crate) fn dirs_home() -> Option<String> {
    #[cfg(windows)]
    let keys = ["USERPROFILE", "HOME"];
    #[cfg(not(windows))]
    let keys = ["HOME", "USERPROFILE"];
    for key in keys {
        if let Some(home) = std::env::var_os(key) {
            let home = home.to_string_lossy().into_owned();
            if !home.is_empty() {
                return Some(home);
            }
        }
    }
    match (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
        (Ok(drive), Ok(path)) if !drive.is_empty() && !path.is_empty() => {
            Some(format!("{drive}{path}"))
        }
        _ => passwd_identity().map(|id| id.home),
    }
}

/// Hide the console window that Windows allocates for GUI-spawned children.
pub(crate) fn hide_window_console(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(WINDOWS_BACKGROUND_CREATION_FLAGS);
    }
    let _ = cmd;
}

#[cfg(windows)]
const WINDOWS_BACKGROUND_CREATION_FLAGS: u32 = 0x0800_0000; // CREATE_NO_WINDOW

#[cfg(all(test, windows))]
mod background_command_tests {
    use super::*;

    #[test]
    fn background_commands_keep_piped_output_and_exit_status() {
        assert_eq!(WINDOWS_BACKGROUND_CREATION_FLAGS, 0x0800_0000);

        let mut cmd = std::process::Command::new("cmd.exe");
        cmd.args(["/D", "/C", "(echo stdout)&(echo stderr 1>&2)&exit /b 7"]);
        hide_window_console(&mut cmd);

        let output = cmd.output().expect("background command should run");
        assert_eq!(output.status.code(), Some(7));
        assert!(String::from_utf8_lossy(&output.stdout).contains("stdout"));
        assert!(String::from_utf8_lossy(&output.stderr).contains("stderr"));
    }
}

/// Finder-launched .app bundles often omit HOME/USER/SHELL. Fall back to the
/// passwd database so harness CLIs still find `~/.fx` and the login keychain.
pub(crate) fn passwd_identity() -> Option<PasswdIdentity> {
    #[cfg(unix)]
    {
        let uid = unsafe { libc::getuid() };
        let mut buf = vec![0u8; 4096];
        let mut pwd = unsafe { std::mem::zeroed::<libc::passwd>() };
        let mut result = std::ptr::null_mut::<libc::passwd>();
        let rc = unsafe {
            libc::getpwuid_r(
                uid,
                &mut pwd,
                buf.as_mut_ptr() as *mut libc::c_char,
                buf.len(),
                &mut result,
            )
        };
        if rc != 0 || result.is_null() {
            return None;
        }
        unsafe {
            let user = std::ffi::CStr::from_ptr(pwd.pw_name)
                .to_string_lossy()
                .into_owned();
            let home = std::ffi::CStr::from_ptr(pwd.pw_dir)
                .to_string_lossy()
                .into_owned();
            let shell = std::ffi::CStr::from_ptr(pwd.pw_shell)
                .to_string_lossy()
                .into_owned();
            if user.is_empty() || home.is_empty() {
                return None;
            }
            Some(PasswdIdentity { home, user, shell })
        }
    }
    #[cfg(not(unix))]
    {
        None
    }
}

#[tauri::command]
fn set_traffic_lights_visible(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] visible: bool,
) {
    #[cfg(target_os = "macos")]
    macos::set_visible(&window, visible);
}

#[tauri::command]
fn set_window_background_blur(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] radius: u8,
) {
    #[cfg(target_os = "macos")]
    macos::set_background_blur_radius(&window, radius);
}

#[tauri::command]
fn set_dock_badge(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] count: u32,
) {
    #[cfg(target_os = "macos")]
    macos::set_window_badge(&window, count);
}

// Async: building a webview from a sync command deadlocks the Windows event loop (wry#583).
#[tauri::command]
async fn open_new_window(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    transfer: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), String> {
    let source = if transfer.is_some() {
        Some(control::receipts::capture(&window)?)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || match transfer {
        Some(payload) => window::open_transfer_window(
            &app,
            source.expect("transfer issuer captured"),
            payload,
            x.zip(y),
        ),
        None => window::open_new_window(&app),
    })
    .await
    .map_err(|error| error.to_string())?
}

fn should_request_quit(code: Option<i32>) -> bool {
    code.is_some() || cfg!(any(target_os = "linux", target_os = "windows"))
}

#[tauri::command]
async fn open_tool_window(
    app: tauri::AppHandle,
    tool: String,
    cwd: String,
    grouped: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        window::open_tool_window(&app, &tool, &cwd, grouped)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_host_tools_window(
    app: tauri::AppHandle,
    title: String,
    payload: serde_json::Value,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        window::open_host_tools_window(&app, &title, &payload)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// wry's own WebView2 browser arguments plus grayscale font antialiasing on Windows;
/// replacing them must keep these.
const WEBVIEW_DEFAULT_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --disable-lcd-text";

/// The browser arguments for an opt-in local DevTools port, or None. WebView2
/// ignores `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` because wry always passes
/// explicit arguments, so profiling a release build needs this switch. Chromium
/// binds the port to 127.0.0.1 only; it is never on unless the variable is set.
fn webview_debug_args(port: Option<&str>) -> Option<String> {
    let port: u16 = port?.trim().parse().ok().filter(|port| *port >= 1024)?;
    Some(format!(
        "{WEBVIEW_DEFAULT_ARGS} --remote-debugging-port={port}"
    ))
}

/// Every window shares one WebView2 environment, which rejects windows whose
/// arguments differ, so the switch is applied to the config all windows copy.
fn webview_debug_context(mut context: tauri::Context<tauri::Wry>) -> tauri::Context<tauri::Wry> {
    if cfg!(windows) {
        let port = std::env::var("BYCODA_WEBVIEW_DEBUG_PORT").ok();
        let args = match webview_debug_args(port.as_deref()) {
            Some(debug_args) => {
                log::info!(
                    "WebView DevTools protocol enabled on 127.0.0.1 (BYCODA_WEBVIEW_DEBUG_PORT)"
                );
                debug_args
            }
            None => WEBVIEW_DEFAULT_ARGS.to_owned(),
        };
        for window in &mut context.config_mut().app.windows {
            window.additional_browser_args = Some(args.clone());
        }
    }
    context
}

// Each macro expansion embeds a macOS Info.plist symbol. Both startup paths must share it.
fn desktop_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

pub fn run() {
    #[cfg(windows)]
    windows::initialize().expect("Failed to initialize Windows process safety");
    #[cfg(debug_assertions)]
    if demo::requested() {
        return demo::run(webview_debug_context(desktop_context()));
    }
    let builder = tauri::Builder::default();
    let builder = builder.on_permission_request(system_permissions::webview_permissions::handle);
    // Reject duplicate GUI launches before stores, relays, hosts or trays start.
    #[cfg(windows)]
    let builder = builder.plugin(windows_instance::init());
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        let _ = window::show_existing_or_open_new(app);
    }));
    let app = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(session_links::init())
        .plugin(webview_recovery::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&[
                    window::QUICK_COMPOSER_LABEL,
                    window::QUICK_COMPOSER_GIT_LABEL,
                ])
                // The voice window keeps its own place; never restore it as a workspace.
                .with_filter(|label| {
                    !voice_overlay::is_voice_overlay(label)
                        && !desktop_control_window::is_indicator(label)
                        && !dictation_island::is_island(label)
                })
                .build(),
        )
        .manage(keep_awake::KeepAwakeState::new())
        .manage(git_watch::GitWatchHost::default())
        .manage(pty::PtyHost::new())
        .manage(mobile_pty::MobilePtyHost::default())
        .manage(remote::RemoteConnections::default())
        .manage(ssh_forward::SshForwards::default())
        .manage(ssh_agent_forwarding::AgentForwardingReviews::default())
        .manage(ssh_http_proxy_credentials::HttpProxyCredentials::default())
        .manage(ssh_execution::SshExecutionReviews::default())
        .manage(std::sync::Arc::new(ssh_execution::SshExecutions::default()))
        .manage(window_transfer::WindowTransferState::new())
        .manage(dictation_island::State::default())
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                dictation_key::window_gone(webview.label());
                dictation_island::owner_gone(webview.app_handle(), webview.label());
            }
            native_window_lifecycle::on_page_load(webview, payload);
            package_smoke::on_page_load(webview, payload);
        })
        .setup(|app| {
            if let Ok(directory) = app.path().app_data_dir() {
                diagnostics::install_panic_hook(&directory);
            }
            if let Ok(directory) = app.path().app_log_dir() {
                diagnostics::install_file_logger(&directory);
            }

            for window in window::workspace_windows(app.handle()) {
                ssh_window_lifecycle::register(window.label())?;
            }

            app.state::<remote::RemoteConnections>()
                .emit_tunnel_exits(app.handle().clone());
            if let Ok(directory) = app.path().app_data_dir() {
                remote_routes::init(&directory);
            }
            remote_routes::watch_better_routes(app.handle().clone());
            remote::network_watch::watch(app.handle().clone());
            remote_files::sweep_in_background(app.handle().clone());
            file_access::init(app.handle())?;
            package_smoke::prepare(app.handle())?;
            worktrees::block_pending_removals(app.handle())?;
            worktrees::start_removal_recovery(app.handle());
            control::init(app.handle())?;
            // Keep this computer's host in step with the desktop it shipped with.
            if !package_smoke::active() {
                host_lifecycle::start(app.handle());
                bundled_host::start(app.handle());
            }
            conversation_tools_bridge::start_desktop_relay(app.handle().clone());
            menu::install(app.handle())?;
            tray::install(app.handle())?;
            desktop_shortcut::init(app.handle())?;
            if !package_smoke::active() {
                desktop_control_window::init(app.handle());
                assistant_presence::init(app.handle()).map_err(std::io::Error::other)?;
            }

            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::init(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                macos::install_dock_menu(app.handle());
                if let Some(window) = app.get_webview_window("main") {
                    macos::install(&window);
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_decorations(false);
                    let _ = window.set_shadow(true);
                    #[cfg(target_os = "linux")]
                    voice_media_origin::enable(&window);
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            menu::dispatch(app, event.id().as_ref());
        })
        .register_asynchronous_uri_scheme_protocol(
            "html-preview",
            |_context, request, responder| html_preview::respond_async(request, responder),
        )
        .invoke_handler(tauri::generate_handler![
            embedded_browser::embedded_browser_open,
            embedded_browser::embedded_browser_layout,
            embedded_browser::embedded_browser_navigate,
            embedded_browser::embedded_browser_reload,
            embedded_browser::embedded_browser_history,
            embedded_browser::embedded_browser_location,
            embedded_browser::embedded_browser_close,
            package_smoke::package_smoke_dom_proof,
            build_info::build_identity,
            remote::dev_access::remote_dev_server_url,
            remote::social_authority_status,
            remote::social_authority_connect,
            remote::assistant_room_delegation::room_delegation_issue,
            remote::assistant_room_delegation::room_delegation_call,
            remote::assistant_room_delegation::room_delegation_revoke,
            remote::assistant_room_delegation::room_delegation_native_identity,
            remote::assistant_room_delegation::room_delegation_issue_status,
            remote::assistant_room_delegation::room_delegation_revoke_retained,
            conversation_tools_bridge::voice_generation_retirement::voice_runtime_birth,
            conversation_tools_bridge::voice_generation_retirement::voice_generation_bind,
            conversation_tools_bridge::voice_generation_retirement::voice_runtime_closed,
            conversation_tools_bridge::ssh_execution::server_ssh_session_activity,
            conversation_tools_bridge::harness_conversation_tools_bridge,
            social_bridge::harness_social_bridge,
            runtime_logs_bridge::harness_runtime_logs_bridge,
            control::control_enable,
            control::control_grant_capture,
            control::control_disable_captured,
            control::control_disable,
            control::control_desktop_authorize_effect,
            control::control_scopes,
            control::control_write_path,
            control::control_attach_worker,
            control::control_authorize_turn,
            control::control_turn_finished,
            control::control_assistant_source,
            control::control_assistant_source_v2,
            control::control_assistant_visibility,
            privacy_projection::control_privacy_projection_read,
            privacy_projection::control_privacy_projection_begin,
            privacy_projection::control_privacy_projection_transition,
            room_browser_panel::control_room_browser_panel_request,
            assistant_presence::assistant_presence_state,
            assistant_presence::assistant_presence_refresh,
            assistant_presence::assistant_presence_set,
            assistant_standing_consent::assistant_consent_get,
            assistant_standing_consent::assistant_consent_set,
            desktop_control_window::desktop_control_indicator_state,
            desktop_control_window::desktop_control_indicator_stop,
            desktop_control_window::desktop_control_indicator_dismiss,
            desktop_control_window::desktop_control_indicator_fit,
            desktop_control_window::desktop_control_indicator_watch,
            desktop_inbox_review::desktop_inbox_review,
            session_import::import_discover,
            session_import::import_read_claude,
            session_import::import_read_codex,
            session_import::import_read_entries,
            session_import::import_placeholder_dir,
            session_transfer::provider_transfer_session,
            turn_probe::probe_turn_tail,
            turn_steps::read_turn_steps,
            cursor_store::cursor_tool_calls,
            cursor_store::cursor_subagent_runs,
            fs::format_text_file,
            remote::remote_machines,
            machine_discovery::discover_machine_candidates,
            server_inventory::server_inventory_list,
            termius_import::termius_import_preview,
            termius_import::termius_import_apply,
            termius_import::termius_import_forget,
            window::desktop_lifetime_id,
            server_inventory::server_ssh_save,
            server_inventory::server_ssh_identity_set,
            server_inventory::server_metadata_update,
            server_inventory::server_ssh_remove,
            server_inventory::server_activity_bookmark,
            ssh_terminal::ssh_terminal_spawn,
            ssh_terminal::ssh_terminal_quick_spawn,
            pty::ssh_terminal_suggestions_request,
            pty::ssh_terminal_suggestion_accept,
            pty::ssh_terminal_catalog_accept,
            pty::ssh_terminal_suggestions_dismiss,
            pty::ssh_terminal_command_insert,
            ssh_sftp::ssh_sftp_list,
            ssh_sftp::ssh_sftp_download,
            ssh_sftp::ssh_sftp_upload,
            ssh_sftp::ssh_sftp_cancel,
            ssh_sftp::ssh_sftp_recoveries,
            ssh_sftp::ssh_sftp_resume,
            ssh_sftp::ssh_sftp_discard,
            ssh_forward::ssh_forward_start,
            ssh_forward::ssh_forward_stop,
            ssh_forward::ssh_forward_list,
            ssh_forward::ssh_forward_retry_now,
            ssh_security::ssh_config_preview,
            ssh_configuration::ssh_group_defaults_list,
            ssh_configuration::ssh_group_defaults_save,
            ssh_configuration::ssh_group_defaults_remove,
            ssh_configuration::server_ssh_configuration_preview,
            ssh_configuration::server_ssh_inheritance_set,
            ssh_runbooks::ssh_runbooks_list,
            ssh_runbooks::ssh_runbook_save,
            ssh_runbooks::ssh_runbook_remove,
            ssh_runbooks::ssh_runbook_preview,
            ssh_runbooks::ssh_runbook_start,
            ssh_runbooks::ssh_runbook_status,
            ssh_runbooks::ssh_runbook_cancel,
            ssh_runbooks::ssh_runbook_pending_intents,
            ssh_runbooks::ssh_runbook_trigger_intent,
            ssh_runbooks::ssh_runbook_dismiss_intent,
            ssh_http_proxy_credentials::ssh_http_proxy_credentials_approve,
            ssh_http_proxy_credentials::ssh_http_proxy_credentials_revoke,
            ssh_runbooks::ssh_runbook_abandon_missing,
            ssh_security::ssh_known_hosts_list,
            ssh_security::ssh_public_keys_list,
            ssh_security::ssh_agent_identities,
            ssh_keys::ssh_key_generate,
            ssh_certificate::ssh_certificate_inspect,
            ssh_terminal::ssh_agent_forwarding_review,
            remote::remote_connect,
            inline_visual::inline_visual_read,
            local_host::local_host_connect,
            local_host::local_host_reconnect,
            local_host::local_host_status,
            local_host::local_host_start,
            host_lifecycle::switch::local_host_mode,
            host_lifecycle::switch::local_host_set_mode,
            bundled_host::local_host_bundle_status,
            bundled_host::local_host_update_activity,
            bundled_host::local_host_bundle_update,
            bundled_host::local_host_approve_release,
            handoff_history::handoff_history_save,
            handoff_history::handoff_history_read,
            remote::remote_disconnect,
            remote::remote_close_connection,
            remote::remote_request,
            remote::direct_routes::remote_probe_direct,
            remote::browser_frames::remote_browser_frames_open,
            remote::browser_frames::remote_browser_frames_read,
            remote::browser_frames::remote_browser_frames_send,
            remote::browser_frames::remote_browser_frames_close,
            remote::device_media::device_media_open,
            remote::device_media::device_media_send,
            remote::device_media::device_media_close,
            remote::host_connection_attach,
            remote::host_connection_detach,
            remote::host_connection_request,
            remote::host_connection_cancel,
            remote::host_connection_bulk,
            remote::folder_access::remote_open_live_folder,
            remote::folder_access::remote_open_html_in_chrome,
            remote::folder_access::remote_media_url,
            remote::folder_access::remote_transcript_image_url,
            remote::folder_access::remote_media_release,
            remote_files::begin_remote_file_copy,
            remote_files::cached_remote_file_copy,
            remote_files::append_remote_file_copy,
            remote_files::finish_remote_file_copy,
            remote_files::cancel_remote_file_copy,
            remote_files::prepare_local_file,
            remote::remote_ssh_begin,
            remote::remote_ssh_reconnect,
            remote::remote_machine_update,
            remote_routes::remote_machine_routes,
            remote::account_routes::remote_learn_account_routes,
            remote::account_routes::remote_set_disabled_machines,
            remote::account_pairing::remote_pair_connect,
            remote::nearby::remote_nearby_call,
            remote_routes::remote_machine_route_settings,
            remote_routes::remote_machine_route_check,
            remote::remote_ssh_poll,
            remote::remote_ssh_answer,
            remote::remote_ssh_cancel,
            control::control_reply,
            control::control_history_sources,
            mobile_pty::mobile_pty_call,
            control::app_cli_path,
            default_cwd,
            home_dir,
            path_environment,
            keep_awake::set_keep_awake,
            app_update::app_update_check,
            presence::get_user_presence,
            system_permissions::system_permissions_status,
            system_permissions::system_permission_request,
            system_permissions::reveal_permission_app,
            system_permissions::drag_permission_app,
            system_permissions::show_permission_helper,
            system_permissions::close_permission_helper,
            notifications::notification_permission,
            notifications::assistant_notification_capability,
            notifications::request_notification_permission,
            notifications::show_notification,
            notifications::open_notification_settings,
            privacy_settings::open_privacy_settings,
            notifications::set_taskbar_attention,
            tray::tray_sessions_update,
            external_editor::list_external_editors,
            external_editor::open_in_external_editor,
            html_preview::open_html_in_chrome,
            html_preview::create_html_preview,
            html_preview::close_html_preview,
            desktop_control_page::desktop_control_page_token,
            desktop_control_page::desktop_control_page_verify,
            fs::resolve_project_location,
            file_access::authorize_project_path,
            file_access::revoke_file_access,
            file_access::get_file_access_mode,
            file_access::configure_file_access,
            file_access::get_file_access_recoveries,
            file_access::dismiss_file_access_recovery,
            fs::open_path_with_default_app,
            fs::claude_sessions,
            fs::list_dir,
            fs::list_dir_stamp,
            fs::list_project_files,
            fs::git_diff_stats,
            fs::git_diff_index,
            fs::git_diff_files,
            fs::git_file_diff,
            fs::git_history,
            fs::git_commit_files,
            fs::git_commit_file_diff,
            fs::git_stage_file,
            fs::git_stage_files,
            fs::git_discard_files,
            fs::git_unstage_files,
            fs::git_stage_contents,
            fs::git_unstage_file,
            fs::git_discard_file,
            fs::git_discard_all,
            fs::git_stage_all,
            fs::git_unstage_all,
            fs::git_commit,
            fs::git_head_message,
            fs::git_staged_context,
            fs::git_push,
            fs::git_pull,
            fs::git_sync,
            fs::git_range_context,
            fs::git_pr_status,
            fs::git_pr_create,
            fs::git_github_status,
            fs::github_bycoda_star_status,
            fs::github_star_bycoda,
            fs::git_github_repo,
            fs::git_github_repositories,
            fs::git_github_work_item,
            fs::git_github_work_items,
            fs::git_github_work_item_details,
            fs::git_github_work_item_thread,
            fs::git_github_work_item_comment,
            github_review::git_github_pr_review_context,
            github_review::management::git_github_pr_reviewers,
            github_review::management::git_github_pr_labels,
            github_review::management::git_github_pr_reaction,
            github_mentions::github_mention_prefix,
            github_review::git_github_pr_review,
            fs::git_github_pr_action,
            fs::git_github_pr_diff,
            fs::git_github_pr_checks,
            inbox_media::fetch_inbox_media,
            inbox_media::cancel_inbox_media,
            inbox_cache::inbox_cache_fence,
            inbox_cache::inbox_cached_list,
            inbox_cache::inbox_save_list,
            inbox_cache::inbox_purge_cache,
            gitlab::checks::gitlab_pr_checks,
            gitlab::checks::gitlab_check_details,
            gitlab::checks::gitlab_list_projects,
            gitlab::gitlab_status,
            gitlab::gitlab_set_config,
            gitlab::gitlab_repo,
            gitlab::gitlab_list_work_items,
            gitlab::gitlab_list_todos,
            gitlab::gitlab_work_item_details,
            gitlab::gitlab_work_item_thread,
            gitlab::gitlab_work_item_comment,
            gitlab::gitlab_mr_diff,
            azure_devops::checks::azure_devops_pr_checks,
            azure_devops::checks::azure_devops_check_details,
            azure_devops::checks::azure_devops_list_projects,
            azure_devops::azure_devops_status,
            azure_devops::azure_devops_set_config,
            azure_devops::azure_devops_repo,
            azure_devops::azure_devops_list_work_items,
            azure_devops::azure_devops_list_todos,
            azure_devops::azure_devops_work_item_details,
            azure_devops::azure_devops_work_item_thread,
            azure_devops::azure_devops_work_item_comment,
            azure_devops::azure_devops_mr_diff,
            linear::linear_status,
            linear::linear_set_token,
            linear::linear_list_teams,
            linear::linear_list_issues,
            linear::linear_issue_details,
            linear::linear_issue_thread,
            linear::linear_issue_comment,
            messaging::commands::messaging_list_accounts,
            messaging::commands::messaging_discover_email_settings,
            messaging::commands::messaging_save_account,
            messaging::commands::messaging_remove_account,
            messaging::commands::messaging_forget_previews,
            messaging::commands::messaging_cached_threads,
            messaging::commands::messaging_cached_thread,
            messaging::commands::idle::messaging_watch_inbox,
            messaging::commands::idle::messaging_stop_watch,
            messaging::commands::messaging_list_threads,
            messaging::commands::messaging_thread_messages,
            messaging::commands::messaging_account_actions,
            messaging::commands::messaging_mark_read,
            messaging::commands::messaging_archive_threads,
            messaging::commands::messaging_unarchive_threads,
            messaging::commands::messaging_reply,
            messaging::commands::messaging_send_mail,
            messaging::commands::messaging_microsoft_device_start,
            messaging::commands::messaging_microsoft_device_poll,
            messaging::commands::messaging_browser_sign_in_start,
            messaging::commands::messaging_browser_sign_in_poll,
            messaging::commands::messaging_browser_sign_in_cancel,
            jira::jira_status,
            jira::jira_set_config,
            jira::jira_list_projects,
            jira::jira_list_issues,
            jira::list_page::jira_list_issue_page,
            jira::jira_issue_details,
            jira::jira_issue_thread,
            jira::jira_issue_comment,
            jira::agent_comment::jira_agent_comment_with_images,
            jira::comments::jira_issue_attachment,
            jira::board::jira_list_boards,
            jira::board::jira_board_configuration,
            jira::board::jira_board_issues,
            jira::board::jira_issue_transitions,
            jira::board::jira_issue_transition,
            jira::board::jira_board_move,
            jira::board::mobile_board::jira_mobile_boards,
            jira::board::mobile_board::jira_mobile_board_read,
            jira::board::mobile_board::jira_mobile_issue_transitions,
            jira::board::mobile_board::jira_mobile_board_prepare,
            jira::board::mobile_board::jira_mobile_board_commit,
            jira::board::mobile_board::jira_mobile_board_discard_approval,
            link_preview::fetch_link_preview,
            link_preview::fetch_remote_image,
            fs::git_branches,
            fs::git_checkout,
            fs::git_create_branch,
            fs::git_stash,
            fs::git_checkout_commit,
            fs::git_create_branch_at,
            fs::git_create_tag,
            fs::git_cherry_pick,
            fs::git_revert,
            fs::git_reset,
            fs::git_operation_state,
            fs::git_operation_abort,
            fs::git_operation_continue,
            fs::git_delete_branch,
            fs::git_rename_branch,
            fs::git_merge,
            fs::git_rebase,
            fs::git_fetch,
            fs::git_trust_repository,
            fs::git_init,
            fs::git_undo_last_commit,
            fs::git_stash_clear,
            fs::git_create_branch_from,
            fs::git_delete_remote_branch,
            fs::git_remotes,
            fs::git_remote_add,
            fs::git_remote_remove,
            fs::git_tags,
            fs::git_delete_tag,
            fs::git_stash_list,
            fs::git_stash_action,
            fs::git_conflicts,
            fs::git_resolve_conflict,
            git_conflicts::git_conflict_stages,
            git_watch::git_watch,
            git_watch::git_unwatch,
            git_watch::git_watch_reset,
            fs::git_file_history,
            fs::git_blame,
            fs::git_commit_message,
            worktrees::git_worktrees,
            git_submodules::git_submodules,
            worktrees::git_worktree_create,
            worktrees::git_orchestration_worktree_create,
            worktrees::git_worktree_rename_branch,
            worktrees::git_worktree_check_remove,
            worktrees::git_worktree_removal_review,
            worktrees::git_worktree_remove,
            worktrees::git_orchestration_worktree_remove,
            worktrees::git_orchestration_branch_remove,
            fs::create_path,
            fs::rename_path,
            fs::delete_path,
            fs::copy_path,
            fs::move_path,
            fs::reveal_path,
            pasteboard::clipboard_file_paths,
            pasteboard::copy_text_to_clipboard,
            pasteboard::clipboard_image,
            pasteboard::copy_file_to_clipboard,
            fs::clone_repo,
            fs::read_file_preview,
            fs::stat_files,
            fs::list_windows_drives,
            fs::inspect_paths,
            fs::read_file_base64,
            fs::read_attachment_chunk,
            fs::hash_attachment_prefix,
            fs::read_binary_file,
            fs::read_project_image,
            fs::write_attachment,
            fs::question_attachment::create_question_attachment,
            fs::question_attachment::reserve_question_attachment,
            fs::question_attachment::claim_question_attachment,
            fs::question_attachment::read_question_attachment,
            fs::question_attachment::list_question_attachment_drafts,
            fs::question_attachment::retain_question_attachment,
            fs::question_attachment::release_question_attachment,
            fs::save_generated_image,
            attachment_export::save_file_copy,
            fs::delete_generated_images,
            fs::large_text::read_text_file,
            fs::large_text::read_text_file_slice,
            fs::omp_session_interjections,
            fs::omp_active_assistant_texts,
            fs::claude_shell_commands,
            fs::write_text_file,
            fs::write_binary_file,
            skills::list_skills,
            skills::skill_policy_get,
            skills::skill_policy_set,
            skills::skill_export,
            skills::skill_delete,
            skills::skill_import,
            claude_commands::list_claude_commands,
            search::search_project,
            search::replace::replace_project,
            search::cancel_project_search,
            mcp::mcp_discover,
            mcp::mcp_byshoot_cli,
            mcp::oauth_callback::mcp_oauth_callback_bind,
            mcp::oauth_callback::mcp_oauth_callback_wait,
            mcp::oauth_callback::mcp_oauth_callback_cancel,
            mcp::enablement::mcp_set_enabled,
            mcp::mcp_add,
            mcp::server_config::mcp_server_config_read,
            mcp::server_config::mcp_server_config_write,
            session_window_ownership::claim_session_windows,
            session_window_ownership::release_session_windows,
            session_window_ownership::verify_session_window_owner,
            terminal_profiles::terminal_profiles,
            terminal_profiles::set_terminal_profile,
            session_folder::session_folder,
            session_folder::set_session_folder,
            account_identity::provider_account_identity,
            account::commands::account_status,
            account::commands::account_sign_in_start,
            account::commands::account_sign_in_poll,
            account::commands::account_sign_in_cancel,
            account::commands::account_sign_in_password,
            account::commands::account_sign_in_otp_start,
            account::commands::account_sign_in_otp_verify,
            account::commands::account_access_token,
            account::commands::account_sign_out,
            account::commands::account_device_info,
            diagnostics::diagnostics_collect_logs,
            diagnostics::diagnostics_clear_crash,
            diagnostics::diagnostics_gzip_base64,
            diagnostics::diagnostics_ui_log,
            provider_terminal_profiles::provider_terminal_profiles,
            provider_terminal_profiles::provider_terminal_profile_connect,
            pi_usage::fetch_pi_usage,
            rate_limits::fetch_claude_usage,
            rate_limits::fetch_claude_usage_once,
            rate_limits::consume_claude_limit_reset,
            rate_limits::fetch_opencode_go_usage,
            provider_usage::provider_usage_report,
            provider_usage::provider_model_prices,
            pty::pty_spawn,
            pty::desktop_worktree_removal_lease,
            pty::desktop_worktree_terminal_check,
            pty::command::pty_spawn_command,
            pty::command::pty_stop_command,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_set_visible,
            pty::pty_output_ack,
            pty::pty_output_flow,
            pty::pty_status,
            pty::pty_suggestions,
            pty::pty_kill,
            pty::pty_kill_all,
            session_links::session_links_take_pending,
            workspace_snapshot::workspace_set_snapshot,
            workspace_snapshot::workspace_get_snapshot,
            harness::run_shell_command,
            trackpad_zoom::set_trackpad_zoom_enabled,
            set_traffic_lights_visible,
            set_window_background_blur,
            set_dock_badge,
            #[cfg(target_os = "macos")]
            menu::keybindings_set_overrides,
            native_language::native_language_set,
            system_fonts::system_fonts_list,
            desktop_shortcut::desktop_shortcut_configure,
            desktop_talk_shortcut::desktop_talk_shortcut_configure,
            dictation_key::dictation_key_watch,
            dictation_key::dictation_key_unwatch,
            dictation_island::dictation_island_update,
            dictation_island::dictation_island_action,
            dictation_island::dictation_insert_target,
            dictation_island::dictation_insert_text,
            #[cfg(target_os = "macos")]
            menu::autosave_set_enabled,
            open_new_window,
            open_tool_window,
            open_host_tools_window,
            window::hide_window,
            window::destroy_window,
            window::workspace_primary_label,
            window::quit_poll_reply,
            window::quit_decision,
            window::quit_commit_dialog,
            window::quit_ready,
            window::quit_finalization::request_app_restart,
            window::quit_finalization::request_app_update_install,
            window::quit_finalization::abandon_update_install,
            window::quit_finalization::request_app_quit,
            window_glass_state::set_window_glass_enabled,
            window_fullscreen::set_window_fullscreen,
            voice_overlay::voice_overlay_open,
            voice_overlay::voice_overlay_fit,
            voice_overlay::voice_overlay_nudge,
            voice_overlay::voice_overlay_room,
            voice_overlay::voice_overlay_close,
            voice_system_speech::voice_system_speech,
            voice_overlay::voice_overlay_show_owner,
            voice_screen::voice_screen_target,
            voice_screen::voice_screen_mark,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_set_enabled,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::idle::quick_composer_release,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_fit,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_submit,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_launch_scope,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_submit_intent,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_submit_status,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_take,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_ack,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::screenshots::quick_composer_release_capture,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::quick_composer_capture,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::git_popup::quick_git_open,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::git_popup::quick_git_state,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::git_popup::quick_git_fit,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::git_popup::quick_git_complete,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            quick_composer::git_popup::quick_composer_dismiss,
            window_transfer::take_window_transfer,
            window_transfer::window_transfer_ready,
            window_transfer::window_transfer_probe_reply,
            fs::entry_spelling::resolve_file_entry_spelling,
            window_transfer::reject_window_transfer,
            window_transfer::move_window_tabs,
            window_transfer::try_relocate_workspace_window,
            window_transfer::preview_window_tab_drag,
            window_transfer::clear_window_tab_drag,
            chat_background::save_chat_background,
            chat_background::preview::read_chat_background_html,
            chat_background::preview::save_chat_background_html,
            chat_background::reclaim::chat_background_reclaim,
            chat_background::design::export_appearance_design,
            chat_background::design::import_appearance_design,
            chat_background::remove_chat_background,
            chat_background::save_project_chat_background,
            chat_background::remove_project_chat_background,
            chat_background_library::list_background_library,
            chat_background_library::add_background_library_image,
            chat_background_library::add_background_library_image_bytes,
            chat_background_library::delete_background_library_image,
            project_logo::save_project_logo,
            project_logo::remove_project_logo,
            project_logo::forget_logo_file,
            project_logo::detect::detect_project_logo,
        ])
        .build(window_glass_state::apply_to_context(webview_debug_context(
            package_smoke::context(debug_profile::context(desktop_context()))
                .expect("invalid isolated package smoke profile"),
        )))
        .expect("error while building bycoda");

    app.run(|handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            // Utility surfaces can be visible while every workspace is hidden.
            if !window::workspace_windows(handle)
                .iter()
                .any(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
            {
                let _ = window::show_hidden_or_open_new(handle);
            }
        }
        tauri::RunEvent::Ready => {
            #[cfg(target_os = "macos")]
            {
                macos::request_badge_authorization();
                notifications::install_delegate(handle);
                #[cfg(debug_assertions)]
                macos::prefer_bundle_dock_icon();
            }
            window::ensure_launch_window_visible(handle);
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Focused(focused),
            ..
        } => {
            if !focused {
                return;
            }
            // Stacking stand-in for window_transfer's drop-target hit test.
            handle
                .state::<window_transfer::WindowTransferState>()
                .note_focused(&label);
            if let Some(workspace) = window::workspace_windows(handle)
                .into_iter()
                .find(|window| window.label() == label)
            {
                #[cfg(windows)]
                if workspace.is_visible().unwrap_or(false) {
                    tray::windows::revealed(handle, &label);
                }
                let _ = window::ensure_window_reachable(&workspace);
            }
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } => {
            handle
                .state::<window_transfer::WindowTransferState>()
                .forget_focus(&label);
            voice_overlay::window_destroyed(handle, &label);
            voice_screen::owner_gone(&label);
            dictation_island::owner_gone(handle, &label);
            dictation_key::window_gone(&label);
            embedded_browser::detach_window(&label);
            window_transfer::window_closed(handle, &label);
            handle
                .state::<remote::RemoteConnections>()
                .detach_window(&label);
            ssh_window_lifecycle::close(&label);
            // Detach under the lock here; each reap waits for its ssh child to die,
            // so it runs off the event loop. Exit joins this reaper.
            let forwards = handle
                .state::<ssh_forward::SshForwards>()
                .detach_window(&label);
            if !forwards.is_empty() {
                spawn_tracked_reap(handle, move |handle| {
                    handle
                        .state::<ssh_forward::SshForwards>()
                        .reap_detached(forwards);
                });
            }
            ssh_sftp::kill_window(&label);
            handle
                .state::<ssh_http_proxy_credentials::HttpProxyCredentials>()
                .close_window(&label);
            handle
                .state::<ssh_execution::SshExecutionReviews>()
                .close_window(&label);
            handle
                .state::<std::sync::Arc<ssh_execution::SshExecutions>>()
                .close_window(&label);
            handle
                .state::<ssh_agent_forwarding::AgentForwardingReviews>()
                .kill_window(&label);
            window::forget_quit_window(handle, &label);
            tray::window_closed(handle, &label);
            let other_window = window::workspace_windows(handle)
                .iter()
                .any(|window| window.label() != label);
            // The primary role moves when the closed window could have held it: `main`
            // always does, and without `main` the oldest window may have been closed.
            // Send the current primary to each remaining window, as destroy_window does.
            // The manager has already dropped this window, so the label excludes it.
            // destroy_window's own destroy also reaches here: the repeated label is harmless.
            let remaining = window::workspace_windows(handle);
            if label == "main" || !remaining.iter().any(|window| window.label() == "main") {
                if let Some(primary) = window::primary_workspace_label(handle) {
                    for other in remaining.iter().filter(|window| window.label() != label) {
                        let _ = handle.emit_to(
                            other.label(),
                            window::PRIMARY_WORKSPACE_CHANGED,
                            primary.clone(),
                        );
                    }
                }
            }
            control::window_closed(handle, &label);
            if let Some(state) = handle.try_state::<keep_awake::KeepAwakeState>() {
                state.window_closed(&label);
            }
            if let Some(state) = handle.try_state::<git_watch::GitWatchHost>() {
                state.window_closed(&label);
            }
            if !other_window {
                // Off the event loop: each tree kill waits for its taskkill.
                // Exit joins this reaper, so the children are gone before quit.
                spawn_tracked_reap(handle, reap_harness_children);
            } else {
                // A page unload no longer kills its terminals, because a
                // reload keeps them. The window going away is what ends them.
                // Off the event loop: the reap waits for the shells to die.
                // Shutdown joins it so the shells are dead before we exit.
                if let Some(host) = handle.try_state::<pty::PtyHost>() {
                    let app = handle.clone();
                    host.track_reaper(std::thread::spawn(move || {
                        if let Some(host) = app.try_state::<pty::PtyHost>() {
                            host.kill_window(&label);
                        }
                    }));
                }
            }
        }
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            if window::allow_exit() {
                return;
            }
            api.prevent_exit();
            // Last window destroyed (red button). Stay in the dock on macOS;
            // ⌘Q is a separate menu handler and arrives with an exit code.
            // Linux and Windows have no dock, so the last close is a quit.
            if !should_request_quit(code) {
                return;
            }
            window::request_quit(handle);
        }
        tauri::RunEvent::Exit => {
            // Teardown and child reaping run off the event loop under one deadline,
            // so a wedged ssh child, lock or remote teardown cannot freeze quit.
            let (teardown_app, reap_app) = (handle.clone(), handle.clone());
            window::exit_shutdown::run_bounded(
                move || teardown_on_exit(&teardown_app),
                move || finish_reaping_on_exit(&reap_app),
            );
        }
        _ => {}
    });
}

/// The ordered exit teardown, run on one thread by `window::exit_shutdown`. The
/// order matters: `RemoteConnections::shutdown` stays last.
fn teardown_on_exit(handle: &tauri::AppHandle) {
    diagnostics::clear_recovered_on_exit();
    diagnostics::flush_logs();
    dictation_key::shutdown();
    assistant_presence::shutdown(handle);
    conversation_tools_bridge::stop_desktop_relay();
    conversation_tools_bridge::shutdown_ssh_executions();
    if handle
        .try_state::<desktop_control_window::State>()
        .is_some()
    {
        desktop_control_window::shutdown(handle);
    }
    ssh_window_lifecycle::shutdown();
    if let Some(state) = handle.try_state::<keep_awake::KeepAwakeState>() {
        state.shutdown();
    }
    ssh_sftp::shutdown();
    handle
        .state::<ssh_http_proxy_credentials::HttpProxyCredentials>()
        .shutdown();
    handle
        .state::<std::sync::Arc<ssh_execution::SshExecutions>>()
        .shutdown();
    handle
        .state::<ssh_forward::SshForwards>()
        .kill_all_within(ssh_forward::EXIT_REAP_BUDGET);
    handle
        .state::<ssh_agent_forwarding::AgentForwardingReviews>()
        .kill_all();
    handle.state::<remote::RemoteConnections>().shutdown();
}

/// Kills every terminal child. Blocks on taskkill, so callers
/// either run it off the event loop or accept the wait (exit).
fn reap_harness_children(handle: &tauri::AppHandle) {
    if let Some(host) = handle.try_state::<pty::PtyHost>() {
        host.kill_all();
    }
}

/// Runs `work` on a background thread that `PtyHost::join_reapers` waits for
/// at exit, so its kills land before the process ends.
pub(crate) fn spawn_tracked_reap(
    handle: &tauri::AppHandle,
    work: impl FnOnce(&tauri::AppHandle) + Send + 'static,
) {
    let app = handle.clone();
    let reaper = std::thread::spawn(move || work(&app));
    match handle.try_state::<pty::PtyHost>() {
        Some(host) => host.track_reaper(reaper),
        None => drop(reaper),
    }
}

/// Exit must reap children before the process ends: kills every harness and
/// terminal child, then joins the background reapers. `window::exit_shutdown`
/// runs it under the exit deadline, so a wedged taskkill cannot hang quit.
fn finish_reaping_on_exit(handle: &tauri::AppHandle) {
    reap_harness_children(handle);
    if let Some(host) = handle.try_state::<pty::PtyHost>() {
        host.join_reapers();
    }
}

#[cfg(all(debug_assertions, target_os = "macos"))]
pub fn ensure_macos_dev_bundle() {
    macos::ensure_dev_bundle();
}

#[cfg(any(target_os = "linux", test))]
#[path = "voice/media_origin.rs"]
mod voice_media_origin;

#[path = "voice/system_speech.rs"]
mod voice_system_speech;

#[path = "voice/dictation_key.rs"]
mod dictation_key;

#[cfg(test)]
mod tests {
    use super::{should_request_quit, webview_debug_args, WEBVIEW_DEFAULT_ARGS};

    #[test]
    fn webview_debug_port_is_opt_in_and_keeps_default_arguments() {
        assert_eq!(webview_debug_args(None), None);
        assert_eq!(webview_debug_args(Some("")), None);
        assert_eq!(webview_debug_args(Some("abc")), None);
        assert_eq!(webview_debug_args(Some("80")), None);
        let args = webview_debug_args(Some(" 9222 ")).unwrap();
        assert!(args.starts_with(WEBVIEW_DEFAULT_ARGS));
        assert!(args.ends_with(" --remote-debugging-port=9222"));
    }

    #[test]
    fn explicit_exit_requests_quit() {
        assert!(should_request_quit(Some(0)));
    }

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    #[test]
    fn last_window_close_requests_quit_without_dock() {
        assert!(should_request_quit(None));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn last_window_close_stays_alive_with_dock() {
        assert!(!should_request_quit(None));
    }
}
