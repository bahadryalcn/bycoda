//! Windows keyboard hook for the dictation key. One thread owns it. The hook exists only
//! while a bycoda window asks for it, and acts only while a bycoda window is in front.
//! The hook callback makes a few quick calls and never waits on the app or the disk;
//! signals leave through a channel. Key codes are reduced to a class at once and are
//! never stored, logged or sent.
use super::machine::{Key, Machine, Signal, Trigger};
use std::{
    cell::RefCell,
    ptr,
    sync::{
        mpsc::{self, Receiver, Sender, SyncSender},
        OnceLock,
    },
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{LPARAM, LRESULT, WPARAM},
    System::{
        LibraryLoader::GetModuleHandleW,
        Power::{PowerRegisterSuspendResumeNotification, DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS},
        SystemInformation::GetTickCount64,
        Threading::{GetCurrentProcessId, GetCurrentThreadId},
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
    pub(super) label: String,
    pub(super) id: u64,
}

pub(super) enum Notice {
    Signal(Signal),
    /// The computer is going to sleep.
    Suspended,
}

type Notify = Sender<(Watch, Notice)>;
type Request = (Option<Watch>, SyncSender<Result<(), String>>);

struct Worker {
    thread: u32,
    requests: Sender<Request>,
}

static WORKER: OnceLock<Result<Worker, String>> = OnceLock::new();

struct Listener {
    watch: Watch,
    machine: Machine,
    hook: HHOOK,
    timer: usize,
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

fn bycoda_in_front() -> bool {
    let mut process = 0;
    // SAFETY: the window may be null, and the output pointer is valid.
    unsafe {
        let window = GetForegroundWindow();
        !window.is_null()
            && GetWindowThreadProcessId(window, &mut process) != 0
            && process == GetCurrentProcessId()
    }
}

/// Sends the request to the hook thread and waits until the hook is in place or gone.
pub(super) fn configure(
    watch: Option<Watch>,
    notify: impl FnOnce() -> Notify,
) -> Result<(), String> {
    if watch.is_none() && WORKER.get().is_none() {
        return Ok(());
    }
    let worker = WORKER
        .get_or_init(|| start(notify()))
        .as_ref()
        .map_err(Clone::clone)?;
    let (reply, answer) = mpsc::sync_channel(1);
    worker
        .requests
        .send((watch, reply))
        .map_err(|_| "The dictation key listener stopped")?;
    // SAFETY: posts a plain message to the thread that owns the hook.
    if unsafe { PostThreadMessageW(worker.thread, COMMAND, 0, 0) } == 0 {
        return Err(format!(
            "Could not reach the dictation key listener: {}",
            std::io::Error::last_os_error()
        ));
    }
    answer
        .recv_timeout(REPLY)
        .map_err(|_| "The dictation key listener did not answer")?
}

fn start(notify: Notify) -> Result<Worker, String> {
    let (requests, inbox) = mpsc::channel();
    let (ready, started) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("dictation-key".into())
        .spawn(move || run(inbox, ready, notify))
        .map_err(|error| format!("Could not start the dictation key listener: {error}"))?;
    let thread = started
        .recv_timeout(REPLY)
        .map_err(|_| "The dictation key listener did not start")?;
    Ok(Worker { thread, requests })
}

fn run(inbox: Receiver<Request>, ready: SyncSender<u32>, notify: Notify) {
    // SAFETY: all calls use this thread's own message queue and valid pointers. The sleep
    // subscription is leaked on purpose: this thread lives as long as the app.
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        // Creates the queue before anyone can post to it.
        PeekMessageW(&mut message, ptr::null_mut(), WM_APP, WM_APP, PM_NOREMOVE);
        let thread = GetCurrentThreadId();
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
        if ready.send(thread).is_err() {
            return;
        }
        let mut asleep: Option<Watch> = None;
        while GetMessageW(&mut message, ptr::null_mut(), 0, 0) > 0 {
            match message.message {
                COMMAND => {
                    while let Ok((watch, reply)) = inbox.try_recv() {
                        asleep = None;
                        let _ = reply.send(apply(watch, &notify));
                    }
                }
                SUSPEND => asleep = suspend().or(asleep),
                RESUME => {
                    if let Some(watch) = asleep.take() {
                        if let Err(error) = apply(Some(watch), &notify) {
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

fn apply(watch: Option<Watch>, notify: &Notify) -> Result<(), String> {
    LISTENER.with_borrow_mut(|slot| {
        let Some(watch) = watch else {
            if let Some(listener) = slot {
                listener.on = false;
                listener.machine.interrupt();
                if listener.machine.owes_release(now()) {
                    listener.start_timer();
                } else {
                    *slot = None;
                }
            }
            return Ok(());
        };
        if let Some(listener) = slot {
            listener.machine.reconfigure(watch.trigger, watch.hold_ms);
            listener.watch = watch;
            listener.on = true;
            return Ok(());
        }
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
        let machine = Machine::new(
            watch.trigger,
            watch.hold_ms,
            modifiers_down(),
            down(VK_CAPITAL),
            now(),
        );
        *slot = Some(Listener {
            watch,
            machine,
            hook,
            timer: 0,
            on: true,
            notify: notify.clone(),
        });
        Ok(())
    })
}

/// Removes the hook before sleep. The watch comes back after the computer wakes.
fn suspend() -> Option<Watch> {
    let listener = LISTENER.with_borrow_mut(Option::take)?;
    if !listener.on {
        return None;
    }
    let _ = listener
        .notify
        .send((listener.watch.clone(), Notice::Suspended));
    Some(listener.watch.clone())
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
        if let Some(signal) = listener.machine.tick(time, true) {
            // Checked only now, so a hold cannot turn the microphone on behind a lock
            // screen or an elevated prompt, or after a missed release.
            if bycoda_in_front()
                && desktop_available()
                && listener.machine.matches_modifiers(modifiers_down())
            {
                listener.send(signal);
            }
        }
        if !listener.machine.waiting() {
            listener.stop_timer();
        }
    });
}

/// False on the lock screen, in a disconnected session and behind a secure prompt.
fn desktop_available() -> bool {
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
        let _ = self
            .notify
            .send((self.watch.clone(), Notice::Signal(signal)));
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
        let active = listener.on && bycoda_in_front();
        let outcome = listener.machine.key(key, pressed, now(), active);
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
