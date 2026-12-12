//! Developer-only desktop for synthetic workspaces. Keep all production plugins,
//! commands, Host startup, credential discovery and tray hooks out of this process.
use tauri::{Context, Wry};

const ORIGIN: &str = "http://127.0.0.1:4398";

fn selected(argument: Option<&str>, stem: Option<&str>) -> bool {
    argument == Some("--demo") || stem == Some("bycoda-demo")
}

pub(super) fn requested() -> bool {
    // The studio copy must stay offline even if opened directly from Explorer.
    let executable = std::env::current_exe().ok();
    selected(
        std::env::args_os()
            .nth(1)
            .as_deref()
            .and_then(|s| s.to_str()),
        executable
            .as_deref()
            .and_then(|path| path.file_stem())
            .and_then(|s| s.to_str()),
    )
}

pub(super) fn run(mut context: Context<Wry>) {
    let config = context.config_mut();
    config.identifier = "com.bycoda.desktop.dev.promo".into();
    config.build.dev_url = Some(ORIGIN.parse().unwrap());
    config.app.security.asset_protocol.enable = false;
    config.app.security.capabilities.clear();
    config.app.windows.retain(|window| window.label == "main");
    let window = config.app.windows.first_mut().expect("main window");
    window.title = "bycoda · Demo".into();
    window.width = 1440.0;
    window.height = 900.0;
    window.center = true;
    tauri::Builder::default()
        .on_page_load(|window, payload| {
            if payload.url().origin().ascii_serialization() != ORIGIN {
                let _ = window.close();
            }
        })
        .run(context)
        .expect("could not launch bycoda demo");
}

#[cfg(test)]
mod tests {
    use super::selected;

    #[test]
    fn demo_is_opt_in_except_for_the_dedicated_copy() {
        assert!(selected(Some("--demo"), Some("bycoda")));
        assert!(selected(None, Some("bycoda-demo")));
        assert!(!selected(None, Some("bycoda")));
        assert!(!selected(Some("--demonstration"), None));
    }
}
