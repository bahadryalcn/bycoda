//! Local, bounded RSS history. Never retain process names, identifiers or command lines.
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const HISTORY: usize = 60;
static MEMORY: Mutex<History> = Mutex::new(History {
    samples: VecDeque::new(),
    peaks: [None; 2],
});

struct History {
    samples: VecDeque<(u64, [Option<u64>; 2])>,
    peaks: [Option<u64>; 2],
}

impl History {
    fn record(&mut self, seconds: u64, values: [Option<u64>; 2]) {
        if self.samples.len() == HISTORY {
            self.samples.pop_front();
        }
        self.samples.push_back((seconds, values));
        for (peak, value) in self.peaks.iter_mut().zip(values) {
            *peak = (*peak).max(value);
        }
    }
}

pub(super) fn start() {
    let start = Instant::now();
    let _ = std::thread::Builder::new()
        .name("desktop-memory".into())
        .spawn(move || loop {
            let values = sample();
            if let Ok(mut history) = MEMORY.lock() {
                history.record(start.elapsed().as_secs(), values);
            }
            std::thread::sleep(Duration::from_secs(60));
        });
}

pub(super) fn report() -> Vec<(&'static str, String)> {
    let Ok(history) = MEMORY.lock() else {
        return vec![];
    };
    let Some((_, current)) = history.samples.back() else {
        return vec![];
    };
    let mib = |bytes: Option<u64>| {
        bytes.map_or_else(|| "unknown".to_owned(), |n| (n / 1048576).to_string())
    };
    let mut lines = vec![
        ("desktopRssMiB", mib(current[0])),
        ("webviewRssMiB", mib(current[1])),
        ("desktopSampledPeakRssMiB", mib(history.peaks[0])),
        ("webviewSampledPeakRssMiB", mib(history.peaks[1])),
    ];
    for (seconds, [desktop, web]) in &history.samples {
        lines.push((
            "memorySample",
            format!(
                "uptimeSec={seconds} desktopMiB={} webviewMiB={}",
                mib(*desktop),
                mib(*web)
            ),
        ));
    }
    lines
}

// Only traverse WebView children. Terminals, the Host and other desktop instances are separate.
fn webviews(root: u32, rows: &[(u32, u32, String)]) -> Vec<u32> {
    let mut owned = vec![root];
    let mut index = 0;
    while index < owned.len() {
        for (pid, parent, name) in rows {
            if *parent == owned[index]
                && !owned.contains(pid)
                && (name.eq_ignore_ascii_case("msedgewebview2.exe")
                    || matches!(
                        name.as_str(),
                        "WebKitWebProcess" | "WebKitNetworkProcess" | "WebKitGPUProcess"
                    )
                    || name.starts_with("com.apple.WebKit."))
            {
                owned.push(*pid);
            }
        }
        index += 1;
    }
    owned.remove(0);
    owned
}

fn measure(rows: &[(u32, u32, String)], rss: impl Fn(u32) -> Option<u64>) -> [Option<u64>; 2] {
    let root = std::process::id();
    let children = webviews(root, rows);
    let web = if children.is_empty() {
        None
    } else {
        children
            .into_iter()
            .try_fold(0u64, |sum, pid| sum.checked_add(rss(pid)?))
    };
    [rss(root), web]
}

#[cfg(windows)]
fn sample() -> [Option<u64>; 2] {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_VM_READ,
    };
    let rows = crate::pty::status::snapshot().unwrap_or_default();
    measure(&rows, |pid| {
        // SAFETY: the handle is checked and closed once, and counters has the requested size.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut counters: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
            let size = std::mem::size_of_val(&counters) as u32;
            let ok = K32GetProcessMemoryInfo(handle, &mut counters, size);
            CloseHandle(handle);
            (ok != 0).then_some(counters.WorkingSetSize as u64)
        }
    })
}

#[cfg(target_os = "macos")]
fn coalition(pid: u32) -> Option<u64> {
    // XNU proc_pidcoalitioninfo: two coalition IDs followed by three reserved u64s.
    // WebKit XPC services can be parented by launchd. Never charge unrelated WebKit processes.
    let mut info = [0u64; 5];
    let size = std::mem::size_of_val(&info) as i32;
    // SAFETY: proc_pidinfo writes at most size bytes into the aligned buffer.
    let read = unsafe { libc::proc_pidinfo(pid as i32, 20, 0, info.as_mut_ptr().cast(), size) };
    (read == size && info[0] != 0).then_some(info[0])
}

#[cfg(unix)]
fn sample() -> [Option<u64>; 2] {
    let mut command = std::process::Command::new("/bin/ps");
    command.args(["-Aww", "-o", "pid=,ppid=,rss=,comm="]);
    let Ok(output) = crate::fs::output_with_timeout(&mut command, Duration::from_secs(3)) else {
        return [None; 2];
    };
    if !output.status.success() {
        return [None; 2];
    }
    let mut sizes = std::collections::HashMap::new();
    let mut rows = Vec::new();
    #[cfg(target_os = "macos")]
    let app = coalition(std::process::id());
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let mut fields = line.split_whitespace();
        let (Some(pid), Some(parent), Some(kib)) = (
            fields.next().and_then(|x| x.parse::<u32>().ok()),
            fields.next().and_then(|x| x.parse::<u32>().ok()),
            fields.next().and_then(|x| x.parse::<u64>().ok()),
        ) else {
            continue;
        };
        let name = fields
            .last()
            .unwrap_or_default()
            .rsplit('/')
            .next()
            .unwrap_or_default();
        #[cfg(target_os = "macos")]
        let parent =
            if name.starts_with("com.apple.WebKit.") && app.is_some() && coalition(pid) == app {
                std::process::id()
            } else {
                parent
            };
        sizes.insert(pid, kib.saturating_mul(1024));
        rows.push((pid, parent, name.to_string()));
    }
    measure(&rows, |pid| sizes.get(&pid).copied())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolates_instances_and_rejects_partial_totals() {
        let root = std::process::id();
        let rows = vec![
            (2, 1, "msedgewebview2.exe".into()),
            (1, root, "msedgewebview2.exe".into()),
            (3, 4, "msedgewebview2.exe".into()),
            (4, root, "node".into()),
            (5, 99, "com.apple.WebKit.WebContent".into()),
        ];
        assert_eq!(measure(&rows, |_| Some(10)), [Some(10), Some(20)]);
        assert_eq!(
            measure(&rows, |pid| (pid != 2).then_some(10)),
            [Some(10), None]
        );
    }
    #[test]
    fn bounds_samples_and_keeps_peaks_across_missing_reads() {
        let mut history = History {
            samples: VecDeque::new(),
            peaks: [None; 2],
        };
        history.record(0, [Some(10), Some(20)]);
        for i in 1..=100 {
            history.record(i, [Some(5), None]);
        }
        assert_eq!(history.samples.len(), HISTORY);
        assert_eq!(history.peaks, [Some(10), Some(20)]);
    }
    #[test]
    fn reads_own_process() {
        assert!(sample()[0].is_some_and(|bytes| bytes > 0));
    }
}
