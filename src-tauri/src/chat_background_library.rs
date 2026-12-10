//! Library of every chat background image the owner applied (added, dropped or AI-drawn), kept
//! under `backgrounds/library/` so an image can be picked again and saved themes can refer to it.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::chat_background::{
    backgrounds_dir, read_background_bytes, store_background_bytes, validate_background_bytes,
    validate_background_file,
};
use crate::file_access::durable_write;
use crate::fs::expand_home;

/// Most images the library keeps; older unprotected ones are evicted past it.
const MAX_LIBRARY_IMAGES: usize = 60;
/// Byte budget of the library (each image is at most 25 MB).
const MAX_LIBRARY_BYTES: u64 = 400 * 1024 * 1024;
const ID_HEX_LEN: usize = 24;
const MAX_PROMPT_CHARS: usize = 400;
const MAX_IMPORTED_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_IMPORTED_BASE64_BYTES: usize = MAX_IMPORTED_IMAGE_BYTES.div_ceil(3) * 4;
const IMPORT_SIZE_ERROR: &str = "Background image exceeds the 8 MiB limit";
static LIBRARY_WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundLibraryImage {
    pub id: String,
    pub path: String,
    pub created_ms: u64,
    pub bytes: u64,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// `generated` for AI-drawn images, `added` for anything the owner picked or dropped.
    pub source: String,
    pub prompt: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct Sidecar {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    source: Option<String>,
    prompt: Option<String>,
    created_ms: Option<u64>,
}

/// An entry the eviction rule looks at.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Candidate {
    id: String,
    created_ms: u64,
    bytes: u64,
}

fn library_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = backgrounds_dir(app)?.join("library");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn is_valid_id(id: &str) -> bool {
    id.len() == ID_HEX_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn content_id(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut id = String::with_capacity(ID_HEX_LEN);
    for byte in digest.iter().take(ID_HEX_LEN / 2) {
        id.push_str(&format!("{byte:02x}"));
    }
    id
}

fn normalize_source(source: &str) -> &'static str {
    if source == "generated" {
        "generated"
    } else {
        "added"
    }
}

fn decode_library_image(
    bytes_base64: &str,
    content_type: &str,
) -> Result<(Vec<u8>, &'static str), String> {
    if bytes_base64.len() > MAX_IMPORTED_BASE64_BYTES {
        return Err(IMPORT_SIZE_ERROR.into());
    }
    let ext = match content_type {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => return Err("Unsupported background image type. Use PNG, JPEG or WebP.".into()),
    };
    let bytes = STANDARD
        .decode(bytes_base64)
        .map_err(|_| "Invalid background image base64".to_string())?;
    if bytes.len() > MAX_IMPORTED_IMAGE_BYTES {
        return Err(IMPORT_SIZE_ERROR.into());
    }
    validate_background_bytes(&bytes, ext)?;
    Ok((bytes, ext))
}

fn normalize_prompt(prompt: Option<String>) -> Option<String> {
    let text = prompt?.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        None
    } else {
        Some(text.chars().take(MAX_PROMPT_CHARS).collect())
    }
}

fn sidecar_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

fn read_sidecar(dir: &Path, id: &str) -> Sidecar {
    std::fs::read(sidecar_path(dir, id))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn millis_since_epoch(time: std::time::SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis() as u64)
}

/// Image files in the library, newest first. Files that are not `<id>.<ext>` are ignored.
fn read_library(dir: &Path) -> Result<Vec<BackgroundLibraryImage>, String> {
    let mut images = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let (Some(stem), Some(ext)) = (
            path.file_stem().and_then(|v| v.to_str()),
            path.extension().and_then(|v| v.to_str()),
        ) else {
            continue;
        };
        if !is_valid_id(stem) || ext == "json" {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let sidecar = read_sidecar(dir, stem);
        let modified = meta.modified().map_or(0, millis_since_epoch);
        images.push(BackgroundLibraryImage {
            id: stem.to_string(),
            path: path.to_string_lossy().into_owned(),
            created_ms: sidecar.created_ms.unwrap_or(modified),
            bytes: meta.len(),
            size: meta.len(),
            kind: matches!(ext, "png" | "jpg" | "jpeg" | "gif" | "webp").then_some("image"),
            name: sidecar.name,
            source: normalize_source(sidecar.source.as_deref().unwrap_or("added")).to_string(),
            prompt: sidecar.prompt,
        });
    }
    images.sort_by(|a, b| {
        b.created_ms
            .cmp(&a.created_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(images)
}

/// Ids to delete so the library fits the count and byte caps: oldest first, never a protected id
/// (referenced by a saved theme, or the image just added). Protected images may exceed the caps.
fn eviction_victims(
    entries: &[Candidate],
    protected: &HashSet<String>,
    max_count: usize,
    max_bytes: u64,
) -> Vec<String> {
    let mut count = entries.len();
    let mut bytes: u64 = entries.iter().map(|entry| entry.bytes).sum();
    let mut oldest: Vec<&Candidate> = entries.iter().collect();
    oldest.sort_by(|a, b| {
        a.created_ms
            .cmp(&b.created_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    let mut victims = Vec::new();
    for entry in oldest {
        if count <= max_count && bytes <= max_bytes {
            break;
        }
        if protected.contains(&entry.id) {
            continue;
        }
        count -= 1;
        bytes -= entry.bytes;
        victims.push(entry.id.clone());
    }
    victims
}

fn remove_image(dir: &Path, image: &BackgroundLibraryImage) -> Result<(), String> {
    for path in [PathBuf::from(&image.path), sidecar_path(dir, &image.id)] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

fn add_sync(
    app: &AppHandle,
    source_path: &str,
    source: &str,
    prompt: Option<String>,
    protected_ids: Vec<String>,
) -> Result<BackgroundLibraryImage, String> {
    let source_file = expand_home(source_path);
    let ext = validate_background_file(&source_file)?;
    let bytes = read_background_bytes(&source_file, &ext)?;
    add_library_bytes(
        &library_dir(app)?,
        &bytes,
        &ext,
        Sidecar {
            source: Some(source.to_string()),
            prompt,
            ..Sidecar::default()
        },
        Some(protected_ids),
        || Ok(()),
    )
}

fn add_library_bytes(
    dir: &Path,
    bytes: &[u8],
    ext: &str,
    mut sidecar: Sidecar,
    protected_ids: Option<Vec<String>>,
    store_asset: impl FnOnce() -> Result<(), String>,
) -> Result<BackgroundLibraryImage, String> {
    let _guard = LIBRARY_WRITE_LOCK.lock().map_err(|e| e.to_string())?;
    let id = content_id(bytes);
    let existing = read_library(dir)?;
    if let Some(found) = existing.iter().find(|image| image.id == id) {
        return Ok(found.clone());
    }
    // Byte imports have no saved-theme protection list. Preserve existing entries at capacity.
    if protected_ids.is_none()
        && (existing.len() >= MAX_LIBRARY_IMAGES
            || existing.iter().map(|image| image.bytes).sum::<u64>() + bytes.len() as u64
                > MAX_LIBRARY_BYTES)
    {
        return Err("Background library is full".into());
    }
    store_asset()?;
    sidecar.source = Some(normalize_source(sidecar.source.as_deref().unwrap_or("added")).into());
    sidecar.prompt = normalize_prompt(sidecar.prompt);
    sidecar.created_ms = Some(millis_since_epoch(std::time::SystemTime::now()));
    let json = serde_json::to_vec(&sidecar).map_err(|e| e.to_string())?;
    durable_write(&sidecar_path(dir, &id), &json)?;
    durable_write(&dir.join(format!("{id}.{ext}")), bytes)?;

    let mut all = read_library(dir)?;
    if let Some(protected_ids) = protected_ids {
        let candidates: Vec<Candidate> = all
            .iter()
            .map(|image| Candidate {
                id: image.id.clone(),
                created_ms: image.created_ms,
                bytes: image.bytes,
            })
            .collect();
        let mut protected: HashSet<String> = protected_ids.into_iter().collect();
        protected.insert(id.clone());
        let victims: HashSet<String> = eviction_victims(
            &candidates,
            &protected,
            MAX_LIBRARY_IMAGES,
            MAX_LIBRARY_BYTES,
        )
        .into_iter()
        .collect();
        for image in all.iter().filter(|image| victims.contains(&image.id)) {
            remove_image(dir, image)?;
        }
        all.retain(|image| !victims.contains(&image.id));
    }
    all.into_iter()
        .find(|image| image.id == id)
        .ok_or_else(|| "Could not store the image.".to_string())
}

#[tauri::command]
pub async fn list_background_library(
    app: AppHandle,
) -> Result<Vec<BackgroundLibraryImage>, String> {
    tauri::async_runtime::spawn_blocking(move || read_library(&library_dir(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

/// Copies a validated image into the library (same id for the same bytes). `protected_ids` are the
/// images saved themes use; eviction past the caps never removes them.
#[tauri::command]
pub async fn add_background_library_image(
    app: AppHandle,
    source_path: String,
    source: String,
    prompt: Option<String>,
    protected_ids: Vec<String>,
) -> Result<BackgroundLibraryImage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        add_sync(&app, &source_path, &source, prompt, protected_ids)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn add_background_library_image_bytes(
    app: AppHandle,
    bytes_base64: String,
    content_type: String,
    name: Option<String>,
    prompt: Option<String>,
    source: Option<String>,
) -> Result<BackgroundLibraryImage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, ext) = decode_library_image(&bytes_base64, &content_type)?;
        drop(bytes_base64);
        add_library_bytes(
            &library_dir(&app)?,
            &bytes,
            ext,
            Sidecar {
                name,
                source,
                prompt,
                ..Sidecar::default()
            },
            None,
            || store_background_bytes(&app, &bytes, ext).map(|_| ()),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_background_library_image(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !is_valid_id(&id) {
            return Err("Invalid image id".to_string());
        }
        let _guard = LIBRARY_WRITE_LOCK.lock().map_err(|e| e.to_string())?;
        let dir = library_dir(&app)?;
        match read_library(&dir)?.iter().find(|image| image.id == id) {
            Some(image) => remove_image(&dir, image),
            None => Ok(()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
    const JPEG: &[u8] = b"\xff\xd8\xff";
    const WEBP: &[u8] = b"RIFF\x04\0\0\0WEBP";

    #[test]
    fn raster_import_checks_the_type_and_records_the_extension_and_size() {
        let dir = tempfile::tempdir().unwrap();
        let pixel = image::DynamicImage::new_rgb8(1, 1);
        for (content_type, format, extension) in [
            ("image/png", image::ImageFormat::Png, "png"),
            ("image/jpeg", image::ImageFormat::Jpeg, "jpg"),
            ("image/webp", image::ImageFormat::WebP, "webp"),
        ] {
            let mut encoded = std::io::Cursor::new(Vec::new());
            pixel.write_to(&mut encoded, format).unwrap();
            let raster = encoded.into_inner();
            let (bytes, ext) =
                decode_library_image(&STANDARD.encode(&raster), content_type).unwrap();
            assert_eq!(bytes, raster);
            assert_eq!(ext, extension);
            let image =
                add_library_bytes(dir.path(), &bytes, ext, Sidecar::default(), None, || Ok(()))
                    .unwrap();
            assert_eq!(Path::new(&image.path).extension().unwrap(), extension);
            assert_eq!(image.size, raster.len() as u64);
            assert_eq!(image.bytes, image.size);
            assert_eq!(image.kind, Some("image"));
        }
    }

    #[test]
    fn raster_import_rejects_mismatched_unsupported_and_non_image_bytes() {
        for (content_type, bytes) in [
            ("image/png", JPEG),
            ("image/jpeg", WEBP),
            ("image/webp", PNG),
            ("image/png", b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"),
            ("image/png", b"<!doctype html><html>"),
            ("image/png", b"GIF89a"),
            ("image/png", b"\0\0\0\x18ftypmp42"),
        ] {
            assert_eq!(
                decode_library_image(&STANDARD.encode(bytes), content_type).unwrap_err(),
                "Background content does not match its file type"
            );
        }
        for content_type in ["image/svg+xml", "text/html", "image/gif", "video/mp4"] {
            assert!(decode_library_image(&STANDARD.encode(PNG), content_type)
                .unwrap_err()
                .contains("Unsupported background image type"));
        }
        assert_eq!(
            decode_library_image("%%%=", "image/png").unwrap_err(),
            "Invalid background image base64"
        );
    }

    #[test]
    fn raster_import_checks_encoded_and_decoded_size_limits() {
        let mut bytes = vec![0; MAX_IMPORTED_IMAGE_BYTES];
        bytes[..PNG.len()].copy_from_slice(PNG);
        let (decoded, _) = decode_library_image(&STANDARD.encode(&bytes), "image/png").unwrap();
        assert_eq!(decoded.len(), MAX_IMPORTED_IMAGE_BYTES);

        bytes.push(0);
        let encoded = STANDARD.encode(bytes);
        assert_eq!(encoded.len(), MAX_IMPORTED_BASE64_BYTES);
        assert_eq!(
            decode_library_image(&encoded, "image/png").unwrap_err(),
            IMPORT_SIZE_ERROR
        );
        assert_eq!(
            decode_library_image(&"%".repeat(MAX_IMPORTED_BASE64_BYTES + 1), "image/png")
                .unwrap_err(),
            IMPORT_SIZE_ERROR
        );
    }

    #[test]
    fn identical_imports_reuse_the_library_entry_and_its_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let metadata = Sidecar {
            name: Some("Lake".into()),
            prompt: Some("A  quiet lake".into()),
            source: Some("generated".into()),
            ..Sidecar::default()
        };
        // File and byte imports share the same dedupe, including for the two JPEG extensions.
        let first =
            add_library_bytes(dir.path(), JPEG, "jpeg", metadata, Some(vec![]), || Ok(())).unwrap();
        let (bytes, ext) = decode_library_image(&STANDARD.encode(JPEG), "image/jpeg").unwrap();
        let second = add_library_bytes(dir.path(), &bytes, ext, Sidecar::default(), None, || {
            panic!("duplicate images must reuse existing storage")
        })
        .unwrap();
        assert_eq!(first, second);
        assert_eq!(second.name.as_deref(), Some("Lake"));
        assert_eq!(second.prompt.as_deref(), Some("A quiet lake"));
        assert_eq!(second.source, "generated");
        assert_eq!(read_library(dir.path()).unwrap(), vec![first]);
    }

    #[test]
    fn import_without_saved_theme_ids_leaves_a_full_library_intact() {
        let dir = tempfile::tempdir().unwrap();
        for index in 0..MAX_LIBRARY_IMAGES {
            std::fs::write(dir.path().join(format!("{index:024x}.png")), PNG).unwrap();
        }
        let existing = read_library(dir.path()).unwrap();
        let error = add_library_bytes(dir.path(), JPEG, "jpg", Sidecar::default(), None, || {
            panic!("a full library must reject the import before storing any bytes")
        })
        .unwrap_err();
        assert_eq!(error, "Background library is full");
        assert_eq!(read_library(dir.path()).unwrap(), existing);
    }

    fn entry(id: &str, created_ms: u64, bytes: u64) -> Candidate {
        Candidate {
            id: id.into(),
            created_ms,
            bytes,
        }
    }

    #[test]
    fn same_bytes_share_an_id_and_different_bytes_do_not() {
        assert_eq!(content_id(b"abc"), content_id(b"abc"));
        assert_ne!(content_id(b"abc"), content_id(b"abd"));
        assert!(is_valid_id(&content_id(b"abc")));
    }

    #[test]
    fn ids_reject_paths_and_wrong_lengths() {
        assert!(!is_valid_id("../../etc/passwd"));
        assert!(!is_valid_id("abc"));
        assert!(!is_valid_id(&"G".repeat(ID_HEX_LEN)));
    }

    #[test]
    fn evicts_oldest_first_down_to_the_count_cap() {
        let entries = [entry("c", 3, 1), entry("a", 1, 1), entry("b", 2, 1)];
        let victims = eviction_victims(&entries, &HashSet::new(), 2, u64::MAX);
        assert_eq!(victims, vec!["a".to_string()]);
    }

    #[test]
    fn evicts_until_the_byte_budget_fits() {
        let entries = [entry("a", 1, 40), entry("b", 2, 40), entry("c", 3, 40)];
        let victims = eviction_victims(&entries, &HashSet::new(), 10, 70);
        assert_eq!(victims, vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn never_evicts_protected_images_even_over_the_cap() {
        let entries = [entry("a", 1, 1), entry("b", 2, 1), entry("c", 3, 1)];
        let protected: HashSet<String> = ["a".to_string(), "b".to_string()].into();
        let victims = eviction_victims(&entries, &protected, 1, u64::MAX);
        assert_eq!(victims, vec!["c".to_string()]);
        let all: HashSet<String> = ["a", "b", "c"].map(String::from).into();
        assert!(eviction_victims(&entries, &all, 1, u64::MAX).is_empty());
    }

    #[test]
    fn keeps_everything_under_the_caps() {
        let entries = [entry("a", 1, 1), entry("b", 2, 1)];
        assert!(eviction_victims(&entries, &HashSet::new(), 2, 10).is_empty());
    }

    #[test]
    fn prompts_are_collapsed_and_capped() {
        assert_eq!(
            normalize_prompt(Some("  a   b \n c ".into())).as_deref(),
            Some("a b c")
        );
        assert_eq!(normalize_prompt(Some("   ".into())), None);
        let long = normalize_prompt(Some("x".repeat(MAX_PROMPT_CHARS + 50))).unwrap();
        assert_eq!(long.chars().count(), MAX_PROMPT_CHARS);
    }

    #[test]
    fn unknown_sources_count_as_added() {
        assert_eq!(normalize_source("generated"), "generated");
        assert_eq!(normalize_source("anything"), "added");
    }
}
