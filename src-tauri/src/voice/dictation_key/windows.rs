//! Windows keyboard hook for the dictation key. One thread owns the hook and knows which
//! window may use it. The hook exists only while a bycoda window asks for it and renews
//! that, and acts only while a bycoda window is in front. This thread answers every key
//! event of the computer, so it makes only quick calls and never waits on the app, the disk
//! or a Windows service; signals leave through a channel. Key codes are reduced to a class
//! at once and are never stored, logged or sent.
use super::{
    lease::{Lease, Request},
    machine::{Key, Machine, Signal, Trigger},
};
use std::{
    cell::RefCell,
    ptr,
    sync::{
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
            GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
            KEYEVENTF_KEYUP, VK_CAPITAL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_RCONTROL,
            VK_RMENU, VK_RSHIFT, VK_RWIN,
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
/// How soon the hook is removed after a lease ends. The key itself stops working at once.
const LEASE_CHECK_MS: u32 = 1_000;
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
    pub(super) trigger: Trigger,
    pub(super) hold_ms: u64,
    pub(super) request: Request,
}

pub(super) enum Command {
    Watch(Watch),
    Renew(Request),
    /// Sleep notices without a keyboard hook.
    Sleep(Request),
    Release {
        label: String,
        id: Option<u64>,
    },
    Clear,
}

pub(super) enum Event {
    Signal(Signal),
    /// The computer is going to sleep.
    Suspended,
}

pub(super) struct Notice {
    pub(super) to: Request,
    pub(super) event: Event,
    pub(super) at: Instant,
    /// The same moment for the page, which has no common monotonic clock with the app.
    pub(super) wall: SystemTime,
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

struct Listener {
    watch: Watch,
    lease: Lease,
    machine: Machine,
    hook: HHOOK,
    timer: usize,
    lease_timer: usize,
    /// False while only a swallowed Caps Lock press is still being finished.
    on: bool,
    notify: Notify,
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
        let mut asleep: Option<Watch> = None;
        let mut sleepers: Vec<Request> = Vec::new();
        while GetMessageW(&mut message, ptr::null_mut(), 0, 0) > 0 {
            // Any message drains the inbox, so a lost wake-up only delays a command.
            while let Ok((command, reply)) = inbox.try_recv() {
                let result = execute(command, &mut asleep, &mut sleepers, &notify);
                if let Some(reply) = reply {
                    let _ = reply.send(result);
                }
            }
            match message.message {
                SUSPEND => {
                    for request in &sleepers {
                        notice(&notify, request, Event::Suspended);
                    }
                    asleep = suspend().or(asleep);
                }
                RESUME => {
                    if let Some(watch) = asleep.take() {
                        if let Err(error) = install(watch, &notify) {
                            log::warn!("{error}");
                        }
                    }
                }
                WM_TIMER => tick(),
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
    // SAFETY: the context is the hook thread's id, not a pointer.
    unsafe { PostThreadMessageW(context as usize as u32, message, 0, 0) };
    0
}

fn notice(notify: &Notify, to: &Request, event: Event) {
    let _ = notify.send(Notice {
        to: to.clone(),
        event,
        at: Instant::now(),
        wall: SystemTime::now(),
    });
}

fn execute(
    command: Command,
    asleep: &mut Option<Watch>,
    sleepers: &mut Vec<Request>,
    notify: &Notify,
) -> Result<bool, String> {
    match command {
        Command::Watch(watch) => {
            *asleep = None;
            install(watch, notify)?;
            Ok(true)
        }
        Command::Renew(request) => Ok(LISTENER.with_borrow_mut(|slot| {
            slot.as_mut().is_some_and(|listener| {
                listener.on && listener.watch.request == request && listener.lease.renew(now())
            })
        })),
        Command::Sleep(request) => {
            if !sleepers.contains(&request) {
                sleepers.push(request);
            }
            Ok(true)
        }
        Command::Release { label, id } => {
            sleepers.retain(|request| !request.is(&label, id));
            if asleep
                .as_ref()
                .is_some_and(|watch| watch.request.is(&label, id))
            {
                *asleep = None;
            }
            turn_off(|watch| watch.request.is(&label, id));
            Ok(true)
        }
        Command::Clear => {
            sleepers.clear();
            *asleep = None;
            turn_off(|_| true);
            Ok(true)
        }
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
    listener.on = false;
    listener.stop_lease_timer();
    listener.machine.interrupt();
    if listener.machine.owes_release(now()) {
        listener.start_timer();
    } else {
        *slot = None;
    }
}

/// Gives the key to a new request. The hook is always installed again, because Windows can
/// remove one without saying so. A swallowed Caps Lock press is still finished.
fn install(watch: Watch, notify: &Notify) -> Result<(), String> {
    LISTENER.with_borrow_mut(|slot| {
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
            let error = format!(
                "Windows did not allow the dictation key: {}",
                std::io::Error::last_os_error()
            );
            // The old request was replaced, so its window must not keep the key either.
            retire(slot);
            return Err(error);
        }
        if let Some(listener) = slot {
            // This thread handles no key event between these calls.
            let old = std::mem::replace(&mut listener.hook, hook);
            // SAFETY: this listener owned the old hook, and nothing else removes it.
            unsafe { UnhookWindowsHookEx(old) };
            listener.machine.reconfigure(watch.trigger, watch.hold_ms);
            listener.watch = watch;
            listener.lease = Lease::new(now());
            listener.on = true;
            listener.start_lease_timer();
            return Ok(());
        }
        let mut listener = Listener {
            machine: Machine::new(
                watch.trigger,
                watch.hold_ms,
                modifiers_down(),
                down(VK_CAPITAL),
                now(),
            ),
            lease: Lease::new(now()),
            watch,
            hook,
            timer: 0,
            lease_timer: 0,
            on: true,
            notify: notify.clone(),
        };
        listener.start_lease_timer();
        *slot = Some(listener);
        Ok(())
    })
}

/// Removes the hook before sleep. The watch comes back after the computer wakes.
fn suspend() -> Option<Watch> {
    let listener = LISTENER.with_borrow_mut(Option::take)?;
    (listener.on && listener.lease.live(now())).then(|| listener.watch.clone())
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
        if let Some(signal) = listener.machine.tick(time, true) {
            // Not after a missed release. The lock screen and secure prompts are checked
            // before the event is sent, on a thread that may wait for Windows.
            if bycoda_in_front() && listener.machine.matches_modifiers(modifiers_down()) {
                listener.send(signal);
            }
        }
        if !listener.machine.waiting() {
            listener.stop_timer();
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
        notice(&self.notify, &self.watch.request, Event::Signal(signal));
    }

    fn start_lease_timer(&mut self) {
        if self.lease_timer == 0 {
            // SAFETY: a thread timer without a window; its messages reach this thread.
            self.lease_timer = unsafe { SetTimer(ptr::null_mut(), 0, LEASE_CHECK_MS, None) };
        }
    }

    fn stop_lease_timer(&mut self) {
        if self.lease_timer != 0 {
            // SAFETY: this thread created the timer.
            unsafe { KillTimer(ptr::null_mut(), self.lease_timer) };
            self.lease_timer = 0;
        }
    }

    fn start_timer(&mut self) {
        if self.timer == 0 {
            // SAFETY: a thread timer without a window; its messages reach this thread.
            self.timer = unsafe { SetTimer(ptr::null_mut(), 0, TICK_MS, None) };
        }
    }

    fn stop_timer(&mut self) {
        if self.timer != 0 {
            // SAFETY: this thread created the timer.
            unsafe { KillTimer(ptr::null_mut(), self.timer) };
            self.timer = 0;
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop_timer();
        self.stop_lease_timer();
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
        if event.flags & LLKHF_INJECTED == 0 && handle(event.vkCode as u16, pressed) {
            return 1;
        }
    }
    // SAFETY: passes the event on unchanged.
    unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) }
}

/// Returns true when Windows must not see the event.
fn handle(code: u16, pressed: bool) -> bool {
    let key = match code {
        VK_CAPITAL => Key::CapsLock,
        _ => MODIFIERS
            .iter()
            .find(|(modifier, _)| *modifier == code)
            .map_or(Key::Other, |(_, bit)| Key::Modifier(*bit)),
    };
    // A key release in another app means nothing here, and neither does one here.
    if key == Key::Other && !pressed {
        return false;
    }
    let outcome = LISTENER.with(|slot| {
        let mut slot = slot.try_borrow_mut().ok()?;
        let listener = slot.as_mut()?;
        if key != Key::Other && pressed {
            // Read before this event is applied: these are the keys that are really down.
            listener.machine.sync_modifiers(modifiers_down());
        }
        let time = now();
        let active = listener.on && listener.lease.live(time) && bycoda_in_front();
        let outcome = listener.machine.key(key, pressed, time, active);
        if let Some(signal) = outcome.signal {
            listener.send(signal);
        }
        if listener.machine.waiting() {
            listener.start_timer();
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
