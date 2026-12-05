//! Font families installed on this computer, for the Appearance font pickers. The app bundles no
//! fonts: a chosen family renders from the system's copy, and "System" keeps the platform default.

/// Sorted, de-duplicated family names. Linux has no native list yet and returns none, so its
/// pickers offer the system default and a typed font name.
#[tauri::command]
pub fn system_fonts_list() -> Result<Vec<String>, String> {
    let families = platform_families()?;
    Ok(clean_families(families))
}

fn clean_families(families: Vec<String>) -> Vec<String> {
    let mut families: Vec<String> = families
        .into_iter()
        .map(|family| family.trim().to_owned())
        // Dot-prefixed macOS UI faces and "@" vertical Windows faces do not render as CSS families.
        .filter(|family| !family.is_empty() && !family.starts_with('.') && !family.starts_with('@'))
        .collect();
    families.sort_by_key(|family| family.to_lowercase());
    families.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    families
}

#[cfg(windows)]
fn platform_families() -> Result<Vec<String>, String> {
    use windows::core::{w, BOOL};
    use windows::Win32::Graphics::DirectWrite::{
        DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection, DWRITE_FACTORY_TYPE_SHARED,
    };
    // SAFETY: DirectWrite calls on interfaces this function owns; buffers are sized from the API.
    unsafe {
        let factory: IDWriteFactory =
            DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED).map_err(|error| error.to_string())?;
        let mut collection: Option<IDWriteFontCollection> = None;
        factory
            .GetSystemFontCollection(&mut collection, false)
            .map_err(|error| error.to_string())?;
        let collection = collection.ok_or("The system font collection is unavailable.")?;
        let mut families = Vec::new();
        for index in 0..collection.GetFontFamilyCount() {
            let Ok(names) = collection
                .GetFontFamily(index)
                .and_then(|family| family.GetFamilyNames())
            else {
                continue;
            };
            let mut name_index = 0u32;
            let mut exists = BOOL(0);
            if names
                .FindLocaleName(w!("en-us"), &mut name_index, &mut exists)
                .is_err()
                || !exists.as_bool()
            {
                name_index = 0;
            }
            let Ok(length) = names.GetStringLength(name_index) else {
                continue;
            };
            let mut buffer = vec![0u16; length as usize + 1];
            if names.GetString(name_index, &mut buffer).is_ok() {
                families.push(String::from_utf16_lossy(&buffer[..length as usize]));
            }
        }
        Ok(families)
    }
}

/// Synchronous Tauri commands run on the main thread, which NSFontManager requires.
#[cfg(target_os = "macos")]
fn platform_families() -> Result<Vec<String>, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSFontManager;
    let mtm = MainThreadMarker::new().ok_or("Font listing must run on the main thread.")?;
    let manager = NSFontManager::sharedFontManager(mtm);
    Ok(manager
        .availableFontFamilies()
        .iter()
        .map(|family| family.to_string())
        .collect())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_families() -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_families_sorts_dedupes_and_drops_hidden_faces() {
        let families = vec![
            "Segoe UI".to_owned(),
            ".SF NS".to_owned(),
            "@MS Gothic".to_owned(),
            " arial ".to_owned(),
            "Arial".to_owned(),
            String::new(),
            "Consolas".to_owned(),
        ];
        assert_eq!(
            clean_families(families),
            vec!["arial", "Consolas", "Segoe UI"]
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_lists_installed_families() {
        let families = system_fonts_list().expect("DirectWrite lists fonts");
        assert!(families.iter().any(|family| family == "Segoe UI"));
    }
}
