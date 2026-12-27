//! One actual Windows job and its captured process handles. No PID grants.
use std::io;
use std::os::windows::io::{AsHandle, AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// Why this job cannot prove retirement. The reason is diagnostic only: every
/// variant withholds the proof in the same way.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OwnedJobError {
    /// A Windows call on the job, its notification port or a member failed.
    Api { step: &'static str, code: u32 },
    /// The owner's own bookkeeping cannot be trusted.
    State(&'static str),
    /// The job emptied, but neither the captured handles nor the notification
    /// census accounted for every process lifetime within the delivery wait.
    CensusIncomplete { waited_ms: u64, census: String },
    /// A bounded wait ended before the job's processes did (for example a member
    /// that cannot be terminated). The proof is withheld, never inferred.
    Timeout { step: &'static str, waited_ms: u64 },
}

impl std::fmt::Display for OwnedJobError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Owned process job unavailable: ")?;
        match self {
            Self::Api { step, code } => write!(formatter, "{step} failed (os error {code})"),
            Self::State(reason) => formatter.write_str(reason),
            Self::CensusIncomplete { waited_ms, census } => {
                write!(
                    formatter,
                    "census incomplete after {waited_ms} ms ({census})"
                )
            }
            Self::Timeout { step, waited_ms } => {
                write!(formatter, "{step} timed out after {waited_ms} ms")
            }
        }
    }
}
impl std::error::Error for OwnedJobError {}

/// Call directly after the failed Windows call, before anything resets its error.
fn api(step: &'static str) -> OwnedJobError {
    OwnedJobError::Api {
        step,
        code: unsafe { windows_sys::Win32::Foundation::GetLastError() },
    }
}
fn io_failure(step: &'static str, error: &io::Error) -> OwnedJobError {
    use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    // std reports a program it could not locate as NotFound without any OS
    // code; keep that cause as the Win32 code it stands for instead of zero.
    let code = error
        .raw_os_error()
        .map(|code| code as u32)
        .unwrap_or(match error.kind() {
            io::ErrorKind::NotFound => ERROR_FILE_NOT_FOUND,
            _ => 0,
        });
    OwnedJobError::Api { step, code }
}
fn poisoned() -> OwnedJobError {
    OwnedJobError::State("job owner state poisoned")
}

/// How long an emptied job waits for outstanding notification packets.
const DELIVERY_WAIT: Duration = Duration::from_secs(1);

/// Overall budget for terminating the job and waiting out its members. Past it
/// the drain reports an unverified result instead of waiting on a member that
/// cannot be killed (suspended under a debugger, stuck in a driver call).
const DRAIN_DEADLINE: Duration = Duration::from_secs(10);

/// First process-list buffer size; it grows on ERROR_MORE_DATA.
const INITIAL_SNAPSHOT_MEMBERS: usize = 64;
/// Largest process-list buffer (512 KiB) before capture reports a coverage gap.
const MAX_SNAPSHOT_MEMBERS: usize = 65_536;
/// Extra room asked for when growing, since members can start between queries.
const SNAPSHOT_SLACK: usize = 32;
/// How long a snapshot may count an exiting member that it no longer lists.
const SNAPSHOT_SETTLE_WAIT: Duration = Duration::from_millis(500);
/// Bounds the HANDLEs held for concurrently live captured members. An exited
/// member that left the process list is retired to a count (see `Members`), so
/// retained HANDLEs scale with live members, not with every lifetime the job held.
const MAX_LIVE_MEMBERS: usize = 16_384;

/// Captured member lifetimes. A HANDLE is held only while its member can still
/// run: it pins the PID, so a listed PID that is already live is the same
/// lifetime. A member seen signaled after it left the job's process list cannot
/// re-enter the job, so it is counted in `retired` and its HANDLE is closed.
/// Keeping every exited HANDLE instead pinned one kernel process object per
/// descendant for the job's whole life (hundreds of thousands in long sessions).
#[derive(Default)]
struct Members {
    live: std::collections::HashMap<(u32, u64), std::sync::Arc<OwnedHandle>>,
    /// Captured lifetimes that were waited signaled on their original HANDLE.
    retired: usize,
    /// Per PID: latest retired creation time and the retired lifetime count.
    retired_by_pid: std::collections::HashMap<u32, (u64, usize)>,
}

/// Next process-list buffer size after ERROR_MORE_DATA, or `None` once the
/// largest buffer was already too small. Always grows, so the retry terminates.
fn grown_snapshot_capacity(current: usize, assigned: usize) -> Option<usize> {
    if current >= MAX_SNAPSHOT_MEMBERS {
        return None;
    }
    let wanted = assigned
        .saturating_add(SNAPSHOT_SLACK)
        .max(current.saturating_mul(2));
    Some(wanted.min(MAX_SNAPSHOT_MEMBERS))
}

enum CaptureFailure {
    Coverage,
    Api(OwnedJobError),
}

/// Limited job-drain observation and strict retirement are different facts.
/// Only this module's original HANDLE/count observations can issue the proof.
pub struct JobDrain {
    verified: Result<VerifiedJobRetirement, OwnedJobError>,
}
struct VerifiedJobRetirement {
    _private: (),
}
impl JobDrain {
    pub fn require_verified(&self) -> Result<(), OwnedJobError> {
        self.verified.as_ref().map(|_| ()).map_err(Clone::clone)
    }
}

/// This port belongs to one original, initially empty job. Its PIDs are only
/// lifecycle correlations, never handles used to signal or authorize a process.
struct JobNotifications {
    port: OwnedHandle,
    key: Box<u8>,
    births: u64,
    exits: u64,
    active: std::collections::HashSet<u32>,
    lifetimes_by_pid: std::collections::HashMap<u32, u64>,
    incomplete: bool,
    #[cfg(test)]
    observed: std::collections::VecDeque<(u32, usize)>,
    /// First branch that withheld proof, reported with an unverified drain.
    incomplete_reason: Option<&'static str>,
}

impl JobNotifications {
    fn associate(job: &OwnedHandle) -> Result<Self, OwnedJobError> {
        use windows_sys::Win32::{
            Foundation::INVALID_HANDLE_VALUE,
            System::{
                JobObjects::{
                    JobObjectAssociateCompletionPortInformation, SetInformationJobObject,
                    JOBOBJECT_ASSOCIATE_COMPLETION_PORT,
                },
                IO::CreateIoCompletionPort,
            },
        };
        let raw =
            unsafe { CreateIoCompletionPort(INVALID_HANDLE_VALUE, std::ptr::null_mut(), 0, 0) };
        if raw.is_null() {
            return Err(api("CreateIoCompletionPort"));
        }
        let port = unsafe { OwnedHandle::from_raw_handle(raw) };
        // A non-zero-sized allocation keeps the private key stable when the job
        // owner moves. Neither the port nor this key is inherited by providers.
        let key = Box::new(0u8);
        let association = JOBOBJECT_ASSOCIATE_COMPLETION_PORT {
            CompletionKey: (&*key as *const u8).cast_mut().cast(),
            CompletionPort: port.as_raw_handle(),
        };
        if unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectAssociateCompletionPortInformation,
                &association as *const _ as *const _,
                std::mem::size_of_val(&association) as u32,
            )
        } == 0
        {
            return Err(api("SetInformationJobObject(completion port)"));
        }
        Ok(Self {
            port,
            key,
            births: 0,
            exits: 0,
            active: std::collections::HashSet::new(),
            lifetimes_by_pid: std::collections::HashMap::new(),
            incomplete: false,
            #[cfg(test)]
            observed: std::collections::VecDeque::new(),
            incomplete_reason: None,
        })
    }

    fn mark_incomplete(&mut self, reason: &'static str) {
        self.incomplete = true;
        self.incomplete_reason.get_or_insert(reason);
    }

    /// Counts only: PIDs are lifecycle correlations and stay out of diagnostics.
    fn census(&self, total: u32, waited: usize, uncertain: bool) -> String {
        format!(
            "{total} lifetimes, {waited} waited handles, {} births, {} exits, {} unmatched; \
             capture {}; notifications {}",
            self.births,
            self.exits,
            self.active.len(),
            if uncertain { "incomplete" } else { "complete" },
            self.incomplete_reason.unwrap_or("without anomaly"),
        )
    }

    fn record(&mut self, message: u32, value: usize) {
        #[cfg(test)]
        {
            if self.observed.len() == 256 {
                self.observed.pop_front();
            }
            self.observed.push_back((message, value));
        }
        use windows_sys::Win32::System::SystemServices::{
            JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS, JOB_OBJECT_MSG_EXIT_PROCESS,
            JOB_OBJECT_MSG_NEW_PROCESS,
        };
        if !matches!(
            message,
            JOB_OBJECT_MSG_NEW_PROCESS
                | JOB_OBJECT_MSG_EXIT_PROCESS
                | JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS
        ) {
            return;
        }
        let Ok(pid) = u32::try_from(value) else {
            self.mark_incomplete("pid out of range");
            return;
        };
        if pid <= 1 {
            self.mark_incomplete("reserved pid");
            return;
        }
        if message == JOB_OBJECT_MSG_NEW_PROCESS {
            // Notifications carry no creation time, so a PID that returns after
            // its EXIT is only counted. The balanced census stays sound: each
            // lifetime posts at most one NEW and one EXIT, so births == total and
            // exits == births mean every lifetime exited, whatever PIDs repeat.
            // A repeated PID only loses the per-PID waited-handle branch.
            if self.active.len() >= 4096 {
                self.mark_incomplete("active set full");
                return;
            }
            if !self.active.insert(pid) {
                self.mark_incomplete("NEW for an active pid");
                return;
            }
            if self.lifetimes_by_pid.len() >= 65_536 && !self.lifetimes_by_pid.contains_key(&pid) {
                self.mark_incomplete("lifetime map full");
                return;
            }
            *self.lifetimes_by_pid.entry(pid).or_default() += 1;
            self.births += 1;
        } else if self.active.remove(&pid) {
            self.exits += 1;
        } else {
            self.mark_incomplete("EXIT for an inactive pid");
        }
    }

    fn observe(&mut self, wait_ms: u32) -> Result<(), OwnedJobError> {
        use windows_sys::Win32::{
            Foundation::{GetLastError, WAIT_TIMEOUT},
            System::IO::GetQueuedCompletionStatus,
        };
        // Bound an ordinary observation; drain repeats until its real census is
        // complete or its bounded notification-delivery wait expires.
        for index in 0..1024 {
            let mut message = 0;
            let mut key = 0;
            let mut value = std::ptr::null_mut();
            if unsafe {
                GetQueuedCompletionStatus(
                    self.port.as_raw_handle(),
                    &mut message,
                    &mut key,
                    &mut value,
                    if index == 0 { wait_ms } else { 0 },
                )
            } == 0
            {
                let code = unsafe { GetLastError() };
                if code == WAIT_TIMEOUT && value.is_null() {
                    return Ok(());
                }
                return Err(OwnedJobError::Api {
                    step: "GetQueuedCompletionStatus",
                    code,
                });
            }
            if key != (&*self.key as *const u8) as usize {
                // This port is private and associated with exactly one job.
                // A different sender is not a coverage gap we can reconcile.
                return Err(OwnedJobError::State(
                    "notification packet from another sender",
                ));
            }
            self.record(message, value as usize);
        }
        Ok(())
    }

    fn covers(&self, total: u32) -> bool {
        !self.incomplete
            && self.births == u64::from(total)
            && self.exits == self.births
            && self.active.is_empty()
    }

    fn covers_with_waits(&self, total: u32, waited: &WaitedMembers) -> bool {
        self.covers(total)
            || (!self.incomplete
                && self.births == u64::from(total)
                && self.exits + self.active.len() as u64 == self.births
                && self.active.iter().all(|pid| {
                    self.lifetimes_by_pid.get(pid) == Some(&1)
                        && waited.lifetimes_by_pid.get(pid) == Some(&1)
                }))
    }
}

/// Issued only after waiting the captured original HANDLEs. A missing EXIT can
/// be covered only by a unique lifetime in both this set and the complete job
/// birth census; no PID lookup or current-process inference occurs here.
struct WaitedMembers {
    count: usize,
    lifetimes_by_pid: std::collections::HashMap<u32, usize>,
}

/// A dedicated invocation job owns descendants before Node is allowed to run.
/// It never enrolls or terminates the app's unrelated provider processes.
#[cfg(windows)]
pub struct OwnedProcessJob {
    handle: std::os::windows::io::OwnedHandle,
    notifications: std::sync::Mutex<JobNotifications>,
    /// Live HANDLEs are shared so a wait can hold them without holding this lock.
    members: std::sync::Mutex<Members>,
    uncertain: AtomicBool,
    /// First operational failure. It never clears: later successes cannot
    /// restore the observations that failure lost.
    operational_failure: std::sync::OnceLock<OwnedJobError>,
    /// Test-only capture attempts by PID, including newly observed members.
    #[cfg(test)]
    member_opens: std::sync::Mutex<std::collections::HashMap<u32, usize>>,
}
#[cfg(windows)]
impl OwnedProcessJob {
    /// Borrow the original job without exposing a raw ownership constructor.
    pub fn as_handle(&self) -> BorrowedHandle<'_> {
        self.handle.as_handle()
    }
    pub fn new() -> Result<Self, OwnedJobError> {
        let handle = create_job().map_err(|error| io_failure("CreateJobObject", &error))?;
        // Associate while empty, before even the suspended leader is assigned.
        // Association after spawning can miss already-finished descendants.
        let notifications = JobNotifications::associate(&handle)?;
        Ok(Self {
            handle,
            notifications: std::sync::Mutex::new(notifications),
            members: std::sync::Mutex::new(Members::default()),
            uncertain: AtomicBool::new(false),
            operational_failure: std::sync::OnceLock::new(),
            #[cfg(test)]
            member_opens: Default::default(),
        })
    }
    fn fail(&self, error: OwnedJobError) {
        let _ = self.operational_failure.set(error);
    }
    pub fn spawn(&self, command: &mut Command) -> Result<std::process::Child, OwnedJobError> {
        use std::os::windows::{io::AsRawHandle, process::CommandExt};
        use windows_sys::Win32::System::{
            JobObjects::AssignProcessToJobObject,
            Threading::{CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CREATE_SUSPENDED},
        };
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_SUSPENDED);
        let mut child = command
            .spawn()
            .map_err(|error| io_failure("CreateProcess", &error))?;
        let refused = if unsafe {
            AssignProcessToJobObject(self.handle.as_raw_handle(), child.as_raw_handle())
        } == 0
        {
            Some(api("AssignProcessToJobObject"))
        } else {
            self.observe();
            if self.uncertain.load(Ordering::Acquire) {
                Some(
                    self.operational_failure
                        .get()
                        .cloned()
                        .unwrap_or(OwnedJobError::State(
                            "member capture incomplete before resume",
                        )),
                )
            } else {
                resume_child(child.id())
                    .err()
                    .map(|error| io_failure("ResumeThread", &error))
            }
        };
        if let Some(error) = refused {
            self.terminate();
            let _ = child.kill();
            let _ = child.wait();
            let _ = self.settle();
            return Err(error);
        }
        Ok(child)
    }
    // Capture kernel handles while members are still visible. TerminateJobObject
    // can remove PID-list entries before the corresponding process is signaled.
    // Missing births remain unknown, never a successful tree-settlement proof.
    pub fn observe(&self) {
        if let Err(error) = self.observe_notifications(0) {
            self.uncertain.store(true, Ordering::Release);
            self.fail(error);
        }
        match self.capture_members() {
            Ok(()) => {}
            Err(CaptureFailure::Coverage) => self.uncertain.store(true, Ordering::Release),
            Err(CaptureFailure::Api(error)) => {
                self.uncertain.store(true, Ordering::Release);
                self.fail(error);
            }
        }
    }
    /// Wait for job activity before the next census. A bounded wait also lets
    /// the supervisor react to stop requests that do not post job packets.
    pub fn wait_for_activity(&self, wait_ms: u32) {
        if let Err(error) = self.observe_notifications(wait_ms) {
            self.uncertain.store(true, Ordering::Release);
            self.fail(error);
        }
    }
    fn observe_notifications(&self, wait_ms: u32) -> Result<(), OwnedJobError> {
        self.notifications
            .lock()
            .map_err(|_| poisoned())?
            .observe(wait_ms)
    }

    fn notifications_cover(
        &self,
        total: u32,
        waited: &WaitedMembers,
    ) -> Result<bool, OwnedJobError> {
        Ok(self
            .notifications
            .lock()
            .map_err(|_| poisoned())?
            .covers_with_waits(total, waited))
    }
    fn census_incomplete(
        &self,
        total: u32,
        waited: &WaitedMembers,
    ) -> Result<OwnedJobError, OwnedJobError> {
        let notifications = self.notifications.lock().map_err(|_| poisoned())?;
        Ok(OwnedJobError::CensusIncomplete {
            waited_ms: DELIVERY_WAIT.as_millis() as u64,
            census: notifications.census(
                total,
                waited.count,
                self.uncertain.load(Ordering::Acquire),
            ),
        })
    }
    fn capture_members(&self) -> Result<(), CaptureFailure> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::{
            Foundation::{
                GetLastError, ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PARAMETER, ERROR_MORE_DATA,
                ERROR_NOT_FOUND, FILETIME, WAIT_OBJECT_0,
            },
            System::{
                JobObjects::{
                    IsProcessInJob, JobObjectBasicProcessIdList, QueryInformationJobObject,
                    JOBOBJECT_BASIC_PROCESS_ID_LIST,
                },
                Threading::{
                    GetProcessTimes, OpenProcess, WaitForSingleObject,
                    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
                },
            },
        };
        // The buffer holds the job's active processes, not its lifetime. It grows
        // when the job has more concurrent members than the current capacity.
        let mut capacity = INITIAL_SNAPSHOT_MEMBERS;
        let started = Instant::now();
        let storage = loop {
            // usize storage provides the flexible-array structure's required alignment.
            let mut storage = vec![0usize; capacity + 1];
            if unsafe {
                QueryInformationJobObject(
                    self.handle.as_raw_handle(),
                    JobObjectBasicProcessIdList,
                    storage.as_mut_ptr().cast(),
                    (storage.len() * std::mem::size_of::<usize>()) as u32,
                    std::ptr::null_mut(),
                )
            } != 0
            {
                let list = unsafe { &*storage.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>() };
                // An exiting member leaves the PID list just before the assigned
                // count drops. That snapshot is unfinished, not lost coverage, so
                // read it again. Once coverage is lost, waiting cannot restore it.
                if list.NumberOfAssignedProcesses > list.NumberOfProcessIdsInList
                    && !self.uncertain.load(Ordering::Acquire)
                    && started.elapsed() < SNAPSHOT_SETTLE_WAIT
                {
                    std::thread::sleep(Duration::from_millis(1));
                    continue;
                }
                break storage;
            }
            match unsafe { GetLastError() } {
                ERROR_MORE_DATA | ERROR_INSUFFICIENT_BUFFER => {
                    // A truncated reply still reports how many processes the job holds.
                    let list =
                        unsafe { &*storage.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>() };
                    match grown_snapshot_capacity(capacity, list.NumberOfAssignedProcesses as usize)
                    {
                        Some(next) => capacity = next,
                        None => return Err(CaptureFailure::Coverage),
                    }
                }
                code => {
                    return Err(CaptureFailure::Api(OwnedJobError::Api {
                        step: "QueryInformationJobObject(process list)",
                        code,
                    }))
                }
            }
        };
        let list = unsafe { &*storage.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>() };
        let count = list.NumberOfProcessIdsInList as usize;
        if count > capacity || list.NumberOfAssignedProcesses as usize != count {
            return Err(CaptureFailure::Coverage);
        }
        let ids = unsafe { std::slice::from_raw_parts(list.ProcessIdList.as_ptr(), count) };
        let mut members = self
            .members
            .lock()
            .map_err(|_| CaptureFailure::Api(poisoned()))?;
        // A live member's HANDLE pins its PID against recycling, so a listed PID
        // that is already live is the same lifetime and re-opening it adds no proof.
        let captured: std::collections::HashSet<u32> =
            members.live.keys().map(|&(pid, _)| pid).collect();
        for &pid in ids {
            let pid = u32::try_from(pid).map_err(|_| {
                CaptureFailure::Api(OwnedJobError::State("member pid out of range"))
            })?;
            if pid <= 1 {
                return Err(CaptureFailure::Api(OwnedJobError::State(
                    "reserved member pid",
                )));
            }
            if captured.contains(&pid) {
                continue;
            }
            #[cfg(test)]
            {
                *self.member_opens.lock().unwrap().entry(pid).or_default() += 1;
            }
            let raw = unsafe {
                OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                    0,
                    pid,
                )
            };
            if raw.is_null() {
                // A member can leave between the PID-list snapshot and OpenProcess.
                // That is missing coverage; access/API failures are a different fact.
                return Err(match unsafe { GetLastError() } {
                    ERROR_INVALID_PARAMETER | ERROR_NOT_FOUND => CaptureFailure::Coverage,
                    code => CaptureFailure::Api(OwnedJobError::Api {
                        step: "OpenProcess(member)",
                        code,
                    }),
                });
            }
            let process = unsafe { OwnedHandle::from_raw_handle(raw) };
            let mut member = 0;
            let mut created: FILETIME = unsafe { std::mem::zeroed() };
            let mut exited = created;
            let mut kernel = created;
            let mut user = created;
            if unsafe {
                IsProcessInJob(
                    process.as_raw_handle(),
                    self.handle.as_raw_handle(),
                    &mut member,
                )
            } == 0
            {
                return Err(CaptureFailure::Api(api("IsProcessInJob")));
            }
            if member == 0 {
                return Err(CaptureFailure::Coverage);
            }
            if unsafe {
                GetProcessTimes(
                    process.as_raw_handle(),
                    &mut created,
                    &mut exited,
                    &mut kernel,
                    &mut user,
                )
            } == 0
            {
                return Err(CaptureFailure::Api(api("GetProcessTimes")));
            }
            let key = (
                pid,
                ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64,
            );
            // A retired lifetime left the process list and cannot re-enter it.
            // Seeing it again means the census would count it twice: no proof.
            if members
                .retired_by_pid
                .get(&pid)
                .is_some_and(|&(created, _)| created == key.1)
            {
                return Err(CaptureFailure::Coverage);
            }
            if !members.live.contains_key(&key) {
                if members.live.len() >= MAX_LIVE_MEMBERS {
                    return Err(CaptureFailure::Coverage);
                }
                members.live.insert(key, std::sync::Arc::new(process));
            }
        }
        // Retire members that left the process list and are signaled on their
        // own HANDLE. A delisted member that is not yet signaled (termination can
        // delist before it signals) keeps its HANDLE until a later observation.
        let listed: std::collections::HashSet<usize> = ids.iter().copied().collect();
        let exited: Vec<(u32, u64)> = members
            .live
            .iter()
            .filter(|(&(pid, _), process)| {
                !listed.contains(&(pid as usize))
                    && unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } == WAIT_OBJECT_0
            })
            .map(|(&key, _)| key)
            .collect();
        for key in exited {
            members.live.remove(&key);
            members.retired += 1;
            let retired = members.retired_by_pid.entry(key.0).or_default();
            retired.0 = retired.0.max(key.1);
            retired.1 += 1;
        }
        Ok(())
    }
    pub fn terminate(&self) {
        use std::os::windows::io::AsRawHandle;
        self.observe();
        if unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(
                self.handle.as_raw_handle(),
                1,
            )
        } == 0
        {
            self.fail(api("TerminateJobObject"));
        }
    }
    /// Wait for every captured member until `started + limit`. The members lock
    /// is released before waiting, so a member that never exits cannot pin it.
    fn wait_members(
        &self,
        started: Instant,
        limit: Duration,
    ) -> Result<WaitedMembers, OwnedJobError> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT};
        // One lock acquisition: a concurrent retirement moves a member from live
        // to retired, and reading both together counts it exactly once.
        let (handles, lifetimes_by_pid, retired) = {
            let members = self.members.lock().map_err(|_| poisoned())?;
            let mut lifetimes_by_pid: std::collections::HashMap<u32, usize> = members
                .retired_by_pid
                .iter()
                .map(|(&pid, &(_, count))| (pid, count))
                .collect();
            for &(pid, _) in members.live.keys() {
                *lifetimes_by_pid.entry(pid).or_default() += 1;
            }
            (
                members.live.values().cloned().collect::<Vec<_>>(),
                lifetimes_by_pid,
                members.retired,
            )
        };
        for process in &handles {
            // Zero remaining time still observes an already-exited member.
            let remaining = limit.saturating_sub(started.elapsed());
            let wait_ms = remaining.as_millis().min(u128::from(u32::MAX - 1)) as u32;
            match unsafe {
                windows_sys::Win32::System::Threading::WaitForSingleObject(
                    process.as_raw_handle(),
                    wait_ms,
                )
            } {
                WAIT_OBJECT_0 => {}
                WAIT_TIMEOUT => {
                    return Err(OwnedJobError::Timeout {
                        step: "WaitForSingleObject(member)",
                        waited_ms: started.elapsed().as_millis() as u64,
                    })
                }
                _ => return Err(api("WaitForSingleObject(member)")),
            }
        }
        // Retired members were already waited signaled on their own HANDLE.
        Ok(WaitedMembers {
            count: retired + handles.len(),
            lifetimes_by_pid,
        })
    }
    pub fn settle(&self) -> Result<(), OwnedJobError> {
        self.drain()?.require_verified()
    }
    pub fn drain(&self) -> Result<JobDrain, OwnedJobError> {
        self.drain_within(DRAIN_DEADLINE)
    }
    /// Terminate and wait until the job is empty, but never past `limit`. A
    /// member that cannot be terminated ends the drain with an unverified or
    /// failed result, never a hang and never a proof.
    fn drain_within(&self, limit: Duration) -> Result<JobDrain, OwnedJobError> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::{
            JobObjectBasicAccountingInformation, QueryInformationJobObject,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        };
        let started = Instant::now();
        let mut delivery_deadline = None;
        loop {
            if let Err(error) = self.observe_notifications(0) {
                self.fail(error);
            }
            let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION =
                unsafe { std::mem::zeroed() };
            if unsafe {
                QueryInformationJobObject(
                    self.handle.as_raw_handle(),
                    JobObjectBasicAccountingInformation,
                    &mut accounting as *mut _ as *mut _,
                    std::mem::size_of_val(&accounting) as u32,
                    std::ptr::null_mut(),
                )
            } == 0
            {
                let error = api("QueryInformationJobObject(accounting)");
                self.terminate();
                let _ = self.wait_members(started, limit);
                return Err(error);
            }
            if accounting.ActiveProcesses == 0 {
                // Group accounting alone is not the per-process exit event.
                let members = self.wait_members(started, limit)?;
                if let Some(error) = self.operational_failure.get() {
                    return Err(error.clone());
                }
                let handles_cover = !self.uncertain.load(Ordering::Acquire)
                    && accounting.TotalProcesses as usize == members.count;
                // Job notifications are best-effort and their PIDs can recycle.
                // Only the original private port's fully balanced birth/exit
                // census, reconciled against kernel accounting, can cover a
                // short-lived process that vanished before OpenProcess. An
                // already-waited original HANDLE can independently cover its
                // own missing EXIT packet, only with a unique birth identity.
                // See JOBOBJECT_ASSOCIATE_COMPLETION_PORT and
                // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION in the Windows API.
                // Empty accounting, a NEW/EXIT packet, or elapsed time alone
                // never creates this proof. All captured HANDLE waits still ran.
                if handles_cover || self.notifications_cover(accounting.TotalProcesses, &members)? {
                    return Ok(JobDrain {
                        verified: Ok(VerifiedJobRetirement { _private: () }),
                    });
                }
                let deadline =
                    delivery_deadline.get_or_insert_with(|| Instant::now() + DELIVERY_WAIT);
                if Instant::now() >= *deadline {
                    return Ok(JobDrain {
                        verified: Err(self.census_incomplete(accounting.TotalProcesses, &members)?),
                    });
                }
                if let Err(error) = self.observe_notifications(10) {
                    self.fail(error);
                }
                continue;
            }
            if started.elapsed() >= limit {
                // Keep the first concrete failure (for example a refused
                // TerminateJobObject) over the generic timeout.
                if let Some(error) = self.operational_failure.get() {
                    return Err(error.clone());
                }
                return Ok(JobDrain {
                    verified: Err(OwnedJobError::Timeout {
                        step: "job drain with active processes",
                        waited_ms: started.elapsed().as_millis() as u64,
                    }),
                });
            }
            self.terminate();
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

pub fn create_job() -> io::Result<OwnedHandle> {
    use windows_sys::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const _,
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}

pub fn resume_child(pid: u32) -> io::Result<()> {
    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::Threading::{
            OpenProcess, ResumeThread, PROCESS_QUERY_INFORMATION, THREAD_SUSPEND_RESUME,
        },
    };
    // ntdll walks only this process's thread list. Stable Rust exposes no
    // primary-thread handle, and a machine-wide thread snapshot scales with
    // every thread on the system. The child is ours and unreaped, so its PID is
    // stable here.
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtGetNextThread(
            process: HANDLE,
            thread: HANDLE,
            desired_access: u32,
            handle_attributes: u32,
            flags: u32,
            new_thread: *mut HANDLE,
        ) -> i32;
    }
    const STATUS_NO_MORE_ENTRIES: i32 = 0x8000_001A_u32 as i32;
    unsafe {
        let raw = OpenProcess(PROCESS_QUERY_INFORMATION, 0, pid);
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let process = OwnedHandle::from_raw_handle(raw);
        // A null thread starts at the first thread; the suspended child has
        // only its primary thread, which has not run user code yet.
        let mut raw: HANDLE = std::ptr::null_mut();
        let status = NtGetNextThread(
            process.as_raw_handle(),
            std::ptr::null_mut(),
            THREAD_SUSPEND_RESUME,
            0,
            0,
            &mut raw,
        );
        if status == STATUS_NO_MORE_ENTRIES {
            return Err(io::Error::other("Managed child has no primary thread"));
        }
        if status != 0 || raw.is_null() {
            return Err(io::Error::other("Managed child thread lookup failed"));
        }
        let thread = OwnedHandle::from_raw_handle(raw);
        if ResumeThread(thread.as_raw_handle()) == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(all(test, windows))]
#[path = "windows_job/resume_tests.rs"]
mod resume_tests;

#[cfg(all(test, windows))]
#[path = "windows_job/member_reads_tests.rs"]
mod member_reads_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    use windows_sys::Win32::{Foundation::DuplicateHandle, System::Threading::GetCurrentProcess};
    // WinNT.h job access masks; their windows-sys constants live in the optional
    // SystemServices module, which this application otherwise does not require.
    const QUERY_JOB: u32 = 4;
    const TERMINATE_JOB: u32 = 8;

    #[test]
    #[ignore = "isolated job child; invoked only by owned job API regressions"]
    fn owned_job_api_child() {
        match std::env::var("BYCODA_OWNED_JOB_CHILD_MODE").as_deref() {
            Ok("burst") => {
                let count = std::env::var("BYCODA_OWNED_JOB_CHILD_COUNT")
                    .unwrap()
                    .parse::<usize>()
                    .unwrap();
                // Windows recycles a PID once its last HANDLE closes, and a
                // repeated PID loses the per-PID waited-handle proof branch. Keep
                // each exited descendant's HANDLE open until the burst ends, and detach
                // it so no per-child conhost lifetime (whose PID nobody holds) joins
                // the job. Every descendant still exits before any job snapshot.
                let mut exited = Vec::with_capacity(count);
                for _ in 0..count {
                    let mut child = child_command()
                        .env_remove("BYCODA_OWNED_JOB_CHILD_MODE")
                        .env_remove("BYCODA_OWNED_JOB_CHILD_COUNT")
                        .creation_flags(windows_sys::Win32::System::Threading::DETACHED_PROCESS)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn()
                        .unwrap();
                    assert!(child.wait().unwrap().success());
                    exited.push(child);
                }
                println!("actual completed descendants: {count}");
            }
            Ok("blocked") => {
                println!("owned-job-ready");
                io::stdout().flush().unwrap();
                let mut release = String::new();
                io::stdin().read_line(&mut release).unwrap();
                assert_eq!(release.trim(), "release");
            }
            Ok("hold") => {
                // Keep `count` descendants alive at once, so the job really holds
                // more concurrent members than the first process-list buffer.
                let count = std::env::var("BYCODA_OWNED_JOB_CHILD_COUNT")
                    .unwrap()
                    .parse::<usize>()
                    .unwrap();
                let mut held = Vec::with_capacity(count);
                for _ in 0..count {
                    held.push(
                        child_command()
                            .env("BYCODA_OWNED_JOB_CHILD_MODE", "blocked")
                            .env_remove("BYCODA_OWNED_JOB_CHILD_COUNT")
                            .creation_flags(windows_sys::Win32::System::Threading::DETACHED_PROCESS)
                            .stdin(Stdio::piped())
                            .stdout(Stdio::null())
                            .stderr(Stdio::null())
                            .spawn()
                            .unwrap(),
                    );
                }
                println!("holding {count}");
                io::stdout().flush().unwrap();
                let mut release = String::new();
                io::stdin().read_line(&mut release).unwrap();
                assert_eq!(release.trim(), "release");
                for child in &mut held {
                    child.stdin.take().unwrap().write_all(b"release\n").unwrap();
                }
                for child in &mut held {
                    assert!(child.wait().unwrap().success());
                }
            }
            _ => {}
        }
        println!("actual owned job output");
    }

    fn child_command() -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "windows_job::tests::owned_job_api_child",
                "--ignored",
                "--nocapture",
            ])
            .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command
    }

    fn spawn(job: &OwnedProcessJob) -> std::process::Child {
        job.spawn(&mut child_command()).unwrap()
    }

    fn burst(job: &OwnedProcessJob, count: usize) -> std::process::Output {
        job.spawn(
            child_command()
                .env("BYCODA_OWNED_JOB_CHILD_MODE", "burst")
                .env("BYCODA_OWNED_JOB_CHILD_COUNT", count.to_string()),
        )
        .unwrap()
        .wait_with_output()
        .unwrap()
    }

    fn census(job: &OwnedProcessJob) -> String {
        let notifications = job.notifications.lock().unwrap();
        format!(
            "births={} exits={} active={:?} incomplete={} reason={:?} captured={} uncertain={} \
             latest 256 packets={:?}",
            notifications.births,
            notifications.exits,
            notifications.active,
            notifications.incomplete,
            notifications.incomplete_reason,
            captured(job),
            job.uncertain.load(Ordering::Acquire),
            notifications.observed,
        )
    }

    /// Captured lifetimes, live and retired.
    fn captured(job: &OwnedProcessJob) -> usize {
        let members = job.members.lock().unwrap();
        members.live.len() + members.retired
    }

    fn captured_pids(job: &OwnedProcessJob) -> std::collections::HashSet<u32> {
        let members = job.members.lock().unwrap();
        members
            .live
            .keys()
            .map(|&(pid, _)| pid)
            .chain(members.retired_by_pid.keys().copied())
            .collect()
    }

    fn assert_verified(job: &OwnedProcessJob) {
        let drained = job.drain().unwrap();
        assert!(drained.require_verified().is_ok(), "{}", census(job));
    }

    fn restricted_handle(job: &OwnedProcessJob, rights: u32) -> OwnedHandle {
        let mut duplicate = std::ptr::null_mut();
        assert_ne!(
            unsafe {
                DuplicateHandle(
                    GetCurrentProcess(),
                    job.handle.as_raw_handle(),
                    GetCurrentProcess(),
                    &mut duplicate,
                    rights,
                    0,
                    0,
                )
            },
            0,
            "duplicate private fixture handle"
        );
        unsafe { OwnedHandle::from_raw_handle(duplicate) }
    }

    #[test]
    fn actual_capture_api_failure_stays_failed_after_access_and_child_output_recover() {
        let mut job = OwnedProcessJob::new().unwrap();
        let child = spawn(&job);
        // Real kernel ACCESS_DENIED at the capture query, not a manufactured
        // missing-birth bit. Restore rights afterwards: the old failure persists.
        let restricted = restricted_handle(&job, TERMINATE_JOB);
        let original = std::mem::replace(&mut job.handle, restricted);
        job.observe();
        let restricted = std::mem::replace(&mut job.handle, original);
        drop(restricted);
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains("actual owned job output"));
        job.observe();
        // The first failed call and its OS error survive the later recovery.
        assert_eq!(
            job.drain().err(),
            Some(OwnedJobError::Api {
                step: "QueryInformationJobObject(process list)",
                code: windows_sys::Win32::Foundation::ERROR_ACCESS_DENIED,
            }),
            "an API failure is not only incomplete proof"
        );
        assert_eq!(
            job.settle().unwrap_err().to_string(),
            "Owned process job unavailable: QueryInformationJobObject(process list) failed \
             (os error 5)"
        );
    }

    #[test]
    fn actual_termination_api_failure_cannot_become_settled_after_natural_close() {
        let mut job = OwnedProcessJob::new().unwrap();
        let child = spawn(&job);
        // Query remains available, but TerminateJobObject really fails with this
        // private handle. The original child can still finish normally on its own.
        let restricted = restricted_handle(&job, QUERY_JOB);
        let original = std::mem::replace(&mut job.handle, restricted);
        job.terminate();
        let restricted = std::mem::replace(&mut job.handle, original);
        drop(restricted);
        assert!(child.wait_with_output().unwrap().status.success());
        assert!(matches!(
            job.drain().err(),
            Some(OwnedJobError::Api {
                step: "TerminateJobObject",
                ..
            })
        ));
        assert!(job.settle().is_err());
    }

    #[test]
    fn short_lived_descendants_between_observations_have_original_exit_proof() {
        for attempt in 1..=3 {
            let job = OwnedProcessJob::new().unwrap();
            // Every descendant has already exited before another snapshot is taken.
            // More than the old 64-handle lifetime capacity makes the old polling
            // proof fail deterministically, rather than relying on a timing race.
            // The burst holds exited HANDLEs, so no job PID can recycle mid-burst.
            let output = burst(&job, 80);
            assert!(output.status.success());
            assert!(String::from_utf8_lossy(&output.stdout)
                .contains("actual completed descendants: 80"));
            assert_eq!(captured(&job), 1);
            if job.drain().unwrap().require_verified().is_ok() {
                // The verified receipt reconciles every actual birth against the
                // real kernel total.
                assert!(job.notifications.lock().unwrap().births >= 81);
                return;
            }
            // Windows documents job NEW/EXIT packets as best-effort. A dropped
            // EXIT leaves an uncaptured PID active; a dropped NEW makes its EXIT
            // unmatched. Both are correctly unverified, never a false proof. With
            // HANDLEs held no other branch is legitimate, so anything else fails.
            let lost_packet = matches!(
                job.notifications.lock().unwrap().incomplete_reason,
                None | Some("EXIT for an inactive pid")
            );
            assert!(
                lost_packet && attempt < 3,
                "attempt {attempt}: {}",
                census(&job)
            );
        }
    }

    #[test]
    fn completed_original_cannot_retire_or_certify_a_running_sibling() {
        let original = OwnedProcessJob::new().unwrap();
        let sibling_job = OwnedProcessJob::new().unwrap();
        let mut sibling = sibling_job
            .spawn(
                child_command()
                    .env("BYCODA_OWNED_JOB_CHILD_MODE", "blocked")
                    .stdin(Stdio::piped()),
            )
            .unwrap();
        let mut sibling_output = BufReader::new(sibling.stdout.take().unwrap());
        let mut line = String::new();
        loop {
            line.clear();
            assert_ne!(sibling_output.read_line(&mut line).unwrap(), 0);
            if line.contains("owned-job-ready") {
                break;
            }
        }
        assert!(burst(&original, 3).status.success());
        assert_verified(&original);
        assert!(sibling.try_wait().unwrap().is_none());
        assert!(!sibling_job.notifications.lock().unwrap().covers(1));
        sibling
            .stdin
            .take()
            .unwrap()
            .write_all(b"release\n")
            .unwrap();
        assert!(sibling.wait().unwrap().success());
        assert_verified(&sibling_job);
    }

    #[test]
    fn empty_job_with_missing_kernel_notifications_stays_unverified() {
        use windows_sys::Win32::System::IO::GetQueuedCompletionStatus;
        let job = OwnedProcessJob::new().unwrap();
        assert!(burst(&job, 3).status.success());
        // Actually remove queued kernel packets without recording them. A zero
        // active-process count cannot hide this missing per-lifetime evidence.
        let notifications = job.notifications.lock().unwrap();
        let mut discarded = 0;
        loop {
            let mut message = 0;
            let mut key = 0;
            let mut value = std::ptr::null_mut();
            if unsafe {
                GetQueuedCompletionStatus(
                    notifications.port.as_raw_handle(),
                    &mut message,
                    &mut key,
                    &mut value,
                    0,
                )
            } == 0
            {
                break;
            }
            discarded += 1;
        }
        drop(notifications);
        assert!(discarded > 0);
        // Incomplete proof names the bounded wait and the census, not an API.
        let error = job.drain().unwrap().require_verified().unwrap_err();
        assert!(
            matches!(
                &error,
                OwnedJobError::CensusIncomplete { waited_ms: 1000, census }
                    if census.contains(" lifetimes, ") && census.contains(" births, ")
            ),
            "{error}"
        );
        assert!(error
            .to_string()
            .starts_with("Owned process job unavailable: census incomplete after 1000 ms ("));
        assert!(job.settle().is_err());
    }

    #[test]
    fn ownership_and_waited_exit_proof_survive_a_different_observer_thread() {
        let job = std::sync::Arc::new(OwnedProcessJob::new().unwrap());
        let observed = job.clone();
        let observer = std::thread::spawn(move || {
            assert!(burst(&observed, 3).status.success());
            observed.observe();
            std::thread::current().id()
        })
        .join()
        .unwrap();
        let drainer = std::thread::spawn(move || {
            assert_verified(&job);
            std::thread::current().id()
        })
        .join()
        .unwrap();
        assert_ne!(observer, drainer);
    }

    #[test]
    fn a_missing_uncaptured_exit_cannot_borrow_another_waited_process() {
        use windows_sys::Win32::System::{
            SystemServices::JOB_OBJECT_MSG_EXIT_PROCESS, IO::GetQueuedCompletionStatus,
        };
        let job = OwnedProcessJob::new().unwrap();
        assert!(burst(&job, 3).status.success());
        let captured = captured_pids(&job);
        let mut notifications = job.notifications.lock().unwrap();
        let mut dropped = None;
        loop {
            let mut message = 0;
            let mut key = 0;
            let mut value = std::ptr::null_mut();
            if unsafe {
                GetQueuedCompletionStatus(
                    notifications.port.as_raw_handle(),
                    &mut message,
                    &mut key,
                    &mut value,
                    0,
                )
            } == 0
            {
                break;
            }
            assert_eq!(key, (&*notifications.key as *const u8) as usize);
            let pid = value as usize as u32;
            if dropped.is_none()
                && message == JOB_OBJECT_MSG_EXIT_PROCESS
                && !captured.contains(&pid)
            {
                dropped = Some(pid);
            } else {
                notifications.record(message, value as usize);
            }
        }
        drop(notifications);
        let dropped = dropped.expect("actual uncaptured descendant EXIT removed");
        assert!(job.drain().unwrap().require_verified().is_err());
        assert!(!captured_pids(&job).contains(&dropped));
    }

    #[test]
    fn snapshot_buffer_grows_past_the_assigned_count_and_stops_at_its_ceiling() {
        assert_eq!(grown_snapshot_capacity(64, 70), Some(128));
        assert_eq!(grown_snapshot_capacity(64, 500), Some(500 + SNAPSHOT_SLACK));
        assert_eq!(
            grown_snapshot_capacity(64, usize::MAX),
            Some(MAX_SNAPSHOT_MEMBERS)
        );
        assert_eq!(grown_snapshot_capacity(MAX_SNAPSHOT_MEMBERS, 1), None);
        // Every retry strictly grows, so the capture loop cannot spin.
        let mut capacity = INITIAL_SNAPSHOT_MEMBERS;
        while let Some(next) = grown_snapshot_capacity(capacity, 0) {
            assert!(next > capacity);
            capacity = next;
        }
        assert_eq!(capacity, MAX_SNAPSHOT_MEMBERS);
    }

    #[test]
    fn more_concurrent_members_than_the_first_buffer_are_captured_and_still_verified() {
        let job = OwnedProcessJob::new().unwrap();
        let count = INITIAL_SNAPSHOT_MEMBERS + 8;
        let mut holder = job
            .spawn(
                child_command()
                    .env("BYCODA_OWNED_JOB_CHILD_MODE", "hold")
                    .env("BYCODA_OWNED_JOB_CHILD_COUNT", count.to_string())
                    .stdin(Stdio::piped()),
            )
            .unwrap();
        let mut output = BufReader::new(holder.stdout.take().unwrap());
        let mut line = String::new();
        loop {
            line.clear();
            assert_ne!(
                output.read_line(&mut line).unwrap(),
                0,
                "holder exited early"
            );
            if line.contains("holding") {
                break;
            }
        }
        // Every descendant is alive now: the old 64-entry buffer reported a
        // coverage gap here and withheld the proof for the whole session.
        job.observe();
        assert!(
            !job.uncertain.load(Ordering::Acquire),
            "capture reported a gap: {}",
            census(&job)
        );
        assert!(job.operational_failure.get().is_none());
        assert!(job.members.lock().unwrap().live.len() > INITIAL_SNAPSHOT_MEMBERS);
        holder
            .stdin
            .take()
            .unwrap()
            .write_all(b"release\n")
            .unwrap();
        assert!(holder.wait().unwrap().success());
        assert_verified(&job);
    }

    #[test]
    fn member_wait_is_bounded_and_does_not_hold_the_members_lock() {
        let job = OwnedProcessJob::new().unwrap();
        let mut member = job
            .spawn(
                child_command()
                    .env("BYCODA_OWNED_JOB_CHILD_MODE", "blocked")
                    .stdin(Stdio::piped()),
            )
            .unwrap();
        job.observe();
        let started = Instant::now();
        std::thread::scope(|scope| {
            let waiter = scope.spawn(|| job.wait_members(started, Duration::from_millis(1500)));
            // Give the waiter time to block on the live member, then take the lock.
            std::thread::sleep(Duration::from_millis(150));
            assert!(
                job.members.try_lock().is_ok(),
                "waiting on a member must not hold the members lock"
            );
            assert!(matches!(
                waiter.join().unwrap(),
                Err(OwnedJobError::Timeout {
                    step: "WaitForSingleObject(member)",
                    ..
                })
            ));
            assert!(started.elapsed() < Duration::from_secs(10));
        });
        assert!(member.try_wait().unwrap().is_none(), "member really lived");
        member
            .stdin
            .take()
            .unwrap()
            .write_all(b"release\n")
            .unwrap();
        assert!(member.wait().unwrap().success());
        assert_verified(&job);
    }

    #[test]
    fn drain_gives_up_at_its_deadline_when_a_member_cannot_be_terminated() {
        let mut job = OwnedProcessJob::new().unwrap();
        let mut member = job
            .spawn(
                child_command()
                    .env("BYCODA_OWNED_JOB_CHILD_MODE", "blocked")
                    .stdin(Stdio::piped()),
            )
            .unwrap();
        // A query-only handle makes TerminateJobObject really fail with access
        // denied, so the member keeps running exactly like an unkillable one.
        let restricted = restricted_handle(&job, QUERY_JOB);
        let original = std::mem::replace(&mut job.handle, restricted);
        let started = Instant::now();
        let drained = job.drain_within(Duration::from_millis(300));
        let restricted = std::mem::replace(&mut job.handle, original);
        drop(restricted);
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "drain must end at its deadline, not wait on the member"
        );
        assert!(member.try_wait().unwrap().is_none(), "member really lived");
        let failure = drained.as_ref().err();
        assert!(
            matches!(
                failure,
                Some(OwnedJobError::Api {
                    step: "TerminateJobObject",
                    ..
                })
            ),
            "{failure:?}"
        );
        member
            .stdin
            .take()
            .unwrap()
            .write_all(b"release\n")
            .unwrap();
        assert!(member.wait().unwrap().success());
    }

    #[test]
    fn a_pid_repeated_after_its_exit_is_counted_without_poisoning_the_census() {
        use windows_sys::Win32::System::SystemServices::{
            JOB_OBJECT_MSG_EXIT_PROCESS as EXIT, JOB_OBJECT_MSG_NEW_PROCESS as NEW,
        };
        // Synthetic packets on a private port: record() only correlates PIDs.
        let pid = 0x7fff_fff0usize;
        let job = OwnedProcessJob::new().unwrap();
        let mut balanced = job.notifications.lock().unwrap();
        for message in [NEW, EXIT, NEW, EXIT] {
            balanced.record(message, pid);
        }
        assert!(balanced.covers(2), "two recycled lifetimes both exited");
        assert!(!balanced.covers(3), "a missing birth still withholds proof");
        drop(balanced);

        let job = OwnedProcessJob::new().unwrap();
        let mut lost_exit = job.notifications.lock().unwrap();
        for message in [NEW, EXIT, NEW] {
            lost_exit.record(message, pid);
        }
        assert!(!lost_exit.covers(2));
        // The PID has two lifetimes, so one waited handle cannot cover its EXIT.
        let waited = WaitedMembers {
            count: 1,
            lifetimes_by_pid: [(pid as u32, 1)].into_iter().collect(),
        };
        assert!(!lost_exit.covers_with_waits(2, &waited));
        drop(lost_exit);

        let job = OwnedProcessJob::new().unwrap();
        let mut overlapping = job.notifications.lock().unwrap();
        for message in [NEW, NEW, EXIT] {
            overlapping.record(message, pid);
        }
        assert_eq!(overlapping.incomplete_reason, Some("NEW for an active pid"));
    }

    #[test]
    fn timeout_error_names_its_step_and_wait() {
        let error = OwnedJobError::Timeout {
            step: "job drain with active processes",
            waited_ms: 10_000,
        };
        assert_eq!(
            error.to_string(),
            "Owned process job unavailable: job drain with active processes timed out after \
             10000 ms"
        );
    }
}
