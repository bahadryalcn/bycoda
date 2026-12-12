//! Windows keyboard hook for the dictation key. One thread owns the hook and knows which
//! window may use it. The hook exists only while a bycoda window asks for it and renews
//! that. Global watches also act when Bycoda is in the background. This thread answers every key
//! event of the computer, so it makes only quick calls and never waits on the app, the disk
//! or a Windows service; signals leave through a channel. Key codes are reduced to a class
//! at once and are never stored, logged or sent.
use super::{
    gesture::{Chord, Gesture, InputKey, Mode},
    lease::{Lease, Request},
    machine::{Key, Machine, Signal, Trigger},
};
use std::{
    cell::RefCell,
    ptr,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, Sender, SyncSender},
        Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime},
};
use windows_sys::Win32::{
    Foundation::{LPARAM, LRESULT, WPARAM},
    System::{
        LibraryLoader::GetModuleHandleW,
        Power::{PowerRegisterSuspendResumeNotification, DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS},
        SystemInformation::GetTickCount64,
        Threading::{
            GetCurrentProcessId, GetCurrentThread, GetCurrentThreadId, SetThreadPriority,
            THREAD_PRIORITY_HIGHEST,
        },
    },
    UI::{
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, RegisterHotKey, SendInput, UnregisterHotKey, INPUT, INPUT_0,
            INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, MOD_NOREPEAT, VK_CAPITAL, VK_LCONTROL,
            VK_LMENU, VK_LSHIFT, VK_LWIN, VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN,
        },
        WindowsAndMessaging::{
            CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, KillTimer,
            PeekMessageW, PostThreadMessageW, SetTimer, SetWindowsHookExW, UnhookWindowsHookEx,
            DEVICE_NOTIFY_CALLBACK, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG,
            PBT_APMRESUMEAUTOMATIC, PBT_APMSUSPEND, PM_NOREMOVE, WH_KEYBOARD_LL, WM_APP,
            WM_KEYDOWN, WM_SYSKEYDOWN, WM_TIMER,
        },
    },
};

const COMMAND: u32 = WM_APP + 1;
const SUSPEND: u32 = WM_APP + 2;
const RESUME: u32 = WM_APP + 3;
const TICK_MS: u32 = 25;
const REPLY: Duration = Duration::from_secs(2);
/// An unassigned key code; pressing it does nothing except end the Win-key tap.
const MASK_KEY: u16 = 0xE8;

const MODIFIERS: [(u16, u8); 8] = [
    (VK_LSHIFT, 0b0000_0001),
    (VK_RSHIFT, 0b0000_0010),
    (VK_LCONTROL, 0b0000_0100),
    (VK_RCONTROL, 0b0000_1000),
    (VK_LMENU, 0b0001_0000),
    (VK_RMENU, 0b0010_0000),
    (VK_LWIN, 0b0100_0000),
    (VK_RWIN, 0b1000_0000),
];

#[derive(Clone)]
pub(super) struct Watch {
    pub(super) trigger: Option<Trigger>,
    pub(super) chord: Option<Chord>,
    pub(super) mode: Mode,
    pub(super) global: bool,
    pub(super) active: bool,
    pub(super) hwnd: usize,
    pub(super) hold_ms: u64,
    pub(super) request: Request,
}

pub(super) enum Command {
    Watch(Watch),
    Renew(Request),
    /// Sleep notices without a keyboard hook.
    Sleep(Request),
    Interrupt(Request),
    Release {
        label: String,
        id: Option<u64>,
    },
    Clear,
}

pub(super) enum Event {
    Signal(Signal),
    Unavailable,
    /// The computer is going to sleep.
    Suspended,
}

pub(super) struct Notice {
    pub(super) to: Request,
    pub(super) event: Event,
    pub(super) at: Instant,
    /// The same moment for the page, which has no common monotonic clock with the app.
    pub(super) wall: SystemTime,
    pub(super) global: bool,
    pub(super) enhanced: bool,
    pub(super) push_to_talk: bool,
    pub(super) power_epoch: u64,
}

pub(super) type Notify = Sender<Notice>;
/// `true` when the caller has what it asked for.
type Reply = SyncSender<Result<bool, String>>;
type Message = (Command, Option<Reply>);

struct Worker {
    thread: u32,
    inbox: Sender<Message>,
}

/// Holds only a thread that started, so a slow first start can be tried again.
static WORKER: OnceLock<Worker> = OnceLock::new();
/// Lets one caller start the thread. `post` never takes it.
static STARTING: Mutex<()> = Mutex::new(());
static POWER_EPOCH: AtomicU64 = AtomicU64::new(0);
static SLEEPING: AtomicBool = AtomicBool::new(false);

pub(super) fn power_epoch() -> u64 {
    POWER_EPOCH.load(Ordering::Acquire)
}

struct Listener {
    watch: Watch,
    lease: Lease,
    machine: Machine,
    gesture: Option<Gesture>,
    hook: HHOOK,
    /// False while only a swallowed Caps Lock press is still being finished.
    on: bool,
    notify: Notify,
    registration: Option<Registration>,
    mask_win: bool,
    physical_modifiers: u8,
}

struct Registration {
    chord: Chord,
    id: i32,
}

struct Candidate {
    watch: Watch,
    lease: Lease,
    focused_at: u64,
}

#[derive(Default)]
struct Watches {
    entries: Vec<Candidate>,
    sleeping: bool,
    focus_sequence: u64,
    foreground: usize,
    timer: usize,
}

thread_local! {
    static LISTENER: RefCell<Option<Listener>> = const { RefCell::new(None) };
}

fn now() -> u64 {
    // SAFETY: takes no arguments.
    unsafe { GetTickCount64() }
}

fn down(key: u16) -> bool {
    // SAFETY: reads the state of one key.
    unsafe { GetAsyncKeyState(i32::from(key)) < 0 }
}

/// Modifiers that are really down; the hook never swallows them.
fn modifiers_down() -> u8 {
    MODIFIERS
        .iter()
        .filter(|(key, _)| down(*key))
        .fold(0, |held, (_, bit)| held | bit)
}

fn unrelated_key_down(target: Option<u16>) -> bool {
    (0x08..=0xfe).any(|key| {
        Some(key) != target
            && !matches!(key, 0x10..=0x12 | VK_LWIN | VK_RWIN | VK_LSHIFT..=VK_RMENU)
            && down(key)
    })
}

pub(super) fn bycoda_in_front() -> bool {
    let mut process = 0;
    // SAFETY: the window may be null, and the output pointer is valid.
    unsafe {
        let window = GetForegroundWindow();
        !window.is_null()
            && GetWindowThreadProcessId(window, &mut process) != 0
            && process == GetCurrentProcessId()
    }
}

/// Sends a command without waiting. Commands run in the order they were sent.
pub(super) fn post(command: Command) {
    // Without a thread there is no hook.
    let Some(worker) = WORKER.get() else { return };
    if let Err(error) = worker.send(command, None) {
        // The lease still ends on its own.
        log::warn!("{error}");
    }
}

/// Sends a command and waits a limited time for the answer. Without a thread, the caller
/// has nothing to keep.
pub(super) fn ask(command: Command) -> Result<bool, String> {
    let Some(worker) = WORKER.get() else {
        return Ok(false);
    };
    let (reply, answer) = mpsc::sync_channel(1);
    worker.send(command, Some(reply))?;
    answer
        .recv_timeout(REPLY)
        .map_err(|_| "The dictation key listener did not answer")?
}

impl Worker {
    fn send(&self, command: Command, reply: Option<Reply>) -> Result<(), String> {
        self.inbox
            .send((command, reply))
            .map_err(|_| "The dictation key listener stopped")?;
        // SAFETY: posts a plain message to the thread that owns the hook.
        if unsafe { PostThreadMessageW(self.thread, COMMAND, 0, 0) } == 0 {
            return Err(format!(
                "Could not reach the dictation key listener: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
}

/// Starts the hook thread once. A failed or slow start is not kept.
pub(super) fn start(notify: impl FnOnce() -> Result<Notify, String>) -> Result<(), String> {
    let _starting = STARTING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if WORKER.get().is_none() {
        let _ = WORKER.set(spawn(notify()?)?);
    }
    Ok(())
}

fn spawn(notify: Notify) -> Result<Worker, String> {
    let (sender, inbox) = mpsc::channel();
    let (ready, started) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("dictation-key".into())
        .spawn(move || run(inbox, ready, notify))
        .map_err(|error| format!("Could not start the dictation key listener: {error}"))?;
    let thread = started
        .recv_timeout(REPLY)
        .map_err(|_| "The dictation key listener did not start")?;
    Ok(Worker {
        thread,
        inbox: sender,
    })
}

fn run(inbox: Receiver<Message>, ready: SyncSender<u32>, notify: Notify) {
    // SAFETY: all calls use this thread's own message queue and valid pointers. The sleep
    // subscription is leaked on purpose: this thread lives as long as the app.
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        // Creates the queue before anyone can post to it.
        PeekMessageW(&mut message, ptr::null_mut(), WM_APP, WM_APP, PM_NOREMOVE);
        let thread = GetCurrentThreadId();
        // Before the sleep subscription: a start that was given up must leave nothing behind.
        if ready.send(thread).is_err() {
            return;
        }
        // Every key event of the computer waits for this thread, also while builds use all
        // processor cores. It does only short work, so it cannot slow down anything else.
        if SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST) == 0 {
            log::warn!(
                "Dictation key: could not raise the priority: {}",
                std::io::Error::last_os_error()
            );
        }
        let subscription = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS {
            Callback: Some(power_changed),
            Context: thread as usize as *mut _,
        }));
        let mut registration = ptr::null_mut();
        let result = PowerRegisterSuspendResumeNotification(
            DEVICE_NOTIFY_CALLBACK,
            ptr::from_mut(subscription).cast(),
            &mut registration,
        );
        if result != 0 {
            log::warn!("Dictation key: sleep notifications are unavailable ({result})");
        }
        let mut watches = Watches::default();
        let mut sleepers: Vec<Request> = Vec::new();
        while GetMessageW(&mut message, ptr::null_mut(), 0, 0) > 0 {
            // Any message drains the inbox, so a lost wake-up only delays a command.
            while let Ok((command, reply)) = inbox.try_recv() {
                let result = execute(command, &mut watches, &mut sleepers, &notify);
                if let Some(reply) = reply {
                    let _ = reply.send(result);
                }
            }
            match message.message {
                SUSPEND => {
                    for request in &sleepers {
                        notice(&notify, request, Event::Suspended, None);
                    }
                    watches.sleeping = true;
                    turn_off(|_| true);
                }
                RESUME => {
                    watches.sleeping = false;
                    if let Err(error) = watches.reconcile(&notify, None) {
                        log::warn!("{error}");
                    }
                    SLEEPING.store(false, Ordering::Release);
                }
                WM_TIMER if message.wParam == watches.timer => {
                    tick();
                    if let Err(error) = watches.reconcile(&notify, None) {
                        log::warn!("{error}");
                    }
                }
                _ => {}
            }
        }
    }
}

unsafe extern "system" fn power_changed(
    context: *const core::ffi::c_void,
    event: u32,
    _: *const core::ffi::c_void,
) -> u32 {
    let message = match event {
        PBT_APMSUSPEND => SUSPEND,
        PBT_APMRESUMEAUTOMATIC => RESUME,
        _ => return 0,
    };
    if message == SUSPEND {
        SLEEPING.store(true, Ordering::Release);
    }
    POWER_EPOCH.fetch_add(1, Ordering::AcqRel);
    // SAFETY: the context is the hook thread's id, not a pointer.
    unsafe { PostThreadMessageW(context as usize as u32, message, 0, 0) };
    0
}

fn notice(notify: &Notify, to: &Request, event: Event, watch: Option<&Watch>) {
    let _ = notify.send(Notice {
        to: to.clone(),
        event,
        at: Instant::now(),
        wall: SystemTime::now(),
        global: watch.is_some_and(|watch| watch.global),
        enhanced: watch.is_some_and(|watch| watch.chord.is_some()),
        push_to_talk: watch.is_some_and(|watch| watch.mode == Mode::PushToTalk),
        power_epoch: power_epoch(),
    });
}

fn execute(
    command: Command,
    watches: &mut Watches,
    sleepers: &mut Vec<Request>,
    notify: &Notify,
) -> Result<bool, String> {
    match command {
        Command::Watch(watch) => {
            watches.add(watch, notify)?;
            Ok(true)
        }
        Command::Renew(request) => {
            let time = now();
            let renewed = watches
                .entries
                .iter_mut()
                .any(|entry| entry.watch.request == request && entry.lease.renew(time));
            if renewed {
                LISTENER.with_borrow_mut(|slot| {
                    if let Some(listener) =
                        slot.as_mut().filter(|value| value.watch.request == request)
                    {
                        listener.lease.renew(time);
                        if !listener.gesture.as_ref().is_some_and(Gesture::pending)
                            && !listener.machine.waiting()
                        {
                            if let Ok(hook) = create_hook() {
                                listener.replace_hook(hook);
                            }
                        }
                    }
                });
            }
            Ok(renewed)
        }
        Command::Sleep(request) => {
            if !sleepers.contains(&request) {
                sleepers.push(request);
            }
            Ok(true)
        }
        Command::Interrupt(request) => {
            LISTENER.with_borrow_mut(|slot| {
                if let Some(listener) = slot.as_mut().filter(|value| value.watch.request == request)
                {
                    listener.interrupt();
                }
            });
            Ok(true)
        }
        Command::Release { label, id } => {
            sleepers.retain(|request| !request.is(&label, id));
            watches
                .entries
                .retain(|entry| !entry.watch.request.is(&label, id));
            watches.reconcile(notify, None)?;
            Ok(true)
        }
        Command::Clear => {
            sleepers.clear();
            watches.entries.clear();
            watches.reconcile(notify, None)?;
            Ok(true)
        }
    }
}

fn foreground() -> usize {
    // SAFETY: takes no arguments. The handle is compared only, never dereferenced.
    unsafe { GetForegroundWindow() as usize }
}

impl Watches {
    fn add(&mut self, watch: Watch, notify: &Notify) -> Result<(), String> {
        if let Some(chord) = registered_chord(&watch) {
            LISTENER.with_borrow(|slot| {
                let registered = slot
                    .as_ref()
                    .and_then(|listener| listener.registration.as_ref());
                if registered.is_some_and(|registration| registration.chord == chord) {
                    return Ok(());
                }
                Registration::new(chord, 3).map(drop)
            })?;
        }
        let previous = self
            .entries
            .iter()
            .position(|entry| entry.watch.request.label == watch.request.label)
            .map(|index| self.entries.remove(index));
        let focused_at = if watch.hwnd == foreground() {
            self.focus_sequence += 1;
            self.focus_sequence
        } else {
            previous.as_ref().map_or(0, |entry| entry.focused_at)
        };
        let request = watch.request.clone();
        self.entries.push(Candidate {
            lease: Lease::for_watch(now(), watch.global),
            watch,
            focused_at,
        });
        if let Err(error) = self.reconcile(notify, Some(&request)) {
            self.entries.pop();
            self.entries.extend(previous);
            self.reconcile(notify, None)?;
            return Err(error);
        }
        Ok(())
    }

    fn reconcile(&mut self, notify: &Notify, requesting: Option<&Request>) -> Result<(), String> {
        let time = now();
        self.entries.retain(|entry| entry.lease.live(time));
        let foreground = foreground();
        if foreground != self.foreground {
            self.foreground = foreground;
            if let Some(entry) = self
                .entries
                .iter_mut()
                .find(|entry| entry.watch.hwnd == foreground)
            {
                self.focus_sequence += 1;
                entry.focused_at = self.focus_sequence;
            }
        }
        let needs_timer = !self.entries.is_empty() || LISTENER.with_borrow(Option::is_some);
        if self.timer == 0 && needs_timer {
            // SAFETY: a thread timer without a window belongs to this message queue.
            self.timer = unsafe { SetTimer(ptr::null_mut(), 0, TICK_MS, None) };
            if self.timer == 0 {
                return Err("Could not start the Windows dictation key timer".into());
            }
        } else if self.timer != 0 && !needs_timer {
            // SAFETY: this queue owns the timer.
            unsafe { KillTimer(ptr::null_mut(), self.timer) };
            self.timer = 0;
        }
        let current = LISTENER.with_borrow(|slot| {
            slot.as_ref()
                .filter(|listener| listener.on)
                .map(|listener| {
                    (
                        listener.watch.request.clone(),
                        listener.gesture.as_ref().is_some_and(Gesture::pending),
                    )
                })
        });
        let pinned = current.as_ref().and_then(|(request, pending)| {
            self.entries
                .iter()
                .find(|entry| entry.watch.request == *request && (entry.watch.active || *pending))
        });
        let selected = (!self.sleeping)
            .then(|| {
                self.entries
                    .iter()
                    .filter(|entry| entry.watch.trigger == Some(Trigger::Record))
                    .max_by_key(|entry| (entry.watch.hwnd == foreground, entry.focused_at))
                    .or(pinned)
                    .or_else(|| {
                        self.entries
                            .iter()
                            .filter(|entry| {
                                entry.watch.global
                                    || entry.watch.hwnd == foreground
                                    || entry.watch.trigger.is_some()
                            })
                            .max_by_key(|entry| {
                                (
                                    entry.watch.active,
                                    entry.watch.hwnd == foreground,
                                    entry.watch.global,
                                    entry.focused_at,
                                )
                            })
                    })
            })
            .flatten();
        if let Some(selected) = selected {
            if current
                .as_ref()
                .is_none_or(|(request, _)| *request != selected.watch.request)
            {
                if let Err(error) = install(selected.watch.clone(), selected.lease, notify) {
                    let failed = selected.watch.request.clone();
                    if requesting == Some(&failed) {
                        return Err(error);
                    }
                    log::warn!("{error}");
                    notice(notify, &failed, Event::Unavailable, None);
                    self.entries.retain(|entry| entry.watch.request != failed);
                }
            } else {
                LISTENER.with_borrow_mut(|slot| {
                    if let Some(listener) = slot {
                        listener.watch.active = selected.watch.active;
                        listener.lease = selected.lease;
                    }
                });
            }
        } else if current.is_some() {
            turn_off(|_| true);
        }
        Ok(())
    }
}

fn registered_chord(watch: &Watch) -> Option<Chord> {
    watch
        .chord
        .filter(|chord| watch.global && chord.key.is_some())
}

impl Registration {
    fn new(chord: Chord, id: i32) -> Result<Self, String> {
        use super::machine::{CONTROL, OPTION, SHIFT};
        let key = chord.key.ok_or("A Windows hotkey requires a key")?;
        let flags = MOD_NOREPEAT
            | u32::from(chord.modifiers & OPTION != 0)
            | (u32::from(chord.modifiers & CONTROL != 0) << 1)
            | (u32::from(chord.modifiers & SHIFT != 0) << 2);
        // SAFETY: the thread owns the queue and the caller chooses a free id.
        if unsafe { RegisterHotKey(ptr::null_mut(), id, flags, u32::from(key)) } == 0 {
            return Err(
                "Windows could not register this shortcut because it is unavailable".into(),
            );
        }
        Ok(Self { chord, id })
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        // SAFETY: registrations stay on their owning message queue and are removed once.
        unsafe { UnregisterHotKey(ptr::null_mut(), self.id) };
    }
}

/// Ends the watch if it matches. The hook stays only to finish a swallowed press.
fn turn_off(matches: impl FnOnce(&Watch) -> bool) {
    LISTENER.with_borrow_mut(|slot| {
        if !slot
            .as_ref()
            .is_some_and(|listener| matches(&listener.watch))
        {
            return;
        }
        retire(slot);
    });
}

fn retire(slot: &mut Option<Listener>) {
    let Some(listener) = slot else { return };
    listener.interrupt();
    listener.registration = None;
    listener.on = false;
    listener.machine.interrupt();
    if !listener.machine.owes_release(now()) {
        *slot = None;
    }
}

/// Gives the key to a new request. The hook is always installed again, because Windows can
/// remove one without saying so. A swallowed Caps Lock press is still finished.
fn create_hook() -> Result<HHOOK, String> {
    // SAFETY: the callback lives in this module, and this thread runs a message loop.
    let hook = unsafe {
        SetWindowsHookExW(
            WH_KEYBOARD_LL,
            Some(keyboard),
            GetModuleHandleW(ptr::null()),
            0,
        )
    };
    if hook.is_null() {
        return Err(format!(
            "Windows did not allow the dictation key: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(hook)
}

fn install(watch: Watch, lease: Lease, notify: &Notify) -> Result<(), String> {
    LISTENER.with_borrow_mut(|slot| {
        let existing = slot
            .as_ref()
            .and_then(|listener| listener.registration.as_ref());
        let chord = registered_chord(&watch);
        let keep_registration = chord == existing.map(|registration| registration.chord);
        let registration = chord
            .filter(|_| !keep_registration)
            .map(|chord| {
                let id = if existing.is_some_and(|value| value.id == 1) {
                    2
                } else {
                    1
                };
                Registration::new(chord, id)
            })
            .transpose()?;
        let hook = create_hook()?;
        let gesture = watch.chord.map(|chord| {
            Gesture::new(
                chord,
                watch.mode,
                watch.hold_ms,
                modifiers_down(),
                chord.key.is_some_and(down),
            )
        });
        let trigger = watch.trigger.unwrap_or(Trigger::Record);
        if let Some(listener) = slot {
            listener.interrupt();
            // This thread handles no key event between these calls.
            listener.replace_hook(hook);
            if !keep_registration {
                listener.registration = registration;
            }
            listener.machine.reconfigure(trigger, watch.hold_ms);
            listener.gesture = gesture;
            listener.physical_modifiers = 0;
            listener.watch = watch;
            listener.lease = lease;
            listener.on = true;
            return Ok(());
        }
        let listener = Listener {
            machine: Machine::new(
                trigger,
                watch.hold_ms,
                modifiers_down(),
                down(VK_CAPITAL),
                now(),
            ),
            lease,
            gesture,
            watch,
            hook,
            on: true,
            notify: notify.clone(),
            registration,
            mask_win: false,
            physical_modifiers: 0,
        };
        *slot = Some(listener);
        Ok(())
    })
}

fn tick() {
    LISTENER.with_borrow_mut(|slot| {
        let Some(listener) = slot else { return };
        let time = now();
        if !listener.on {
            if !listener.machine.owes_release(time) {
                *slot = None;
            }
            return;
        }
        if !listener.lease.live(time) {
            retire(slot);
            return;
        }
        let active = listener.available();
        if let Some(gesture) = listener.gesture.as_mut() {
            let key_down = gesture.chord.key.is_some_and(down);
            if let Some(signal) = gesture.tick(time, modifiers_down(), key_down, active) {
                listener.mask_win |=
                    gesture.chord.modifiers & super::machine::SUPER != 0 && signal == Signal::Hold;
                listener.send(signal);
            }
        } else if let Some(signal) = listener.machine.tick(time, true) {
            // Not after a missed release. The lock screen and secure prompts are checked
            // before the event is sent, on a thread that may wait for Windows.
            if bycoda_in_front() && listener.machine.matches_modifiers(modifiers_down()) {
                listener.send(signal);
            }
        }
    });
}

/// False on the lock screen, in a disconnected session and behind a secure prompt. This
/// asks a Windows service and can be slow: never call it on the hook thread.
pub(super) fn desktop_available() -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenInputDesktop(flags: u32, inherit: i32, access: u32) -> *mut core::ffi::c_void;
        fn CloseDesktop(desktop: *mut core::ffi::c_void) -> i32;
    }
    const DESKTOP_READOBJECTS: u32 = 0x0001;
    // SAFETY: the handle is checked and closed. Windows refuses to open a secure desktop.
    unsafe {
        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desktop.is_null() {
            return false;
        }
        CloseDesktop(desktop);
    }
    !crate::presence::session_locked()
}

impl Listener {
    fn send(&self, signal: Signal) {
        notice(
            &self.notify,
            &self.watch.request,
            Event::Signal(signal),
            Some(&self.watch),
        );
    }

    fn available(&self) -> bool {
        let foreground = foreground();
        self.on
            && foreground != 0
            && !SLEEPING.load(Ordering::Acquire)
            && (self.watch.global
                || self.watch.hwnd == foreground
                || self
                    .watch
                    .trigger
                    .is_some_and(|trigger| trigger != Trigger::Record)
                    && bycoda_in_front())
    }

    fn interrupt(&mut self) {
        if let Some(signal) = self.gesture.as_mut().and_then(Gesture::interrupt) {
            self.send(signal);
        }
    }

    fn replace_hook(&mut self, hook: HHOOK) {
        let old = std::mem::replace(&mut self.hook, hook);
        // SAFETY: this thread owned the old hook and retires it once.
        unsafe { UnhookWindowsHookEx(old) };
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        // SAFETY: this listener owns the hook and removes it once.
        unsafe { UnhookWindowsHookEx(self.hook) };
    }
}

unsafe extern "system" fn keyboard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: Windows passes a valid structure for HC_ACTION.
        let event = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
        let pressed = matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
        // Keys sent by programs (an agent using the computer too) never control the microphone.
        if event.flags & LLKHF_INJECTED == 0 && handle(event.vkCode as u16, pressed, event.time) {
            return 1;
        }
    }
    // SAFETY: passes the event on unchanged.
    unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) }
}

/// Returns true when Windows must not see the event.
fn handle(code: u16, pressed: bool, event_time: u32) -> bool {
    let key = match code {
        VK_CAPITAL => Key::CapsLock,
        _ => MODIFIERS
            .iter()
            .find(|(modifier, _)| *modifier == code)
            .map_or(Key::Other, |(_, bit)| Key::Modifier(*bit)),
    };
    let outcome = LISTENER.with(|slot| {
        let mut slot = slot.try_borrow_mut().ok()?;
        let listener = slot.as_mut()?;
        let time = now();
        let fresh = (time as u32).wrapping_sub(event_time) < 500;
        let active = listener.available() && listener.lease.live(time) && fresh;
        if listener.gesture.is_some() && key == Key::CapsLock && listener.machine.owes_release(time)
        {
            return Some(listener.machine.key(key, pressed, time, false));
        }
        if let Some(gesture) = listener.gesture.as_mut() {
            use super::machine::SUPER;
            let modifier = match key {
                Key::Modifier(bit) => bit,
                _ => 0,
            };
            let target = gesture.chord.key == Some(code);
            let key_down = gesture.chord.key.is_some_and(down);
            let held = modifiers_down();
            listener.physical_modifiers &= held;
            let physical_held = listener.physical_modifiers;
            if pressed {
                listener.physical_modifiers |= modifier;
            } else {
                listener.physical_modifiers &= !modifier;
            }
            let available = active
                && !(pressed
                    && gesture.can_start(target, modifier, held)
                    && (held != physical_held || unrelated_key_down(gesture.chord.key)));
            let input = if target {
                InputKey::Target
            } else if modifier != 0 {
                InputKey::Modifier(modifier)
            } else {
                InputKey::Other
            };
            let signal = gesture.key(input, pressed, held, key_down, time, available);
            let tap = gesture.mode == Mode::Tap;
            if pressed && modifier == 0 {
                listener.mask_win = false;
            }
            listener.mask_win |= signal.is_some_and(|signal| {
                matches!(signal, Signal::Press | Signal::Hold) && (held | modifier) & SUPER != 0
            });
            let mask = !pressed
                && modifier & SUPER != 0
                && active
                && (listener.mask_win || tap && gesture.pending());
            if !pressed && (held & !modifier) & SUPER == 0 {
                listener.mask_win = false;
            }
            if let Some(signal) = signal {
                if tap && signal == Signal::Hold {
                    listener.send(Signal::Press);
                }
                listener.send(signal);
            }
            return Some(super::machine::Outcome {
                mask,
                ..Default::default()
            });
        }
        if key == Key::Other && !pressed {
            return None;
        }
        if key != Key::Other && pressed {
            // Read before this event is applied: these are the keys that are really down.
            listener.machine.sync_modifiers(modifiers_down());
        }
        let outcome = listener.machine.key(key, pressed, time, active);
        if let Some(signal) = outcome.signal {
            listener.send(signal);
        }
        Some(outcome)
    });
    let Some(outcome) = outcome else { return false };
    if outcome.mask {
        // Outside the borrow: Windows calls the hook again for this key before returning.
        tap_mask_key();
    }
    outcome.swallow
}

fn tap_mask_key() {
    let input = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: MASK_KEY,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let taps = [input(0), input(KEYEVENTF_KEYUP)];
    // SAFETY: passes two complete structures and their exact size.
    unsafe {
        SendInput(
            taps.len() as u32,
            taps.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };
}
