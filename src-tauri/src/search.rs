pub mod replace;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::fs::{expand_home, list_project_files_with_completeness, MAX_TEXT_FILE_BYTES};

const MAX_MATCHES: usize = 500;
const MAX_FILE_BYTES: u64 = 512 * 1024;
// ponytail: 4 MiB holds 500 normal previews; raise only if match previews stop being bounded.
const MAX_GIT_GREP_BYTES: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    pub cwd: String,
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub regex: bool,
    pub include: Option<String>,
    pub exclude: Option<String>,
    #[serde(default)]
    pub search_id: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub path: String,
    pub relative: String,
    pub line: u32,
    pub column: u32,
    pub preview: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub matches: Vec<SearchMatch>,
    pub truncated: bool,
}

type SearchKey = (PathBuf, String);
static ACTIVE_SEARCHES: Mutex<Option<HashMap<SearchKey, Arc<AtomicBool>>>> = Mutex::new(None);

fn normalize_search_root(root: &Path) -> PathBuf {
    let resolved = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let normalized = crate::fs::path_to_js(&resolved);
    let trimmed = normalized.trim_end_matches('/');
    let key = if trimmed.is_empty() && normalized.starts_with('/') {
        "/"
    } else {
        trimmed
    };
    #[cfg(windows)]
    {
        PathBuf::from(key.to_lowercase())
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(key)
    }
}

fn search_key(root: &Path, search_id: &str) -> SearchKey {
    (normalize_search_root(root), search_id.to_string())
}

fn begin_search(root: &Path, search_id: &str) -> Arc<AtomicBool> {
    let token = Arc::new(AtomicBool::new(false));
    if let Ok(mut active) = ACTIVE_SEARCHES.lock() {
        let searches = active.get_or_insert_with(HashMap::new);
        if let Some(previous) = searches.insert(search_key(root, search_id), token.clone()) {
            previous.store(true, Ordering::Release);
        }
    }
    token
}

fn finish_search(root: &Path, search_id: &str, token: &Arc<AtomicBool>) {
    if let Ok(mut active) = ACTIVE_SEARCHES.lock() {
        if let Some(searches) = active.as_mut() {
            let key = search_key(root, search_id);
            if searches
                .get(&key)
                .is_some_and(|current| Arc::ptr_eq(current, token))
            {
                searches.remove(&key);
            }
        }
    }
}

fn cancel_search(root: &Path, search_id: &str) {
    if let Ok(mut active) = ACTIVE_SEARCHES.lock() {
        if let Some(searches) = active.as_mut() {
            if let Some(token) = searches.remove(&search_key(root, search_id)) {
                token.store(true, Ordering::Release);
            }
        }
    }
}

#[tauri::command]
pub fn cancel_project_search(cwd: String, search_id: String) {
    cancel_search(&expand_home(&cwd), &search_id);
}

#[tauri::command]
pub async fn search_project(
    app: tauri::AppHandle,
    window: tauri::Window,
    options: SearchOptions,
) -> Result<SearchResult, String> {
    let admission = crate::native_window_lifecycle::admit_window_buffers(&window)?;
    if options.query.trim().is_empty() {
        return admission.finish(Ok(SearchResult {
            matches: Vec::new(),
            truncated: false,
        }));
    }
    crate::native_window_lifecycle::run_admitted_blocking(admission, move || {
        search_project_authorized(&options, |requested, canonical| {
            crate::file_access::require(&app, requested, false)?;
            crate::file_access::require(&app, canonical, false)?;
            Ok(())
        })
    })
    .await
}

struct ActiveSearchGuard {
    root: PathBuf,
    search_id: String,
    token: Arc<AtomicBool>,
}

impl ActiveSearchGuard {
    fn register(root: PathBuf, search_id: String) -> Self {
        let token = begin_search(&root, &search_id);
        Self {
            root,
            search_id,
            token,
        }
    }
}

impl Drop for ActiveSearchGuard {
    fn drop(&mut self) {
        finish_search(&self.root, &self.search_id, &self.token);
    }
}

fn search_project_authorized(
    options: &SearchOptions,
    authorize: impl FnOnce(&Path, &Path) -> Result<(), String>,
) -> Result<SearchResult, String> {
    if options.query.trim().is_empty() {
        return Ok(SearchResult {
            matches: Vec::new(),
            truncated: false,
        });
    }
    let requested = expand_home(&options.cwd);
    let canonical = std::fs::canonicalize(&requested).map_err(|e| e.to_string())?;
    if !canonical.is_dir() {
        return Err(format!("{}: Not a directory", canonical.display()));
    }
    let active = ActiveSearchGuard::register(canonical.clone(), options.search_id.clone());
    authorize(&requested, &canonical)?;
    if active.token.load(Ordering::Acquire) {
        return Ok(SearchResult {
            matches: Vec::new(),
            truncated: false,
        });
    }
    search_project_sync_with_roots(&requested, &canonical, options, &active.token)
}

fn confined_file(canonical_root: &Path, candidate: &Path) -> Option<PathBuf> {
    let canonical = std::fs::canonicalize(candidate).ok()?;
    if !canonical.starts_with(canonical_root) {
        return None;
    }
    Some(canonical)
}

fn has_unsafe_pathspec(value: &Option<String>) -> bool {
    glob_tokens(value).iter().any(|token| {
        token.starts_with(':')
            || Path::new(token).components().any(|part| {
                !matches!(
                    part,
                    std::path::Component::Normal(_) | std::path::Component::CurDir
                )
            })
    })
}

#[cfg(test)]
fn search_project_sync(
    root: &Path,
    options: &SearchOptions,
    cancel: &AtomicBool,
) -> Result<SearchResult, String> {
    let canonical = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    search_project_sync_with_roots(root, &canonical, options, cancel)
}

fn search_project_sync_with_roots(
    display_root: &Path,
    canonical_root: &Path,
    options: &SearchOptions,
    cancel: &AtomicBool,
) -> Result<SearchResult, String> {
    let query = options.query.trim();
    if query.is_empty() || cancel.load(Ordering::Acquire) {
        return Ok(SearchResult {
            matches: Vec::new(),
            truncated: false,
        });
    }

    if let Some(result) = (!options.regex)
        .then(|| git_grep_with_roots(display_root, canonical_root, options, query, cancel))
        .flatten()
    {
        return Ok(result);
    }

    scan_files_with_roots(display_root, canonical_root, options, query, cancel)
}

/// UTF-8 locale for `git grep`. macOS always ships `en_US.UTF-8`; `C.UTF-8` is
/// the common choice elsewhere. An unknown locale makes libc fall back to C.
#[cfg(target_os = "macos")]
const GREP_UTF8_LOCALE: &str = "en_US.UTF-8";
#[cfg(not(target_os = "macos"))]
const GREP_UTF8_LOCALE: &str = "C.UTF-8";

#[cfg(test)]
fn git_grep(
    root: &Path,
    options: &SearchOptions,
    query: &str,
    cancel: &AtomicBool,
) -> Option<SearchResult> {
    let canonical = std::fs::canonicalize(root).ok()?;
    git_grep_with_roots(root, &canonical, options, query, cancel)
}

fn git_grep_with_roots(
    display_root: &Path,
    canonical_root: &Path,
    options: &SearchOptions,
    query: &str,
    cancel: &AtomicBool,
) -> Option<SearchResult> {
    git_grep_capped_with_roots(
        display_root,
        canonical_root,
        options,
        query,
        MAX_GIT_GREP_BYTES,
        cancel,
    )
}

#[cfg(test)]
fn git_grep_capped(
    root: &Path,
    options: &SearchOptions,
    query: &str,
    max_bytes: usize,
    cancel: &AtomicBool,
) -> Option<SearchResult> {
    let canonical = std::fs::canonicalize(root).ok()?;
    git_grep_capped_with_roots(root, &canonical, options, query, max_bytes, cancel)
}

fn git_grep_capped_with_roots(
    display_root: &Path,
    canonical_root: &Path,
    options: &SearchOptions,
    query: &str,
    max_bytes: usize,
    cancel: &AtomicBool,
) -> Option<SearchResult> {
    if has_unsafe_pathspec(&options.include) || has_unsafe_pathspec(&options.exclude) {
        return None;
    }
    let work_root = PathBuf::from(crate::fs::path_to_js(canonical_root));
    let mut args = vec![
        "grep".to_string(),
        "--untracked".to_string(),
        // Binary matches would print "Binary file ... matches" instead of a record.
        "-I".to_string(),
        "-z".to_string(),
        "-n".to_string(),
    ];
    if !options.case_sensitive {
        args.push("-i".to_string());
    }
    if options.whole_word {
        args.push("-w".to_string());
    }
    args.push(if options.regex { "-E" } else { "-F" }.to_string());
    args.push("-e".to_string());
    args.push(query.to_string());

    // Terminate option parsing so an include glob starting with `-` is treated
    // as a pathspec instead of a git grep flag.
    args.push("--".to_string());
    args.extend(pathspecs(&options.include, &options.exclude));

    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    // Case-insensitive matching of non-ASCII text needs a UTF-8 locale; a GUI
    // launch on macOS inherits the C locale otherwise.
    let locale_env = [("LC_ALL", GREP_UTF8_LOCALE)];
    let (mut raw, mut truncated) = match crate::fs::git_output_capped_with_env(
        &work_root,
        &args,
        max_bytes,
        Some(cancel),
        &locale_env,
    ) {
        Some(output) => output,
        None if cancel.load(Ordering::Acquire) => {
            return Some(SearchResult {
                matches: Vec::new(),
                truncated: false,
            });
        }
        None => return None,
    };
    if truncated {
        // The cap can land inside a match record. Keep only complete lines so the
        // parser never invents a match from a partial path, number, or preview.
        if let Some(line_end) = raw.iter().rposition(|byte| *byte == b'\n') {
            raw.truncate(line_end + 1);
        } else {
            raw.clear();
        }
    }

    let mut checked_paths: HashMap<String, bool> = HashMap::new();
    let mut matches = Vec::new();
    let mut offset = 0;
    while offset < raw.len() {
        let Some((path_bytes, next)) = read_until(&raw[offset..], 0) else {
            break;
        };
        offset += next;
        if path_bytes.is_empty() {
            continue;
        }

        let Some((line_bytes, next)) = read_until(&raw[offset..], 0) else {
            break;
        };
        offset += next;

        let line_end = raw[offset..]
            .iter()
            .position(|byte| *byte == b'\n')
            .map(|index| offset + index)
            .unwrap_or(raw.len());
        let preview_bytes = &raw[offset..line_end];
        offset = line_end + (usize::from(line_end < raw.len()));

        let relative = String::from_utf8_lossy(path_bytes).replace('\\', "/");
        let relative_path = Path::new(&relative);
        if relative_path
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
        {
            continue;
        }
        let candidate = work_root.join(relative_path);
        let allowed = *checked_paths
            .entry(relative.clone())
            .or_insert_with(|| confined_file(canonical_root, &candidate).is_some());
        if !allowed {
            continue;
        }
        let line = std::str::from_utf8(line_bytes)
            .ok()
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(1);
        let preview = String::from_utf8_lossy(preview_bytes);
        let path = crate::fs::path_to_js(&display_root.join(relative_path));
        let column = match_column(
            &preview,
            query,
            options.case_sensitive,
            options.whole_word,
            options.regex,
        );
        matches.push(SearchMatch {
            path,
            relative,
            line,
            column,
            preview: bounded_preview(&preview, column),
        });
        if matches.len() >= MAX_MATCHES {
            truncated = true;
            break;
        }
    }

    Some(SearchResult { matches, truncated })
}

fn read_until(bytes: &[u8], delimiter: u8) -> Option<(&[u8], usize)> {
    let end = bytes.iter().position(|byte| *byte == delimiter)?;
    Some((&bytes[..end], end + 1))
}

#[cfg(test)]
fn scan_files(
    root: &Path,
    options: &SearchOptions,
    query: &str,
    cancel: &AtomicBool,
) -> Result<SearchResult, String> {
    let canonical = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    scan_files_with_roots(root, &canonical, options, query, cancel)
}

fn scan_files_with_roots(
    display_root: &Path,
    canonical_root: &Path,
    options: &SearchOptions,
    query: &str,
    cancel: &AtomicBool,
) -> Result<SearchResult, String> {
    if cancel.load(Ordering::Acquire) {
        return Ok(SearchResult {
            matches: Vec::new(),
            truncated: false,
        });
    }
    let pattern = replace::pattern(options)?;
    let work_root = PathBuf::from(crate::fs::path_to_js(canonical_root));

    // A capped listing means files past the cap were never searched, so the
    // result must not read as complete even when it holds fewer than MAX_MATCHES.
    let (files, index_capped) =
        list_project_files_with_completeness(&work_root.to_string_lossy(), Some(cancel))?;
    if cancel.load(Ordering::Acquire) {
        return Ok(SearchResult {
            matches: Vec::new(),
            truncated: false,
        });
    }
    let include = glob_tokens(&options.include);
    let exclude = glob_tokens(&options.exclude);
    let needle = if options.case_sensitive {
        query.to_string()
    } else {
        query.to_lowercase()
    };

    let mut matches = Vec::new();
    let mut truncated = index_capped;

    'files: for file in files {
        if cancel.load(Ordering::Acquire) {
            return Ok(SearchResult {
                matches: Vec::new(),
                truncated: false,
            });
        }
        if !matches_pathspec(&file.relative, &include, &exclude) {
            continue;
        }
        let relative_path = Path::new(&file.relative);
        if relative_path
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
        {
            continue;
        }
        let path = PathBuf::from(&file.path);
        let Some(canonical) = confined_file(canonical_root, &path) else {
            continue;
        };
        let Ok(meta) = std::fs::metadata(&canonical) else {
            continue;
        };
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES.min(MAX_TEXT_FILE_BYTES) {
            continue;
        }
        let Ok(bytes) = std::fs::read(&canonical) else {
            continue;
        };
        if bytes.contains(&0) {
            continue;
        }
        let Ok(content) = String::from_utf8(bytes) else {
            continue;
        };
        let display_path = crate::fs::path_to_js(&display_root.join(relative_path));

        for (index, line) in content.lines().enumerate() {
            if let Some(column) = if options.regex {
                pattern
                    .find_iter(line)
                    .find(|m| !options.whole_word || is_word_boundary(line, m.start(), m.len()))
                    .map(|m| (line[..m.start()].encode_utf16().count() + 1) as u32)
            } else {
                find_on_line(line, &needle, options)
            } {
                matches.push(SearchMatch {
                    path: display_path.clone(),
                    relative: file.relative.clone(),
                    line: (index + 1) as u32,
                    column,
                    preview: bounded_preview(line, column),
                });
                if matches.len() >= MAX_MATCHES {
                    truncated = true;
                    break 'files;
                }
            }
        }
    }

    Ok(SearchResult { matches, truncated })
}

fn find_on_line(line: &str, needle: &str, options: &SearchOptions) -> Option<u32> {
    if needle.is_empty() {
        return None;
    }
    let haystack = if options.case_sensitive {
        line.to_string()
    } else {
        line.to_lowercase()
    };
    // Lowercasing can expand or shrink UTF-8 characters (for example İ -> i +
    // combining dot). Folded byte offsets cannot index the original string.
    let offsets = if !options.case_sensitive && !line.is_ascii() {
        let mut folded = 0;
        let mut offsets = Vec::new();
        for (original, character) in line.char_indices() {
            offsets.push((folded, original));
            folded += character.to_lowercase().map(char::len_utf8).sum::<usize>();
        }
        offsets.push((folded, line.len()));
        offsets
    } else {
        Vec::new()
    };
    let mut start = 0;
    while let Some(index) = haystack[start..].find(needle) {
        let column = start + index;
        let (original_start, original_end) = if offsets.is_empty() {
            (column, column + needle.len())
        } else {
            let first = offsets.partition_point(|(folded, _)| *folded <= column) - 1;
            let last = offsets.partition_point(|(folded, _)| *folded < column + needle.len());
            (offsets[first].1, offsets[last].1)
        };
        if options.whole_word
            && !is_word_boundary(line, original_start, original_end - original_start)
        {
            start = column + haystack[column..].chars().next()?.len_utf8();
            continue;
        }
        // CodeMirror navigation uses JavaScript/UTF-16 offsets, not UTF-8 bytes.
        return Some((line[..original_start].encode_utf16().count() + 1) as u32);
    }
    None
}

fn is_word_boundary(line: &str, start: usize, len: usize) -> bool {
    let before = line[..start].chars().next_back();
    let after = line[start + len..].chars().next();
    let word = |ch: char| ch.is_alphanumeric() || ch == '_';
    !before.is_some_and(word) && !after.is_some_and(word)
}

/// Keep the original UTF-16 column for navigation while bounding displayed text.
fn bounded_preview(line: &str, column: u32) -> String {
    const LIMIT: usize = 512;
    let target = column.saturating_sub(1) as usize;
    let mut units = 0usize;
    let mut match_byte = line.len();
    for (index, ch) in line.char_indices() {
        if units >= target {
            match_byte = index;
            break;
        }
        units += ch.len_utf16();
    }
    let start = line[..match_byte]
        .char_indices()
        .rev()
        .nth(LIMIT / 4)
        .map_or(0, |(index, _)| index);
    let mut preview = String::new();
    if start > 0 {
        preview.push('…');
    }
    let tail = &line[start..];
    let end = tail
        .char_indices()
        .nth(LIMIT)
        .map_or(tail.len(), |(index, _)| index);
    preview.push_str(&tail[..end]);
    if end < tail.len() {
        preview.push('…');
    }
    preview
}

fn match_column(
    line: &str,
    query: &str,
    case_sensitive: bool,
    whole_word: bool,
    regex: bool,
) -> u32 {
    if regex {
        return 1;
    }
    let needle = if case_sensitive {
        query.to_string()
    } else {
        query.to_lowercase()
    };
    find_on_line(
        line,
        &needle,
        &SearchOptions {
            cwd: String::new(),
            query: query.to_string(),
            case_sensitive,
            whole_word,
            regex: false,
            include: None,
            exclude: None,
            search_id: String::new(),
        },
    )
    .unwrap_or(1)
}

fn glob_tokens(value: &Option<String>) -> Vec<String> {
    value
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        // `src/` names the folder `src`, as in git grep; the fallback matcher compares whole
        // path segments, so both read the same text without a trailing or leading separator.
        .map(|part| part.trim_end_matches(['/', '\\']).trim_start_matches('/'))
        .filter(|part| !part.is_empty())
        .map(ToString::to_string)
        .collect()
}

fn matches_pathspec(relative: &str, include: &[String], exclude: &[String]) -> bool {
    if !include.is_empty() && !include.iter().any(|glob| glob_match(glob, relative)) {
        return false;
    }
    !exclude.iter().any(|glob| glob_match(glob, relative))
}

fn glob_match(glob: &str, path: &str) -> bool {
    let glob = glob.trim_start_matches("./");
    if !glob.contains('*') && !glob.contains('?') {
        return path == glob || path.starts_with(&format!("{glob}/"));
    }
    let pattern: Vec<char> = glob.chars().collect();
    let path: Vec<char> = path.chars().collect();
    let mut matched = vec![false; path.len() + 1];
    matched[0] = true;
    let mut index = 0;
    while index < pattern.len() {
        let mut next = vec![false; path.len() + 1];
        if pattern[index..].starts_with(&['*', '*', '/']) {
            // A recursive prefix also matches zero directories.
            let mut started = false;
            for position in 0..=path.len() {
                started |= matched[position];
                next[position] =
                    matched[position] || (started && position > 0 && path[position - 1] == '/');
            }
            index += 3;
        } else {
            match pattern[index] {
                '*' => {
                    next[0] = matched[0];
                    for position in 1..=path.len() {
                        next[position] = matched[position] || next[position - 1];
                    }
                }
                character => {
                    for position in 0..path.len() {
                        next[position + 1] =
                            matched[position] && (character == '?' || character == path[position]);
                    }
                }
            }
            index += 1;
        }
        matched = next;
    }
    matched[path.len()]
}

fn pathspecs(include: &Option<String>, exclude: &Option<String>) -> Vec<String> {
    let mut specs = glob_tokens(include);
    for glob in glob_tokens(exclude) {
        specs.push(format!(":(exclude){glob}"));
    }
    specs
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::ErrorKind;
    use std::process::Command;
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
                "bycoda-search-{label}-{}-{stamp}-{seq}",
                std::process::id()
            ));
            match std::fs::create_dir(&dir) {
                Ok(()) => return Tmp(dir),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("{error}"),
            }
        }
    }

    fn git(dir: &Path, args: &[&str]) -> bool {
        Command::new("git")
            .args(args)
            .current_dir(dir)
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    fn options(dir: &Path, query: &str) -> SearchOptions {
        SearchOptions {
            cwd: dir.to_string_lossy().into_owned(),
            query: query.to_string(),
            case_sensitive: true,
            whole_word: false,
            regex: false,
            include: None,
            exclude: None,
            search_id: String::new(),
        }
    }

    #[test]
    fn folder_filters_ignore_a_trailing_slash() {
        let include = glob_tokens(&Some("src/, ./lib\\".to_string()));
        assert_eq!(include, vec!["src".to_string(), "./lib".to_string()]);
        let exclude = glob_tokens(&Some("generated/".to_string()));
        assert!(matches_pathspec("src/app.ts", &include, &exclude));
        assert!(!matches_pathspec("generated/app.ts", &[], &exclude));
        assert!(!matches_pathspec("other/app.ts", &include, &exclude));
    }

    #[test]
    fn whole_word_search_advances_over_complete_utf8_characters() {
        let mut options = options(Path::new("."), "é");
        options.whole_word = true;
        assert_eq!(find_on_line("école é", "é", &options), Some(7));
        assert_eq!(find_on_line("école", "é", &options), None);
    }

    #[test]
    fn case_folded_matches_map_back_to_original_utf16_columns() {
        let mut options = options(Path::new("."), "x");
        options.case_sensitive = false;
        options.whole_word = true;
        assert_eq!(find_on_line("İ x", "x", &options), Some(3));
        assert_eq!(find_on_line("İ", "i\u{307}", &options), Some(1));
        assert_eq!(find_on_line("😀 hit", "hit", &options), Some(4));
        assert_eq!(find_on_line("é hit", "hit", &options), Some(3));
    }

    #[test]
    fn regex_fallback_supports_captures_and_reports_invalid_patterns() {
        let project = tmp("regex-fallback");
        std::fs::write(project.0.join("a.txt"), "prefix item12").unwrap();
        let mut options = options(&project.0, "item([[:digit:]]+)");
        options.regex = true;
        let cancel = AtomicBool::new(false);
        let result = scan_files(&project.0, &options, &options.query, &cancel).unwrap();
        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].column, 8);
        options.query = "(".into();
        assert!(scan_files(&project.0, &options, &options.query, &cancel).is_err());
    }

    #[test]
    fn fallback_globs_are_anchored_and_support_nested_wildcards() {
        assert!(glob_match("*.ts", "src/index.ts"));
        assert!(!glob_match("*.ts", "src/index.tsx"));
        assert!(!glob_match("*.ts", "src/index.ts.backup"));
        assert!(glob_match("src/**/*.ts", "src/index.ts"));
        assert!(glob_match("src/**/*.ts", "src/deep/index.ts"));
        assert!(glob_match("src/file?.ts", "src/fileé.ts"));
        assert!(!glob_match("src/file?.ts", "src/file12.ts"));
        assert!(glob_match("src", "src/index.ts"));
    }

    #[test]
    fn a_cancelled_fallback_scan_returns_no_matches() {
        // No git index, so the search has to enumerate the tree itself.
        let dir = tmp("scan-files-cancelled");
        std::fs::write(dir.0.join("app.ts"), "const needle = 1;\n").unwrap();

        // Cancelled before the scan starts: the up-front guard in
        // `scan_files` answers, and the listing is never touched.
        let cancelled = AtomicBool::new(true);
        let result = scan_files(&dir.0, &options(&dir.0, "needle"), "needle", &cancelled).unwrap();
        assert!(result.matches.is_empty());
        assert!(!result.truncated);

        // Same tree, not cancelled: the scan does find the match, so the
        // assertions above are about cancellation and not an empty directory.
        let live = AtomicBool::new(false);
        let found = scan_files(&dir.0, &options(&dir.0, "needle"), "needle", &live).unwrap();
        assert_eq!(found.matches.len(), 1);
        assert!(!found.truncated);
    }

    #[test]
    fn a_capped_fallback_listing_marks_the_search_truncated() {
        let dir = tmp("scan-files-capped");
        // One past the listing cap: the walk stops before it can see every file.
        for index in 0..=crate::fs::MAX_PROJECT_FILES {
            std::fs::write(dir.0.join(format!("f{index}.txt")), "x").unwrap();
        }
        let live = AtomicBool::new(false);
        let capped = scan_files(&dir.0, &options(&dir.0, "absent"), "absent", &live).unwrap();
        assert!(capped.matches.is_empty());
        assert!(capped.truncated);

        // A tree under the cap with no matches stays a complete, empty answer.
        let small = tmp("scan-files-uncapped");
        std::fs::write(small.0.join("a.txt"), "x").unwrap();
        let complete = scan_files(&small.0, &options(&small.0, "absent"), "absent", &live).unwrap();
        assert!(!complete.truncated);
    }

    #[test]
    fn the_cancellable_listing_reports_nothing_once_cancelled() {
        let dir = tmp("listing-cancelled");
        std::fs::write(dir.0.join("app.ts"), "x\n").unwrap();
        let cancel = AtomicBool::new(true);

        let files =
            crate::fs::list_project_files_sync_cancellable(&dir.0.to_string_lossy(), Some(&cancel))
                .unwrap();

        assert!(files.is_empty());
    }

    #[test]
    fn a_cancelled_git_listing_does_not_scan_the_index() {
        let dir = tmp("listing-git-cancelled");
        if !git(&dir.0, &["init", "--quiet"]) {
            return;
        }
        std::fs::write(dir.0.join("app.ts"), "const needle = 1;\n").unwrap();
        assert!(git(&dir.0, &["add", "app.ts"]));

        let cancel = AtomicBool::new(true);
        let files =
            crate::fs::list_project_files_sync_cancellable(&dir.0.to_string_lossy(), Some(&cancel))
                .unwrap();
        assert!(files.is_empty());

        let live = AtomicBool::new(false);
        let listed =
            crate::fs::list_project_files_sync_cancellable(&dir.0.to_string_lossy(), Some(&live))
                .unwrap();
        assert!(listed.iter().any(|file| file.relative == "app.ts"));
    }

    #[test]
    fn git_grep_stops_reading_at_the_output_cap() {
        let dir = tmp("git-grep-cap");
        if !git(&dir.0, &["init", "--quiet"]) {
            return;
        }
        let body = "find me\n".repeat(2_000);
        std::fs::write(dir.0.join("many.txt"), &body).unwrap();
        assert!(git(&dir.0, &["add", "many.txt"]));

        let result = git_grep_capped(
            &dir.0,
            &options(&dir.0, "find me"),
            "find me",
            256,
            &AtomicBool::new(false),
        )
        .unwrap();

        assert!(result.truncated);
        assert!(!result.matches.is_empty());
        assert!(result.matches.len() < 2_000);
        assert!(result
            .matches
            .iter()
            .all(|found| found.preview == "find me" && found.line > 0));
    }

    #[test]
    fn git_grep_skips_binary_matches_without_corrupting_records() {
        let dir = tmp("git-grep-binary");
        if !git(&dir.0, &["init", "--quiet"]) {
            return;
        }
        std::fs::write(dir.0.join("image.png"), b"\x89PNG\0needle\0").unwrap();
        std::fs::write(dir.0.join("notes.txt"), "needle in text\n").unwrap();
        assert!(git(&dir.0, &["add", "image.png", "notes.txt"]));

        let result = git_grep_capped(
            &dir.0,
            &options(&dir.0, "needle"),
            "needle",
            MAX_GIT_GREP_BYTES,
            &AtomicBool::new(false),
        )
        .unwrap();

        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].relative, "notes.txt");
        assert_eq!(result.matches[0].line, 1);
        assert_eq!(result.matches[0].preview, "needle in text");
    }

    #[test]
    fn git_grep_no_match_is_still_an_empty_success() {
        let dir = tmp("git-grep-empty");
        if !git(&dir.0, &["init", "--quiet"]) {
            return;
        }
        std::fs::write(dir.0.join("empty.txt"), "nothing here\n").unwrap();
        assert!(git(&dir.0, &["add", "empty.txt"]));

        let result = git_grep_capped(
            &dir.0,
            &options(&dir.0, "absent"),
            "absent",
            256,
            &AtomicBool::new(false),
        )
        .unwrap();

        assert!(result.matches.is_empty());
        assert!(!result.truncated);
    }

    #[test]
    fn git_grep_includes_untracked_but_excludes_ignored_files() {
        let dir = tmp("git-grep-untracked");
        if !git(&dir.0, &["init", "--quiet"]) {
            return;
        }
        std::fs::write(dir.0.join("new.txt"), "needle\n").unwrap();
        std::fs::write(dir.0.join("ignored.txt"), "needle\n").unwrap();
        std::fs::write(dir.0.join(".gitignore"), "ignored.txt\n").unwrap();
        let result = git_grep_capped(
            &dir.0,
            &options(&dir.0, "needle"),
            "needle",
            4096,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].relative, "new.txt");
    }

    #[test]
    fn git_grep_cancelled_search_returns_empty_instead_of_falling_back() {
        let dir = tmp("git-grep-cancelled");
        if !git(&dir.0, &["init", "--quiet"]) {
            return;
        }
        std::fs::write(dir.0.join("many.txt"), "find me\n".repeat(100)).unwrap();
        assert!(git(&dir.0, &["add", "many.txt"]));

        let result = git_grep_capped(
            &dir.0,
            &options(&dir.0, "find me"),
            "find me",
            256,
            &AtomicBool::new(true),
        )
        .unwrap();

        assert!(result.matches.is_empty());
        assert!(!result.truncated);
    }

    #[test]
    fn a_new_search_cancels_the_previous_owner() {
        let dir = tmp("search-cancel-owner");
        let first = begin_search(&dir.0, "owner");
        let second = begin_search(&dir.0, "owner");

        assert!(first.load(Ordering::Acquire));
        assert!(!second.load(Ordering::Acquire));

        cancel_search(&dir.0, "owner");
        assert!(second.load(Ordering::Acquire));

        finish_search(&dir.0, "owner", &first);
        finish_search(&dir.0, "owner", &second);
    }

    #[test]
    fn cancelling_one_project_search_does_not_cancel_another() {
        let dir = tmp("search-cancel-isolated");
        let first = begin_search(&dir.0, "first");
        let second = begin_search(&dir.0, "second");

        cancel_search(&dir.0, "first");

        assert!(first.load(Ordering::Acquire));
        assert!(!second.load(Ordering::Acquire));
        finish_search(&dir.0, "first", &first);
        finish_search(&dir.0, "second", &second);
    }

    #[test]
    fn git_grep_treats_hyphen_prefixed_include_as_pathspec() {
        let dir = tmp("hyphen-pathspec");
        if !git(&dir.0, &["init", "--quiet"]) {
            return;
        }
        // `-l` is both a valid file name and git grep's files-with-matches flag.
        std::fs::write(dir.0.join("-l"), "find me\n").unwrap();
        std::fs::write(dir.0.join("other.txt"), "find me too\n").unwrap();
        assert!(git(&dir.0, &["add", "--", "-l", "other.txt"]));

        let result = git_grep(
            &dir.0,
            &SearchOptions {
                include: Some("-l".to_string()),
                ..options(&dir.0, "find me")
            },
            "find me",
            &AtomicBool::new(false),
        )
        .unwrap();

        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].relative, "-l");
        assert_eq!(result.matches[0].preview, "find me");
    }

    #[test]
    fn cancel_search_matches_alternate_path_spellings() {
        let dir = tmp("search-cancel-spelling");
        let canonical = std::fs::canonicalize(&dir.0).unwrap();
        let token = begin_search(&canonical, "spell");

        let alternate = PathBuf::from(format!("{}/", crate::fs::path_to_js(&dir.0)));
        cancel_search(&alternate, "spell");

        assert!(token.load(Ordering::Acquire));
        finish_search(&canonical, "spell", &token);
    }

    #[test]
    fn search_keeps_results_under_project_root() {
        let outer = tmp("search-root-boundary");
        if !git(&outer.0, &["init", "--quiet"]) {
            return;
        }
        let sub = outer.0.join("sub");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(outer.0.join("outer.txt"), "root_boundary_marker\n").unwrap();
        std::fs::write(sub.join("inside.txt"), "root_boundary_marker\n").unwrap();
        assert!(git(&outer.0, &["add", "outer.txt", "sub/inside.txt"]));

        for include in ["../outer.txt", ":/outer.txt"] {
            let mut opts = options(&sub, "root_boundary_marker");
            opts.include = Some(include.to_string());
            let result = search_project_sync(&sub, &opts, &AtomicBool::new(false)).unwrap();
            assert!(
                result.matches.is_empty(),
                "unexpected match for include {include}: {:?}",
                result.matches
            );
        }

        let external = tmp("search-external-link");
        std::fs::write(external.0.join("linked.txt"), "linked_boundary_marker\n").unwrap();
        let linked_dir = sub.join("linked");
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&external.0, &linked_dir).is_ok();
        #[cfg(windows)]
        let linked = {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("cmd.exe")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(&linked_dir)
                .arg(&external.0)
                .creation_flags(0x08000000)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|status| status.success())
                .unwrap_or(false)
        };
        if linked {
            for regex in [false, true] {
                let mut opts = options(&sub, "linked_boundary_marker");
                opts.regex = regex;
                let result = search_project_sync(&sub, &opts, &AtomicBool::new(false)).unwrap();
                assert!(
                    result.matches.is_empty(),
                    "unexpected linked match (regex={regex}): {:?}",
                    result.matches
                );
            }
        }
    }

    #[test]
    fn search_reads_an_opened_project() {
        let dir = tmp("search-auth-gate");
        std::fs::write(dir.0.join("notes.txt"), "authorized_needle\n").unwrap();
        let opts = options(&dir.0, "authorized_needle");

        let denied = search_project_authorized(&opts, |_req, _canon| {
            Err("File path is outside the approved folder".into())
        });
        assert!(denied.is_err());

        let mut checked_canonical = None;
        let allowed = search_project_authorized(&opts, |_req, canon| {
            checked_canonical = Some(canon.to_path_buf());
            Ok(())
        })
        .unwrap();
        assert_eq!(
            checked_canonical,
            Some(std::fs::canonicalize(&dir.0).unwrap())
        );
        assert_eq!(allowed.matches.len(), 1);
    }

    #[test]
    fn search_cancelled_during_authorization_skips_scan_and_cleans_up_on_refusal() {
        let dir = tmp("search-cancel-during-auth");
        std::fs::write(dir.0.join("notes.txt"), "wait_auth_needle\n").unwrap();
        let mut opts = options(&dir.0, "wait_auth_needle");
        opts.search_id = "wait-auth".to_string();

        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            search_project_authorized(&opts, |_req, _canon| {
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(())
            })
        });

        entered_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        cancel_search(&dir.0, "wait-auth");
        release_tx.send(()).unwrap();

        let result = handle.join().unwrap().unwrap();
        assert!(
            result.matches.is_empty(),
            "cancelled search should not scan after authorization: {:?}",
            result.matches
        );

        // Refusal cleans up any registered active search entry.
        let mut refused_opts = options(&dir.0, "wait_auth_needle");
        refused_opts.search_id = "refused-auth".to_string();
        assert!(search_project_authorized(&refused_opts, |_, _| Err("denied".into())).is_err());
        let key = search_key(&dir.0, "refused-auth");
        let lingering = ACTIVE_SEARCHES
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|searches| searches.contains_key(&key));
        assert!(!lingering, "refused search left an active entry behind");
    }

    #[test]
    fn search_preserves_opened_root_spelling_for_linked_project() {
        let real = tmp("search-linked-root-real");
        let alias_parent = tmp("search-linked-root-alias");
        let alias_root = alias_parent.0.join("opened-link");
        let nested = real.0.join("src");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("alpha.txt"), "linked_root_needle\n").unwrap();
        assert!(std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&real.0)
            .status()
            .unwrap()
            .success());

        #[cfg(unix)]
        std::os::unix::fs::symlink(&real.0, &alias_root).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let status = std::process::Command::new("cmd.exe")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(&alias_root)
                .arg(&real.0)
                .creation_flags(0x08000000)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "failed to create directory junction");
        }

        let expected_path = crate::fs::path_to_js(&alias_root.join("src/alpha.txt"));
        for regex in [false, true] {
            let mut opts = options(&alias_root, "linked_root_needle");
            opts.regex = regex;
            let result = search_project_authorized(&opts, |_req, canon| {
                assert_eq!(canon, std::fs::canonicalize(&real.0).unwrap());
                Ok(())
            })
            .unwrap();
            assert_eq!(result.matches.len(), 1, "regex={regex}");
            assert_eq!(result.matches[0].relative, "src/alpha.txt", "regex={regex}");
            assert_eq!(result.matches[0].path, expected_path, "regex={regex}");
        }
    }

    #[test]
    fn search_stays_on_the_opened_project_folder() {
        fn link_dir(link: &Path, target: &Path) {
            #[cfg(unix)]
            {
                let _ = std::fs::remove_file(link);
                std::os::unix::fs::symlink(target, link).unwrap();
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                if link.exists() || link.symlink_metadata().is_ok() {
                    std::fs::remove_dir(link).unwrap();
                }
                let status = std::process::Command::new("cmd.exe")
                    .args(["/d", "/c", "mklink", "/J"])
                    .arg(link)
                    .arg(target)
                    .creation_flags(0x08000000)
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .unwrap();
                assert!(status.success(), "failed to create directory junction");
            }
        }

        let authorized = tmp("search-stable-auth");
        let replacement = tmp("search-stable-other");
        let link_parent = tmp("search-stable-link");
        let link_root = link_parent.0.join("project-link");

        for (dir, file, body) in [
            (&authorized.0, "src/alpha.txt", "authorized_root_token\n"),
            (&replacement.0, "src/beta.txt", "other_root_token\n"),
        ] {
            std::fs::create_dir_all(dir.join("src")).unwrap();
            std::fs::write(dir.join(file), body).unwrap();
            assert!(std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(dir)
                .status()
                .unwrap()
                .success());
        }

        let expected_path = crate::fs::path_to_js(&link_root.join("src/alpha.txt"));
        for regex in [false, true] {
            link_dir(&link_root, &authorized.0);
            let mut other_opts = options(&link_root, "other_root_token");
            other_opts.regex = regex;
            let other_result = search_project_authorized(&other_opts, |_req, canon| {
                assert_eq!(canon, std::fs::canonicalize(&authorized.0).unwrap());
                link_dir(&link_root, &replacement.0);
                Ok(())
            })
            .unwrap();
            assert!(
                other_result.matches.is_empty(),
                "search scanned retargeted folder (regex={regex}): {:?}",
                other_result.matches
            );

            // Searching for the authorized folder's token still succeeds and keeps the opened spelling.
            link_dir(&link_root, &authorized.0);
            let mut auth_opts = options(&link_root, "authorized_root_token");
            auth_opts.regex = regex;
            let auth_result = search_project_authorized(&auth_opts, |_req, canon| {
                assert_eq!(canon, std::fs::canonicalize(&authorized.0).unwrap());
                link_dir(&link_root, &replacement.0);
                Ok(())
            })
            .unwrap();
            assert_eq!(auth_result.matches.len(), 1, "regex={regex}");
            assert_eq!(
                auth_result.matches[0].relative, "src/alpha.txt",
                "regex={regex}"
            );
            assert_eq!(auth_result.matches[0].path, expected_path, "regex={regex}");
        }
    }
}
