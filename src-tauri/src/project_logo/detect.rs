//! Discovers a logo shipped by a local project (manifests, HTML head links, or
//! conventional icon directories) so the rail can display it when the user has
//! not chosen a custom logo or mascot. The winning image is validated and copied
//! into the app's logo directory, which is the only place the webview may load
//! images from.

use std::{
    cmp::Reverse,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde_json::Value;
use tauri::AppHandle;

use super::{logo_stem, project_logos_dir, validate_logo_bytes, MAX_LOGO_BYTES};
use crate::file_access::durable_write;
use crate::fs::expand_home;

static STORE_LOCK: Mutex<()> = Mutex::new(());

const SOURCE_MAX_BYTES: u64 = 256 * 1024;
const SUPPORTED_EXTS: [&str; 6] = ["svg", "png", "webp", "jpg", "jpeg", "ico"];

/// Web app manifests that may declare `icons: [{ src, sizes, purpose }]`.
const WEB_MANIFESTS: [&str; 6] = [
    "manifest.webmanifest",
    "site.webmanifest",
    "manifest.json",
    "public/manifest.webmanifest",
    "public/site.webmanifest",
    "public/manifest.json",
];

/// Entry documents and framework roots that may declare `<link rel="icon">` or
/// route-head icon objects.
const DOCUMENT_HEADS: [&str; 9] = [
    "index.html",
    "public/index.html",
    "src/index.html",
    "src/app.html",
    "src/layouts/Layout.astro",
    "app/root.tsx",
    "src/root.tsx",
    "app/routes/__root.tsx",
    "src/routes/__root.tsx",
];

/// Directories scanned as a fallback when no manifest or document declares an
/// icon, paired with a priority tier (lower is preferred).
const ICON_DIRECTORIES: [(&str, u8); 12] = [
    ("", 0),
    ("public", 0),
    ("assets", 0),
    ("assets/images", 0),
    ("static", 1),
    ("app", 1),
    ("src", 1),
    ("src/app", 1),
    ("src/assets", 1),
    ("src-tauri/icons", 2),
    ("build", 2),
    ("resources", 2),
];

/// Candidate logo reference with a quality score (higher wins).
#[derive(Debug, Clone, PartialEq, Eq)]
struct RankedCandidate {
    score: u32,
    path: PathBuf,
}

fn detected_stem(project: &str) -> String {
    format!("auto-{}", logo_stem(project))
}

fn read_limited(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > limit {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

fn image_ext(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    SUPPORTED_EXTS.contains(&ext.as_str()).then_some(ext)
}

fn format_quality(ext: &str) -> u32 {
    match ext {
        "svg" => 400,
        "png" => 300,
        "webp" => 280,
        "jpg" | "jpeg" => 200,
        "ico" => 100,
        _ => 0,
    }
}

/// Extracts a square dimension hint such as `128` from `128x128` or `icon-192x192`.
fn size_hint_bonus(text: &str) -> u32 {
    let lower = text.to_ascii_lowercase();
    if lower.contains("any") {
        return 60;
    }
    let mut best_dim = 0u32;
    for token in lower.split(|ch: char| !ch.is_ascii_alphanumeric()) {
        if let Some((w, h)) = token.split_once('x') {
            if let (Ok(w), Ok(h)) = (w.parse::<u32>(), h.parse::<u32>()) {
                if w > 0 && h > 0 {
                    best_dim = best_dim.max(w.min(h));
                }
            }
        }
    }
    match best_dim {
        0 => 20,
        1..=31 => 5,
        32..=63 => 25,
        64..=256 => 50,
        _ => 45,
    }
}

/// Joins a project-relative path, refusing anything that escapes `root`.
fn within_root(root: &Path, relative: &str) -> Option<PathBuf> {
    let relative = relative.trim_start_matches(['/', '\\']);
    if relative.is_empty() || relative.split(['/', '\\']).any(|part| part == "..") {
        return None;
    }
    let joined = root.join(relative);
    let resolved = joined.canonicalize().ok()?;
    resolved.starts_with(root).then_some(resolved)
}

fn is_remote_href(href: &str) -> bool {
    let trimmed = href.trim();
    trimmed.is_empty()
        || trimmed.contains("://")
        || trimmed.starts_with("data:")
        || trimmed.starts_with("//")
}

/// Resolves a local `href` or manifest icon path against `base_dir` and common
/// static asset roots while enforcing `within_root`.
fn resolve_asset_paths(root: &Path, base_dir: &str, raw_href: &str) -> Vec<PathBuf> {
    if is_remote_href(raw_href) {
        return Vec::new();
    }
    let clean = raw_href
        .trim()
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .trim_start_matches("./");
    if clean.is_empty() {
        return Vec::new();
    }

    let mut attempts = Vec::new();
    if let Some(rooted) = clean.strip_prefix('/') {
        attempts.push(format!("public/{rooted}"));
        attempts.push(format!("static/{rooted}"));
        attempts.push(rooted.to_string());
    } else {
        if !base_dir.is_empty() {
            attempts.push(format!("{base_dir}/{clean}"));
        }
        attempts.push(clean.to_string());
        attempts.push(format!("public/{clean}"));
        attempts.push(format!("static/{clean}"));
    }

    let mut resolved = Vec::new();
    for relative in attempts {
        if let Some(path) = within_root(root, &relative) {
            if !resolved.contains(&path) {
                resolved.push(path);
            }
        }
    }
    resolved
}

fn push_candidate(out: &mut Vec<RankedCandidate>, path: PathBuf, base_score: u32) {
    let Some(ext) = image_ext(&path) else {
        return;
    };
    let name_bonus = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map_or(0, size_hint_bonus);
    let score = base_score + format_quality(&ext) + name_bonus;
    if let Some(existing) = out.iter_mut().find(|item| item.path == path) {
        existing.score = existing.score.max(score);
    } else {
        out.push(RankedCandidate { score, path });
    }
}

fn read_json_file(root: &Path, relative: &str) -> Option<Value> {
    let path = within_root(root, relative)?;
    let bytes = read_limited(&path, SOURCE_MAX_BYTES)?;
    serde_json::from_slice(&bytes).ok()
}

/// Resolves an extensionless icon prefix (such as electron-builder `build/icon`)
/// or an explicit icon file path.
fn push_manifest_icon_ref(
    root: &Path,
    base_dir: &str,
    raw_ref: &str,
    base_score: u32,
    out: &mut Vec<RankedCandidate>,
) {
    let direct = resolve_asset_paths(root, base_dir, raw_ref);
    if !direct.is_empty() {
        for path in direct {
            push_candidate(out, path, base_score);
        }
        return;
    }
    if Path::new(raw_ref).extension().is_none() {
        for ext in ["svg", "png", "webp", "ico"] {
            for path in resolve_asset_paths(root, base_dir, &format!("{raw_ref}.{ext}")) {
                push_candidate(out, path, base_score);
            }
        }
    }
}

/// Phase 1a: Desktop, mobile, extension, and web app manifests.
fn collect_manifest_candidates(root: &Path, out: &mut Vec<RankedCandidate>) {
    // package.json (`icon` for VS Code extensions / packages, `build.icon` for electron-builder)
    if let Some(pkg) = read_json_file(root, "package.json") {
        if let Some(icon) = pkg.get("icon").and_then(Value::as_str) {
            push_manifest_icon_ref(root, "", icon, 900, out);
        }
        if let Some(icon) = pkg
            .get("build")
            .and_then(|build| build.get("icon"))
            .and_then(Value::as_str)
        {
            push_manifest_icon_ref(root, "", icon, 880, out);
        }
    }

    // Expo / React Native (`app.json` -> `expo.icon`)
    if let Some(app_json) = read_json_file(root, "app.json") {
        if let Some(icon) = app_json
            .get("expo")
            .and_then(|expo| expo.get("icon"))
            .and_then(Value::as_str)
        {
            push_manifest_icon_ref(root, "", icon, 900, out);
        }
    }

    // Tauri (`src-tauri/tauri.conf.json` -> `bundle.icon`)
    if let Some(tauri_conf) = read_json_file(root, "src-tauri/tauri.conf.json") {
        if let Some(icons) = tauri_conf
            .get("bundle")
            .and_then(|bundle| bundle.get("icon"))
            .and_then(Value::as_array)
        {
            for icon in icons.iter().filter_map(Value::as_str) {
                push_manifest_icon_ref(root, "src-tauri", icon, 880, out);
            }
        }
    }

    // Web App Manifests (`icons[].src`)
    for manifest_rel in WEB_MANIFESTS {
        let Some(manifest) = read_json_file(root, manifest_rel) else {
            continue;
        };
        let base_dir = Path::new(manifest_rel)
            .parent()
            .and_then(Path::to_str)
            .unwrap_or("");
        let Some(icons) = manifest.get("icons").and_then(Value::as_array) else {
            continue;
        };
        for entry in icons {
            let Some(src) = entry.get("src").and_then(Value::as_str) else {
                continue;
            };
            let sizes_bonus = entry
                .get("sizes")
                .and_then(Value::as_str)
                .map_or(0, size_hint_bonus);
            let monochrome_penalty = entry
                .get("purpose")
                .and_then(Value::as_str)
                .is_some_and(|p| p.to_ascii_lowercase().contains("monochrome"));
            let base_score = if monochrome_penalty { 780 } else { 860 } + sizes_bonus;
            for path in resolve_asset_paths(root, base_dir, src) {
                push_candidate(out, path, base_score);
            }
        }
    }
}

fn attr_value<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(found) = lower[from..].find(name) {
        let start = from + found;
        from = start + name.len();
        let boundary = start == 0 || !lower.as_bytes()[start - 1].is_ascii_alphanumeric();
        let rest = lower[from..].trim_start();
        if !boundary || !(rest.starts_with('=') || rest.starts_with(':')) {
            continue;
        }
        let value = rest[1..].trim_start();
        let Some(quote) = value.chars().next().filter(|ch| *ch == '"' || *ch == '\'') else {
            continue;
        };
        let offset = tag.len() - value.len() + 1;
        let end = tag[offset..].find(quote)?;
        return Some(&tag[offset..offset + end]);
    }
    None
}

fn icon_rel_score(value: &str) -> Option<u32> {
    match value.trim().to_ascii_lowercase().as_str() {
        "icon" => Some(840),
        "shortcut icon" => Some(820),
        "apple-touch-icon" => Some(760),
        _ => None,
    }
}

/// Extracts all local icon `(href, rel_score)` declarations from an HTML
/// document or a route `head()` object.
fn extract_document_icons(source: &str) -> Vec<(String, u32)> {
    let mut icons = Vec::new();
    let lower = source.to_ascii_lowercase();
    let mut from = 0;
    while let Some(found) = lower[from..].find("<link") {
        let start = from + found;
        let end = lower[start..]
            .find('>')
            .map_or(source.len(), |end| start + end);
        let tag = &source[start..end];
        from = end;
        if let Some(rel_score) = attr_value(tag, "rel").and_then(icon_rel_score) {
            if let Some(href) = attr_value(tag, "href") {
                icons.push((href.to_string(), rel_score));
            }
        }
    }
    if icons.is_empty() {
        for run in source.split('}') {
            if let Some(rel_score) = attr_value(run, "rel").and_then(icon_rel_score) {
                if let Some(href) = attr_value(run, "href") {
                    icons.push((href.to_string(), rel_score));
                }
            }
        }
    }
    icons
}

/// Phase 1b: HTML and framework head `<link rel="icon">` declarations.
fn collect_document_candidates(root: &Path, out: &mut Vec<RankedCandidate>) {
    for relative in DOCUMENT_HEADS {
        let Some(doc_path) = within_root(root, relative) else {
            continue;
        };
        let Some(bytes) = read_limited(&doc_path, SOURCE_MAX_BYTES) else {
            continue;
        };
        let base_dir = Path::new(relative)
            .parent()
            .and_then(Path::to_str)
            .unwrap_or("");
        let source = String::from_utf8_lossy(&bytes);
        for (href, rel_score) in extract_document_icons(&source) {
            for path in resolve_asset_paths(root, base_dir, &href) {
                push_candidate(out, path, rel_score);
            }
        }
    }
}

/// Classifies a filename stem discovered during directory scanning.
fn stem_priority(dir: &str, stem: &str) -> Option<u32> {
    match stem.to_ascii_lowercase().as_str() {
        "logo" | "app-icon" => Some(120),
        "icon" => Some(115),
        "favicon" => Some(100),
        other if dir == "src-tauri/icons" && size_hint_bonus(other) >= 25 => Some(95),
        _ => None,
    }
}

/// Phase 2: Scans existing well-known icon directories and ranks matching files
/// by format quality, semantic stem, and directory tier.
fn collect_directory_candidates(root: &Path, out: &mut Vec<RankedCandidate>) {
    for (dir_rel, tier) in ICON_DIRECTORIES {
        let dir_path = if dir_rel.is_empty() {
            root.to_path_buf()
        } else {
            let Some(resolved) = within_root(root, dir_rel) else {
                continue;
            };
            resolved
        };
        let Ok(entries) = std::fs::read_dir(&dir_path) else {
            continue;
        };
        let tier_score = match tier {
            0 => 500,
            1 => 470,
            _ => 440,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let Some(stem_score) = stem_priority(dir_rel, stem) else {
                continue;
            };
            if image_ext(&path).is_none() {
                continue;
            }
            let Ok(resolved) = path.canonicalize() else {
                continue;
            };
            if resolved.starts_with(root) {
                push_candidate(out, resolved, tier_score + stem_score);
            }
        }
    }
}

fn first_valid_candidate(mut candidates: Vec<RankedCandidate>) -> Option<(Vec<u8>, String)> {
    candidates.sort_by(|a, b| {
        Reverse(a.score)
            .cmp(&Reverse(b.score))
            .then_with(|| a.path.cmp(&b.path))
    });
    candidates.into_iter().find_map(|candidate| {
        let ext = image_ext(&candidate.path)?;
        let bytes = read_limited(&candidate.path, MAX_LOGO_BYTES)?;
        validate_logo_bytes(&bytes, &ext).ok()?;
        Some((bytes, ext))
    })
}

/// Bytes and extension of the project's own logo, or `None` when it ships none.
fn find_project_logo(root: &Path) -> Option<(Vec<u8>, String)> {
    let mut declared = Vec::new();
    collect_manifest_candidates(root, &mut declared);
    collect_document_candidates(root, &mut declared);
    if let Some(found) = first_valid_candidate(declared) {
        return Some(found);
    }

    let mut discovered = Vec::new();
    collect_directory_candidates(root, &mut discovered);
    first_valid_candidate(discovered)
}

fn remove_detected_except(dir: &Path, stem: &str, keep: Option<&Path>) {
    let prefix = format!("{stem}.");
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        if name.to_str().is_some_and(|name| name.starts_with(&prefix)) && keep != Some(&path) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Copies the detected logo into `dir`, rewriting only when its bytes changed.
fn store_detected(dir: &Path, project: &str, root: &Path) -> Result<Option<String>, String> {
    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let stem = detected_stem(project);
    let Some((bytes, ext)) = find_project_logo(root) else {
        remove_detected_except(dir, &stem, None);
        return Ok(None);
    };
    let dest = dir.join(format!("{stem}.{ext}"));
    if std::fs::read(&dest).ok().as_deref() != Some(bytes.as_slice()) {
        durable_write(&dest, &bytes).map_err(|e| format!("{}: {e}", dest.display()))?;
    }
    remove_detected_except(dir, &stem, Some(&dest));
    Ok(Some(dest.to_string_lossy().into_owned()))
}

fn detect_project_logo_sync(app: &AppHandle, project: &str) -> Result<Option<String>, String> {
    let Ok(root) = expand_home(project).canonicalize() else {
        return Ok(None);
    };
    if !root.is_dir() {
        return Ok(None);
    }
    store_detected(&project_logos_dir(app)?, project, &root)
}

/// The app-local copy of the logo the project ships, or `None` to keep the mascot.
#[tauri::command]
pub async fn detect_project_logo(
    app: AppHandle,
    project: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || detect_project_logo_sync(&app, &project))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bycoda-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    fn png_bytes(width: u32, height: u32) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(width, height)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        buf.into_inner()
    }

    fn ico_bytes() -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(16, 16)
            .write_to(&mut buf, image::ImageFormat::Ico)
            .unwrap();
        buf.into_inner()
    }

    #[test]
    fn extracts_icon_links_from_html_and_route_heads() {
        assert_eq!(
            extract_document_icons(r#"<head><LINK href="/brand/mark.svg?v=2" rel="icon"></head>"#),
            vec![("/brand/mark.svg?v=2".to_string(), 840)]
        );
        assert_eq!(
            extract_document_icons(
                r#"<link rel="stylesheet" href="a.css"><link rel='shortcut icon' href='f.png'><link rel="apple-touch-icon" href="a.png">"#
            ),
            vec![("f.png".to_string(), 820), ("a.png".to_string(), 760)]
        );
        assert_eq!(
            extract_document_icons(
                r#"links: [{ rel: "stylesheet", href: css }, { rel: "icon", href: "/logo.png" }]"#
            ),
            vec![("/logo.png".to_string(), 840)]
        );
    }

    #[test]
    fn prefers_declared_manifest_and_svg_over_fallback_ico() {
        let root = temp_dir("logo-manifest");
        std::fs::create_dir_all(root.join("public/brand")).unwrap();
        std::fs::write(root.join("favicon.ico"), ico_bytes()).unwrap();
        std::fs::write(root.join("public/brand/mark.svg"), b"<svg><rect/></svg>").unwrap();
        std::fs::write(
            root.join("public/manifest.webmanifest"),
            r#"{"icons":[{"src":"/brand/mark.svg","sizes":"any"}]}"#,
        )
        .unwrap();

        let (bytes, ext) = find_project_logo(&root).unwrap();
        assert_eq!(ext, "svg");
        assert_eq!(bytes, b"<svg><rect/></svg>");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn discovers_desktop_and_mobile_manifest_icons() {
        // Tauri bundle icon prefers 128x128 PNG over 32x32 PNG and ICO.
        let tauri_root = temp_dir("logo-tauri");
        std::fs::create_dir_all(tauri_root.join("src-tauri/icons")).unwrap();
        let small = png_bytes(2, 2);
        let large = png_bytes(4, 4);
        std::fs::write(tauri_root.join("src-tauri/icons/32x32.png"), &small).unwrap();
        std::fs::write(tauri_root.join("src-tauri/icons/128x128.png"), &large).unwrap();
        std::fs::write(tauri_root.join("src-tauri/icons/icon.ico"), ico_bytes()).unwrap();
        std::fs::write(
            tauri_root.join("src-tauri/tauri.conf.json"),
            r#"{"bundle":{"icon":["icons/32x32.png","icons/128x128.png","icons/icon.ico"]}}"#,
        )
        .unwrap();
        let (bytes, ext) = find_project_logo(&tauri_root).unwrap();
        assert_eq!(ext, "png");
        assert_eq!(bytes, large);
        std::fs::remove_dir_all(tauri_root).unwrap();

        // Expo app.json icon
        let expo_root = temp_dir("logo-expo");
        std::fs::create_dir_all(expo_root.join("assets")).unwrap();
        std::fs::write(expo_root.join("assets/expo-icon.png"), &small).unwrap();
        std::fs::write(
            expo_root.join("app.json"),
            r#"{"expo":{"icon":"./assets/expo-icon.png"}}"#,
        )
        .unwrap();
        let (bytes, ext) = find_project_logo(&expo_root).unwrap();
        assert_eq!(ext, "png");
        assert_eq!(bytes, small);
        std::fs::remove_dir_all(expo_root).unwrap();

        // package.json extensionless build.icon
        let pkg_root = temp_dir("logo-pkg");
        std::fs::create_dir_all(pkg_root.join("build")).unwrap();
        std::fs::write(pkg_root.join("build/icon.svg"), b"<svg/>").unwrap();
        std::fs::write(
            pkg_root.join("package.json"),
            r#"{"build":{"icon":"build/icon"}}"#,
        )
        .unwrap();
        let (bytes, ext) = find_project_logo(&pkg_root).unwrap();
        assert_eq!(ext, "svg");
        assert_eq!(bytes, b"<svg/>");
        std::fs::remove_dir_all(pkg_root).unwrap();
    }

    #[test]
    fn ranks_directory_scan_by_quality_and_rejects_invalid_or_escaping_files() {
        let root = temp_dir("logo-root");
        std::fs::create_dir_all(root.join("public")).unwrap();
        // Invalid SVG is skipped; valid SVG in public/ beats root ICO.
        std::fs::write(root.join("favicon.svg"), b"not an svg").unwrap();
        std::fs::write(root.join("favicon.ico"), ico_bytes()).unwrap();
        std::fs::write(root.join("public/favicon.svg"), b"<svg/>").unwrap();
        let (bytes, ext) = find_project_logo(&root).unwrap();
        assert_eq!(
            (bytes.as_slice(), ext.as_str()),
            (b"<svg/>".as_slice(), "svg")
        );

        let html_root = temp_dir("logo-html");
        std::fs::create_dir_all(html_root.join("public/brand")).unwrap();
        std::fs::write(html_root.join("public/brand/mark.svg"), b"<svg></svg>").unwrap();
        std::fs::write(html_root.join("public/brand/legacy.ico"), ico_bytes()).unwrap();
        std::fs::write(
            html_root.join("index.html"),
            r#"<link rel="shortcut icon" href="/brand/legacy.ico"><link rel="icon" href="/brand/mark.svg">"#,
        )
        .unwrap();
        assert_eq!(find_project_logo(&html_root).unwrap().1, "svg");

        std::fs::write(
            html_root.join("index.html"),
            r#"<link rel="icon" href="../../x.svg">"#,
        )
        .unwrap();
        assert!(find_project_logo(&html_root).is_none());
        assert!(within_root(&html_root, "public/../../outside.svg").is_none());
        std::fs::remove_dir_all(root).unwrap();
        std::fs::remove_dir_all(html_root).unwrap();
    }

    #[test]
    fn stores_a_copy_and_drops_it_when_the_project_loses_its_logo() {
        let root = temp_dir("logo-project");
        let dir = temp_dir("logo-store");
        assert_eq!(store_detected(&dir, "p", &root).unwrap(), None);
        std::fs::write(root.join("favicon.svg"), b"<svg/>").unwrap();
        let saved = store_detected(&dir, "p", &root).unwrap().unwrap();
        assert_eq!(std::fs::read(&saved).unwrap(), b"<svg/>");
        // The user's own logo shares the directory under a different stem.
        assert!(!Path::new(&saved)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with(&format!("{}.", logo_stem("p"))));
        std::fs::remove_file(root.join("favicon.svg")).unwrap();
        assert_eq!(store_detected(&dir, "p", &root).unwrap(), None);
        assert!(!Path::new(&saved).exists());
        std::fs::remove_dir_all(root).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn concurrent_detections_publish_one_complete_logo_without_leftovers() {
        let root = temp_dir("logo-race-project");
        let dir = temp_dir("logo-race-store");
        let svg = format!("<svg>{}</svg>", "a".repeat(200_000));
        std::fs::write(root.join("favicon.svg"), svg.as_bytes()).unwrap();
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let (root, dir) = (root.clone(), dir.clone());
                std::thread::spawn(move || store_detected(&dir, "p", &root))
            })
            .collect();
        let mut published = std::collections::BTreeSet::new();
        for handle in handles {
            let saved = handle.join().unwrap().unwrap().unwrap();
            published.insert(saved);
        }
        assert_eq!(published.len(), 1);
        let saved = published.into_iter().next().unwrap();
        assert_eq!(std::fs::read(&saved).unwrap(), svg.as_bytes());
        let names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names.len(), 1, "{names:?}");
        std::fs::remove_dir_all(root).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
