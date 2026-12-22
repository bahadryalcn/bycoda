#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "macos")]
    if let Some(code) = bycoda_lib::host_service_launcher() {
        std::process::exit(code);
    }
    if let Some(code) = bycoda_lib::maybe_run_mcp_config_helper() {
        std::process::exit(code);
    }
    if let Some(code) = bycoda_lib::ssh_http_proxy::maybe_run() {
        std::process::exit(code);
    }
    if let Some(code) = bycoda_lib::ssh_askpass::maybe_run() {
        std::process::exit(code);
    }
    if std::env::args().nth(1).as_deref() == Some("control") {
        std::process::exit(bycoda_lib::control_cli::run(
            std::env::args().skip(2).collect(),
        ));
    }
    if std::env::args().nth(1).as_deref() == Some("app") {
        std::process::exit(bycoda_lib::control_cli::run_app(
            std::env::args().skip(2).collect(),
        ));
    }
    #[cfg(all(debug_assertions, target_os = "macos"))]
    bycoda_lib::ensure_macos_dev_bundle();
    bycoda_lib::run()
}
