use super::*;

// A permit follows physical work through reply I/O, even if its observer times out.
// Nothing waits for one: the poll loop must keep beating the Host while every permit is held.
struct PhysicalSlots {
    available: Mutex<usize>,
}
struct Permit(Arc<PhysicalSlots>);
impl PhysicalSlots {
    fn new(limit: usize) -> Self {
        Self {
            available: Mutex::new(limit),
        }
    }
    fn try_acquire(self: &Arc<Self>) -> Option<Permit> {
        let mut available = self.available.lock().unwrap_or_else(|e| e.into_inner());
        if *available == 0 {
            return None;
        }
        *available -= 1;
        Some(Permit(self.clone()))
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        let mut available = self.0.available.lock().unwrap_or_else(|e| e.into_inner());
        *available += 1;
    }
}

/// Settles a request the desktop cannot start now. The Host never re-offers a claimed request,
/// so it is answered at once instead of waiting for its relay deadline.
/// The bracketed code is mapped by the Host's relay `finish` to `DESKTOP_RELAY_BUSY`.
const BUSY_ERROR: &str = "[DESKTOP_RELAY_BUSY] Desktop is busy with other requests. Retry shortly.";
/// Settles a request when one target already reached its pending approval queue limit.
/// Other targets remain unaffected and can still use free physical slots.
const TARGET_BUSY_ERROR: &str =
    "[DESKTOP_RELAY_BUSY] Too many pending approvals for this target. Retry shortly.";
/// Settles a request whose handler unwound unexpectedly so the Host does not wait until deadline.
const HANDLER_PANIC_ERROR: &str = "Desktop request handler failed unexpectedly";
/// Maximum concurrent physical relay workers across all targets.
const PHYSICAL_SLOTS: usize = 8;
/// Maximum queued requests waiting behind one target's active request (1 active + 7 queued = 8).
const MAX_QUEUED_PER_TARGET: usize = 7;
/// Busy replies queued for the settlement worker. Overflow is answered on its own short-lived
/// thread, so the poll loop never stalls and no claimed request waits for its Host deadline.
const BUSY_QUEUE: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BusyKind {
    Global,
    Target,
}

impl BusyKind {
    fn error_message(self) -> &'static str {
        match self {
            Self::Global => BUSY_ERROR,
            Self::Target => TARGET_BUSY_ERROR,
        }
    }
}

enum ScheduledWork<T> {
    Direct {
        permit: Permit,
        item: T,
    },
    Target {
        key: String,
        permit: Permit,
        first: T,
    },
}

/// Schedules relay requests per target before consuming physical slots.
///
/// Each active target holds at most one physical permit and drains its FIFO queue in delivery
/// order, so a burst for one target cannot exhaust physical slots for other targets or let a
/// later request overtake an earlier one while it prepares context.
struct RelayScheduler<T> {
    slots: Arc<PhysicalSlots>,
    max_queued_per_target: usize,
    lanes: Mutex<std::collections::HashMap<String, std::collections::VecDeque<T>>>,
}

impl<T> RelayScheduler<T> {
    fn new(slots: Arc<PhysicalSlots>, max_queued_per_target: usize) -> Self {
        Self {
            slots,
            max_queued_per_target,
            lanes: Mutex::new(std::collections::HashMap::new()),
        }
    }

    /// Assigns delivery turns without blocking. Targeted requests queue behind their active
    /// target before taking another physical slot; untargeted or idle-target requests take a
    /// physical slot immediately or come back refused.
    fn schedule(
        &self,
        items: Vec<T>,
        key_of: impl Fn(&T) -> Option<String>,
    ) -> (Vec<ScheduledWork<T>>, Vec<(BusyKind, T)>) {
        let mut started = Vec::new();
        let mut refused = Vec::new();
        for item in items {
            if let Some(key) = key_of(&item) {
                let mut lanes = self.lanes.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(pending) = lanes.get_mut(&key) {
                    if pending.len() >= self.max_queued_per_target {
                        refused.push((BusyKind::Target, item));
                    } else {
                        pending.push_back(item);
                    }
                    continue;
                }
                match self.slots.try_acquire() {
                    Some(permit) => {
                        lanes.insert(key.clone(), std::collections::VecDeque::new());
                        started.push(ScheduledWork::Target {
                            key,
                            permit,
                            first: item,
                        });
                    }
                    None => refused.push((BusyKind::Global, item)),
                }
            } else {
                match self.slots.try_acquire() {
                    Some(permit) => started.push(ScheduledWork::Direct { permit, item }),
                    None => refused.push((BusyKind::Global, item)),
                }
            }
        }
        (started, refused)
    }

    fn next_or_finish(&self, key: &str, permit: Permit) -> Option<(T, Permit)> {
        let mut lanes = self.lanes.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(pending) = lanes.get_mut(key) {
            if let Some(next) = pending.pop_front() {
                return Some((next, permit));
            }
        }
        lanes.remove(key);
        // Release the slot before unlocking `lanes` so a newly arriving request for this target
        // cannot observe the lane absent while its permit is still held.
        drop(permit);
        None
    }

    fn prune_queued(&self, keep: impl Fn(&T) -> Result<(), String>) -> Vec<(T, String)> {
        let mut lanes = self.lanes.lock().unwrap_or_else(|e| e.into_inner());
        let mut dropped = Vec::new();
        for pending in lanes.values_mut() {
            let mut retained = std::collections::VecDeque::with_capacity(pending.len());
            while let Some(item) = pending.pop_front() {
                match keep(&item) {
                    Ok(()) => retained.push_back(item),
                    Err(error) => dropped.push((item, error)),
                }
            }
            *pending = retained;
        }
        dropped
    }

    fn abandon(&self, key: &str) -> Vec<T> {
        let mut lanes = self.lanes.lock().unwrap_or_else(|e| e.into_inner());
        lanes
            .remove(key)
            .map(|pending| pending.into_iter().collect())
            .unwrap_or_default()
    }
}

struct TargetLaneGuard<T, P: Fn(T, &'static str)> {
    scheduler: Arc<RelayScheduler<T>>,
    key: String,
    on_panic: Arc<P>,
    armed: bool,
}

impl<T, P: Fn(T, &'static str)> Drop for TargetLaneGuard<T, P> {
    fn drop(&mut self) {
        if self.armed {
            for item in self.scheduler.abandon(&self.key) {
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    (self.on_panic)(item, HANDLER_PANIC_ERROR);
                }));
            }
        }
    }
}

fn run_isolated<T, F, P>(item: T, run: &F, on_panic: &P)
where
    F: Fn(&T),
    P: Fn(T, &'static str),
{
    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(&item))).is_err();
    if panicked {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            on_panic(item, HANDLER_PANIC_ERROR);
        }));
    }
}

fn dispatch_scheduled<T, F, P>(
    scheduler: &Arc<RelayScheduler<T>>,
    started: Vec<ScheduledWork<T>>,
    run: Arc<F>,
    on_panic: Arc<P>,
) -> Vec<std::thread::JoinHandle<()>>
where
    T: Send + 'static,
    F: Fn(&T) + Send + Sync + 'static,
    P: Fn(T, &'static str) + Send + Sync + 'static,
{
    let mut handles = Vec::new();
    for work in started {
        match work {
            ScheduledWork::Direct { permit, item } => {
                let run = run.clone();
                let on_panic = on_panic.clone();
                handles.push(std::thread::spawn(move || {
                    let _permit = permit;
                    run_isolated(item, &*run, &*on_panic);
                }));
            }
            ScheduledWork::Target { key, permit, first } => {
                let scheduler = scheduler.clone();
                let run = run.clone();
                let on_panic = on_panic.clone();
                handles.push(std::thread::spawn(move || {
                    let mut guard = TargetLaneGuard {
                        scheduler: scheduler.clone(),
                        key: key.clone(),
                        on_panic: on_panic.clone(),
                        armed: true,
                    };
                    let mut current = (first, permit);
                    loop {
                        let (item, permit) = current;
                        run_isolated(item, &*run, &*on_panic);
                        match scheduler.next_or_finish(&key, permit) {
                            Some(next) => current = next,
                            None => {
                                guard.armed = false;
                                break;
                            }
                        }
                    }
                }));
            }
        }
    }
    handles
}

/// A claimed request owned by the take that issued it.
struct RelayJob {
    request: Value,
    issuer: Arc<crate::remote::NativeServiceChannel>,
    taken: Arc<crate::remote::NativeServiceReply>,
}

/// A claimed request settled immediately with an error (capacity refusal or expiry while queued).
struct SettlementJob {
    job: RelayJob,
    error: String,
}

/// Hands refused requests to the settlement worker without blocking; returns, in order, the
/// jobs it could not queue (full or closed) so the caller still answers each one at once.
fn queue_busy<T>(queue: &std::sync::mpsc::SyncSender<T>, jobs: Vec<T>) -> Vec<T> {
    let mut overflow = Vec::new();
    for job in jobs {
        match queue.try_send(job) {
            Ok(()) => {}
            Err(std::sync::mpsc::TrySendError::Full(job))
            | Err(std::sync::mpsc::TrySendError::Disconnected(job)) => overflow.push(job),
        }
    }
    overflow
}

/// Answers a refused or expired queued request with its error.
fn settle_error(settlement: SettlementJob) {
    let reply = settlement
        .job
        .taken
        .project(|_| Ok(json!({"id": settlement.job.request["id"], "error": settlement.error})));
    deliver_finish(&settlement.job.request, &settlement.job.issuer, reply);
}

fn check_queued_job_alive(job: &RelayJob, now: u64) -> Result<(), String> {
    job.taken.check()?;
    if !job.issuer.is_current()
        || job.request["environmentId"].as_str() != Some(job.issuer.environment_id())
    {
        return Err("Desktop request issuer changed or does not match this request".into());
    }
    if job.request["deadline"]
        .as_u64()
        .is_none_or(|deadline| deadline <= now)
    {
        return Err("Desktop request expired".into());
    }
    Ok(())
}

/// Delivers a reply to the issuer that handed out the request, logging a lost finish.
fn deliver_finish(
    request: &Value,
    issuer: &Arc<crate::remote::NativeServiceChannel>,
    reply: Result<Value, String>,
) {
    // A completed job is returned only to its original issuer.
    // Preparation admits this bounded original forwarding;
    // all original replies remain owned through settlement.
    // A lost finish leaves the Host waiting for its relay deadline.
    let finished =
        reply.and_then(|reply| issuer.project("conversation.desktop.finish", reply, |_| Ok(())));
    if let Err(error) = finished {
        log::warn!(
            "[desktop relay] {} result was not delivered: {error}",
            request["action"].as_str().unwrap_or("request")
        );
    }
}

/// Poll cadence: answers stay quick while agents are using desktop tools,
/// idle polling slows down in steps to 15 s (the caller keeps 2 s while a
/// provider session holds a conversation grant), and an unreachable or
/// unpaired host backs off to 30 s. The host marks the desktop offline after
/// `DESKTOP_RELAY_STALE_MS` (host/conversation/conversation-desktop-relay.ts), which must stay
/// above the longest delay returned here.
pub(super) fn next_poll_delay(
    failures: u32,
    since_request: std::time::Duration,
) -> std::time::Duration {
    use std::time::Duration;
    if failures > 0 {
        return Duration::from_secs(1u64 << failures.min(5)).min(Duration::from_secs(30));
    }
    if since_request < Duration::from_secs(60) {
        Duration::from_secs(1)
    } else if since_request < Duration::from_secs(300) {
        Duration::from_secs(2)
    } else if since_request < Duration::from_secs(1800) {
        Duration::from_secs(5)
    } else {
        Duration::from_secs(15)
    }
}

/// Hold an idle take this long on a Host that advertises
/// `native.services.conversation.desktop.take.wait.v1`. Matches the Host's
/// `DESKTOP_TAKE_WAIT_MS` and stays under its 45 s stale window.
const TAKE_WAIT_MS: u64 = 25_000;

/// Delay before the next take. A take that the Host held (or that returned requests)
/// has already waited on the Host, so the next one follows at once; other takes use the
/// idle steps.
fn take_delay(
    prompt: bool,
    failures: u32,
    since_request: std::time::Duration,
) -> std::time::Duration {
    if prompt {
        return std::time::Duration::ZERO;
    }
    next_poll_delay(failures, since_request)
}

static RELAY_STOPPED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Tells the relay threads to leave their loops; called once from the exit teardown.
pub(crate) fn stop_desktop_relay() {
    RELAY_STOPPED.store(true, std::sync::atomic::Ordering::Release);
}

fn relay_stopped() -> bool {
    RELAY_STOPPED.load(std::sync::atomic::Ordering::Acquire)
}

pub(crate) fn start_desktop_relay(app: AppHandle) {
    let mut failures = 0u32;
    let mut last_request = std::time::Instant::now();
    // Busy and pruned replies are network I/O, so they leave the poll thread: it must reach the next take.
    let (busy_queue, busy_jobs) = std::sync::mpsc::sync_channel::<SettlementJob>(BUSY_QUEUE);
    std::thread::spawn(move || {
        for job in busy_jobs {
            settle_error(job);
        }
    });
    std::thread::spawn(move || {
        static SLOTS: OnceLock<Arc<PhysicalSlots>> = OnceLock::new();
        let slots = SLOTS
            .get_or_init(|| Arc::new(PhysicalSlots::new(PHYSICAL_SLOTS)))
            .clone();
        let scheduler = Arc::new(RelayScheduler::<RelayJob>::new(
            slots,
            MAX_QUEUED_PER_TARGET,
        ));
        let mut channel: Option<Arc<crate::remote::NativeServiceChannel>> = None;
        loop {
            if relay_stopped() {
                return;
            }
            if channel
                .as_ref()
                .is_some_and(|channel| !channel.is_current())
            {
                channel = None;
            }
            let selected = match channel.as_ref() {
                Some(channel) => Ok(channel.clone()),
                None => crate::remote::NativeServiceChannel::connect(&app).inspect(|selected| {
                    channel = Some(selected.clone());
                }),
            };
            let taken = selected.and_then(|issuer| {
                // An older Host rejects the wait key, so it only receives the bare take.
                let waits = issuer.supports_desktop_take_wait();
                let params = if waits {
                    json!({ "waitMs": TAKE_WAIT_MS })
                } else {
                    json!({})
                };
                let started = std::time::Instant::now();
                let reply = Arc::new(issuer.request("conversation.desktop.take", params)?);
                let waited = started.elapsed();
                let requests = reply.project(|requests| {
                    Ok(requests
                        .as_array()
                        .map(|requests| requests.to_vec())
                        .unwrap_or_default())
                })?;
                Ok((issuer, reply, requests, waits, waited))
            });
            failures = if taken.is_ok() {
                0
            } else {
                failures.saturating_add(1)
            };
            let mut prompt = false;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            let mut settlements: Vec<SettlementJob> = scheduler
                .prune_queued(|job| check_queued_job_alive(job, now))
                .into_iter()
                .map(|(job, error)| SettlementJob { job, error })
                .collect();
            if let Ok((issuer, taken, requests, waits, waited)) = taken {
                // Re-arm at once only after a take that returned requests or waited out most of
                // its hold. An empty early reply is paced by the idle steps, so it cannot spin.
                prompt = waits
                    && (!requests.is_empty()
                        || waited >= std::time::Duration::from_millis(TAKE_WAIT_MS / 2));
                if !requests.is_empty() {
                    last_request = std::time::Instant::now();
                }
                // Never wait for a permit here: parked on one, this loop would stop polling and
                // the Host would mark the desktop offline while every slot is held.
                let jobs: Vec<RelayJob> = requests
                    .into_iter()
                    .map(|request| RelayJob {
                        request,
                        issuer: issuer.clone(),
                        taken: taken.clone(),
                    })
                    .collect();
                let (started, refused) =
                    scheduler.schedule(jobs, |job| owner_approval::relay_target_key(&job.request));
                let worker_app = app.clone();
                let _ = dispatch_scheduled(
                    &scheduler,
                    started,
                    Arc::new(move |job: &RelayJob| {
                        let result = execute_desktop_request(
                            &worker_app,
                            &job.request,
                            &job.issuer,
                            &job.taken,
                        );
                        let reply = match &result {
                            Ok(outcome) => outcome.finish_payload(&job.request["id"], &job.taken),
                            Err(error) => job
                                .taken
                                .project(|_| Ok(json!({"id": job.request["id"], "error": error}))),
                        };
                        deliver_finish(&job.request, &job.issuer, reply);
                        drop(result);
                    }),
                    Arc::new(|job: RelayJob, error: &'static str| {
                        settle_error(SettlementJob {
                            job,
                            error: error.to_string(),
                        });
                    }),
                );
                settlements.extend(refused.into_iter().map(|(kind, job)| SettlementJob {
                    job,
                    error: kind.error_message().to_string(),
                }));
            }
            if !settlements.is_empty() {
                let overflow = queue_busy(&busy_queue, settlements);
                // A full settlement queue must not leave a claimed request waiting for its Host
                // deadline: answer the whole overflow batch serially on one aside thread, so
                // threads stay bounded per poll.
                if !overflow.is_empty() {
                    std::thread::spawn(move || {
                        for job in overflow {
                            settle_error(job);
                        }
                    });
                }
            }
            std::thread::sleep(take_delay(prompt, failures, last_request.elapsed()));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn held_takes_rearm_at_once_and_other_takes_keep_idle_steps() {
        use std::time::Duration;
        assert_eq!(take_delay(true, 0, Duration::ZERO), Duration::ZERO);
        assert_eq!(take_delay(false, 0, Duration::ZERO), Duration::from_secs(1));
        assert_eq!(
            take_delay(false, 0, Duration::from_secs(600)),
            Duration::from_secs(5)
        );
        assert_eq!(take_delay(false, 2, Duration::ZERO), Duration::from_secs(4));
        // A failed take never re-arms, however long it ran.
        assert_eq!(take_delay(false, 3, Duration::ZERO), Duration::from_secs(8));
        assert!(Duration::from_millis(TAKE_WAIT_MS) < Duration::from_secs(45));
    }

    #[test]
    fn stop_desktop_relay_ends_the_relay_loops() {
        stop_desktop_relay();
        assert!(relay_stopped());
    }

    #[test]
    fn physical_slots_remain_held_until_work_exits() {
        let slots = Arc::new(PhysicalSlots::new(1));
        let permit = slots.try_acquire().unwrap();
        assert!(slots.try_acquire().is_none());
        drop(permit);
        assert!(slots.try_acquire().is_some());
    }

    #[test]
    fn admit_never_waits_when_every_permit_is_held() {
        let slots = Arc::new(PhysicalSlots::new(2));
        let held: Vec<_> = (0..2).map(|_| slots.try_acquire().unwrap()).collect();
        // A parked poll thread would never return; run it aside and require a prompt answer.
        let (sent, received) = std::sync::mpsc::channel();
        let scheduler = RelayScheduler::new(slots.clone(), MAX_QUEUED_PER_TARGET);
        let thread = std::thread::spawn(move || {
            let (started, refused) = scheduler.schedule(vec![1, 2, 3], |_| None);
            let busy: Vec<_> = refused.into_iter().map(|(_, item)| item).collect();
            sent.send((started.len(), busy)).unwrap();
        });
        let (started, busy) = received
            .recv_timeout(std::time::Duration::from_secs(1))
            .expect("schedule parked on a permit while capacity was full");
        thread.join().unwrap();
        assert_eq!(started, 0);
        assert_eq!(busy, vec![1, 2, 3]);
        drop(held);
    }

    #[test]
    fn admit_keeps_capacity_bounded_and_serves_earlier_requests_first() {
        let slots = Arc::new(PhysicalSlots::new(3));
        let scheduler = RelayScheduler::new(slots.clone(), MAX_QUEUED_PER_TARGET);
        let (started, refused) = scheduler.schedule(vec!["a", "b", "c", "d", "e"], |_| None);
        let served: Vec<_> = started
            .iter()
            .map(|work| match work {
                ScheduledWork::Direct { item, .. } => *item,
                ScheduledWork::Target { first, .. } => *first,
            })
            .collect();
        let busy: Vec<_> = refused.into_iter().map(|(_, item)| item).collect();
        assert_eq!(served, vec!["a", "b", "c"]);
        assert_eq!(busy, vec!["d", "e"]);
        assert!(slots.try_acquire().is_none());
        // A permit freed by finished work admits the next batch.
        drop(started);
        let (started, refused) = scheduler.schedule(vec!["f", "g", "h", "i"], |_| None);
        let busy: Vec<_> = refused.into_iter().map(|(_, item)| item).collect();
        assert_eq!(started.len(), 3);
        assert_eq!(busy, vec!["i"]);
    }

    #[test]
    fn busy_queue_overflow_never_blocks_and_is_returned_to_be_answered() {
        let (queue, jobs) = std::sync::mpsc::sync_channel::<u32>(2);
        // Jobs the full queue cannot take come back, in order, so none is dropped.
        assert_eq!(queue_busy(&queue, vec![1, 2, 3, 4]), vec![3, 4]);
        assert_eq!(jobs.try_iter().collect::<Vec<_>>(), vec![1, 2]);
        // A closed worker also hands the job back instead of panicking or parking.
        drop(jobs);
        assert_eq!(queue_busy(&queue, vec![5]), vec![5]);
    }

    #[test]
    fn ninth_concurrent_claim_is_answered_busy_at_once_not_dropped() {
        let slots = Arc::new(PhysicalSlots::new(PHYSICAL_SLOTS));
        let scheduler = RelayScheduler::new(slots, MAX_QUEUED_PER_TARGET);
        let requests: Vec<u32> = (1..=9).collect();
        let (started, refused) = scheduler.schedule(requests, |_| None);
        assert_eq!(started.len(), PHYSICAL_SLOTS);
        assert_eq!(refused, vec![(BusyKind::Global, 9)]);
        // Even with the settlement queue full, the claim is handed back for an immediate answer.
        let (queue, _jobs) = std::sync::mpsc::sync_channel::<(BusyKind, u32)>(0);
        assert_eq!(queue_busy(&queue, refused), vec![(BusyKind::Global, 9)]);
    }

    #[test]
    fn busy_error_carries_the_code_the_host_maps_and_names_the_retry() {
        for message in [BUSY_ERROR, TARGET_BUSY_ERROR] {
            assert!(message.starts_with("[DESKTOP_RELAY_BUSY] "));
            assert!(!message.to_lowercase().contains("offline"));
            assert!(message.contains("Retry"));
        }
        assert!(BUSY_ERROR.contains("busy"));
        assert!(TARGET_BUSY_ERROR.contains("this target"));
    }

    #[test]
    fn same_target_requests_are_shown_in_delivery_order_when_first_loads_context() {
        use std::time::Duration;
        let slots = Arc::new(PhysicalSlots::new(PHYSICAL_SLOTS));
        let scheduler = Arc::new(RelayScheduler::<Value>::new(slots, MAX_QUEUED_PER_TARGET));
        let req1 = json!({
            "id": "r1",
            "action": "inbox.write.authorize",
            "environmentId": "env-1",
            "sessionId": "session-a",
            "input": { "operation": { "action": "comment", "inReplyTo": "c-1" } }
        });
        let req2 = json!({
            "id": "r2",
            "action": "inbox.write.authorize",
            "environmentId": "env-1",
            "sessionId": "session-a",
            "input": { "operation": { "action": "comment" } }
        });
        let req_other = json!({
            "id": "other",
            "action": "inbox.write.authorize",
            "environmentId": "env-1",
            "sessionId": "session-b",
            "input": { "operation": { "action": "comment" } }
        });
        let (started, refused) = scheduler.schedule(
            vec![req1, req2, req_other],
            owner_approval::relay_target_key,
        );
        assert!(refused.is_empty());

        let (ctx_entered_tx, ctx_entered_rx) = std::sync::mpsc::channel();
        let (ctx_release_tx, ctx_release_rx) = std::sync::mpsc::channel();
        let ctx_release_rx = Arc::new(Mutex::new(ctx_release_rx));
        let (shown_tx, shown_rx) = std::sync::mpsc::channel();
        let (other_tx, other_rx) = std::sync::mpsc::channel();
        let handles = dispatch_scheduled(
            &scheduler,
            started,
            Arc::new(move |request: &Value| {
                let id = request["id"].as_str().unwrap().to_string();
                if id == "other" {
                    other_tx.send(id).unwrap();
                    return;
                }
                if id == "r1" {
                    ctx_entered_tx.send(()).unwrap();
                    ctx_release_rx.lock().unwrap().recv().unwrap();
                }
                shown_tx.send(id).unwrap();
            }),
            Arc::new(|_, _| {}),
        );

        ctx_entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        // Independent target is served immediately while target A's first request loads context.
        assert_eq!(
            other_rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            "other"
        );
        // Same-target second request must not overtake the held first request.
        let early = shown_rx.recv_timeout(Duration::from_millis(80));
        ctx_release_tx.send(()).unwrap();
        assert!(
            early.is_err(),
            "later same-target request overtook earlier request during context lookup: {early:?}"
        );
        let first = shown_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let second = shown_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        for handle in handles {
            handle.join().unwrap();
        }
        assert_eq!(vec![first, second], vec!["r1", "r2"]);
    }

    #[test]
    fn eight_same_target_requests_do_not_starve_another_target() {
        use std::time::Duration;
        let slots = Arc::new(PhysicalSlots::new(PHYSICAL_SLOTS));
        let scheduler = Arc::new(RelayScheduler::<Value>::new(
            slots.clone(),
            MAX_QUEUED_PER_TARGET,
        ));
        let make_req = |id: &str, session: &str| {
            json!({
                "id": id,
                "action": "inbox.write.authorize",
                "environmentId": "env-1",
                "sessionId": session,
                "input": { "operation": { "action": "comment" } }
            })
        };
        let mut requests: Vec<Value> = (1..=8)
            .map(|n| make_req(&format!("a-{n}"), "session-a"))
            .collect();
        requests.push(make_req("b-1", "session-b"));

        let (started, refused) = scheduler.schedule(requests, owner_approval::relay_target_key);
        assert!(
            refused.is_empty(),
            "another target should not get DESKTOP_RELAY_BUSY when one target has 8 requests: {refused:?}"
        );
        // Only two physical slots are held: one for session-a and one for session-b.
        assert_eq!(started.len(), 2);
        assert_eq!(*slots.available.lock().unwrap(), PHYSICAL_SLOTS - 2);

        let (a1_entered_tx, a1_entered_rx) = std::sync::mpsc::channel();
        let (a1_release_tx, a1_release_rx) = std::sync::mpsc::channel();
        let a1_release_rx = Arc::new(Mutex::new(a1_release_rx));
        let (b_done_tx, b_done_rx) = std::sync::mpsc::channel();
        let (c_done_tx, c_done_rx) = std::sync::mpsc::channel();
        let a_order = Arc::new(Mutex::new(Vec::new()));
        let runner = {
            let a_order = a_order.clone();
            Arc::new(move |request: &Value| {
                let id = request["id"].as_str().unwrap().to_string();
                if id == "b-1" {
                    b_done_tx.send(id).unwrap();
                    return;
                }
                if id == "c-1" {
                    c_done_tx.send(id).unwrap();
                    return;
                }
                if id == "a-1" {
                    a1_entered_tx.send(()).unwrap();
                    a1_release_rx.lock().unwrap().recv().unwrap();
                }
                a_order.lock().unwrap().push(id);
            })
        };
        let on_panic = Arc::new(|_: Value, _: &'static str| {});

        let mut handles = dispatch_scheduled(&scheduler, started, runner.clone(), on_panic.clone());
        a1_entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        // Target B is served immediately even while Target A holds 1 active + 7 queued.
        assert_eq!(
            b_done_rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            "b-1"
        );

        // A 9th request for Target A exceeds the per-target bound with a target-specific busy error,
        // while a request for Target C is still admitted and served.
        let (more_started, more_refused) = scheduler.schedule(
            vec![make_req("a-9", "session-a"), make_req("c-1", "session-c")],
            owner_approval::relay_target_key,
        );
        assert_eq!(more_refused.len(), 1);
        assert_eq!(more_refused[0].0, BusyKind::Target);
        assert_eq!(more_refused[0].1["id"], "a-9");
        assert_eq!(more_refused[0].0.error_message(), TARGET_BUSY_ERROR);
        handles.extend(dispatch_scheduled(
            &scheduler,
            more_started,
            runner,
            on_panic,
        ));
        assert_eq!(
            c_done_rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            "c-1"
        );

        // Releasing a-1 drains a-2..=a-8 in exact delivery order and returns all physical slots.
        a1_release_tx.send(()).unwrap();
        for handle in handles {
            handle.join().unwrap();
        }
        let expected: Vec<String> = (1..=8).map(|n| format!("a-{n}")).collect();
        assert_eq!(*a_order.lock().unwrap(), expected);
        assert_eq!(*slots.available.lock().unwrap(), PHYSICAL_SLOTS);
    }

    #[test]
    fn pruning_expired_queued_requests_frees_target_capacity() {
        let slots = Arc::new(PhysicalSlots::new(PHYSICAL_SLOTS));
        let scheduler = RelayScheduler::<Value>::new(slots, 1);
        let req1 = json!({
            "id": "a-1",
            "action": "desktop.act.authorize",
            "environmentId": "env-1",
            "sessionId": "session-a",
            "deadline": 5_000u64
        });
        let req2 = json!({
            "id": "a-2",
            "action": "desktop.act.authorize",
            "environmentId": "env-1",
            "sessionId": "session-a",
            "deadline": 100u64
        });
        let req3 = json!({
            "id": "a-3",
            "action": "desktop.act.authorize",
            "environmentId": "env-1",
            "sessionId": "session-a",
            "deadline": 5_000u64
        });
        let (started, refused) =
            scheduler.schedule(vec![req1, req2], owner_approval::relay_target_key);
        assert_eq!(started.len(), 1);
        assert!(refused.is_empty());

        let pruned = scheduler.prune_queued(|req| {
            if req["deadline"].as_u64().unwrap_or(0) <= 200 {
                Err("Desktop request expired".into())
            } else {
                Ok(())
            }
        });
        assert_eq!(pruned.len(), 1);
        assert_eq!(pruned[0].0["id"], "a-2");
        assert_eq!(pruned[0].1, "Desktop request expired");

        // Now that a-2 was pruned, a-3 fits in the target queue.
        let (more_started, more_refused) =
            scheduler.schedule(vec![req3], owner_approval::relay_target_key);
        assert!(more_started.is_empty());
        assert!(more_refused.is_empty());
        drop(started);
    }

    #[test]
    fn panicking_job_answers_error_and_serves_remaining_target_queue() {
        let slots = Arc::new(PhysicalSlots::new(PHYSICAL_SLOTS));
        let scheduler = Arc::new(RelayScheduler::<Value>::new(
            slots.clone(),
            MAX_QUEUED_PER_TARGET,
        ));
        let make_req = |id: &str| {
            json!({
                "id": id,
                "action": "inbox.write.authorize",
                "environmentId": "env-1",
                "sessionId": "session-a",
                "input": { "operation": { "action": "comment" } }
            })
        };
        let (started, refused) = scheduler.schedule(
            vec![make_req("a-1"), make_req("a-2"), make_req("a-3")],
            owner_approval::relay_target_key,
        );
        assert!(refused.is_empty());
        assert_eq!(started.len(), 1);

        let served = Arc::new(Mutex::new(Vec::new()));
        let failed = Arc::new(Mutex::new(Vec::new()));
        let runner = {
            let served = served.clone();
            Arc::new(move |request: &Value| {
                let id = request["id"].as_str().unwrap().to_string();
                if id == "a-1" {
                    panic!("simulated worker failure");
                }
                served.lock().unwrap().push(id);
            })
        };
        let on_panic = {
            let failed = failed.clone();
            Arc::new(move |request: Value, error: &'static str| {
                let id = request["id"].as_str().unwrap().to_string();
                failed.lock().unwrap().push((id, error));
            })
        };
        let handles = dispatch_scheduled(&scheduler, started, runner.clone(), on_panic.clone());
        for handle in handles {
            handle
                .join()
                .expect("worker thread must isolate panicking job instead of unwinding");
        }
        assert_eq!(
            *failed.lock().unwrap(),
            vec![("a-1".to_string(), HANDLER_PANIC_ERROR)]
        );
        assert_eq!(*served.lock().unwrap(), vec!["a-2", "a-3"]);
        assert_eq!(*slots.available.lock().unwrap(), PHYSICAL_SLOTS);
        assert!(scheduler.lanes.lock().unwrap().is_empty());

        // Target remains usable afterwards.
        let (next_started, next_refused) =
            scheduler.schedule(vec![make_req("a-4")], owner_approval::relay_target_key);
        assert!(next_refused.is_empty());
        assert_eq!(next_started.len(), 1);
        for handle in dispatch_scheduled(&scheduler, next_started, runner, on_panic) {
            handle.join().unwrap();
        }
        assert_eq!(*served.lock().unwrap(), vec!["a-2", "a-3", "a-4"]);
        assert_eq!(*slots.available.lock().unwrap(), PHYSICAL_SLOTS);
    }
}
