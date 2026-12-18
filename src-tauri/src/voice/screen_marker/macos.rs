use super::Mark;

const CHANGED: &str = "The foreground window changed. Observe it again.";
const UNAVAILABLE: &str = "The foreground window is unavailable.";
const DRAW_FAILED: &str = "The screen marker could not be displayed.";

// Keep a dark keyline around the sky-blue pointer for contrast on both light
// documents and dark workspaces (matches Windows' BGR constants 0x352416 / 0xffd354).
const INK: [u8; 3] = [0x16, 0x24, 0x35];
const ACCENT: [u8; 3] = [0x54, 0xd3, 0xff];

#[derive(Clone, Copy, PartialEq, Debug)]
struct Point {
    x: f64,
    y: f64,
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Bounds {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
}

impl Bounds {
    fn right(self) -> f64 {
        self.left + self.width
    }

    fn bottom(self) -> f64 {
        self.top + self.height
    }

    fn contains(self, point: Point) -> bool {
        point.x >= self.left
            && point.x < self.right()
            && point.y >= self.top
            && point.y < self.bottom()
    }

    fn point(self, mark: &Mark) -> Result<Point, String> {
        if self.width <= 0.0 || self.height <= 0.0 {
            return Err(UNAVAILABLE.into());
        }
        // A scaled screenshot may be rounded to whole pixels but cannot change shape.
        let ratio = (self.width * mark.height as f64) / (self.height * mark.width as f64);
        if !ratio.is_finite() || (ratio - 1.0).abs() > 0.025 {
            return Err(CHANGED.into());
        }
        let max_x = (self.width - 1.0).max(0.0);
        let max_y = (self.height - 1.0).max(0.0);
        Ok(Point {
            x: self.left + (mark.x * max_x).round(),
            y: self.top + (mark.y * max_y).round(),
        })
    }
}

/// Convert a CoreGraphics top-left rectangle origin Y into Cocoa bottom-left Y.
fn cocoa_origin_y(primary_height: f64, cg_top: f64, height: f64) -> f64 {
    primary_height - (cg_top + height)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct PillRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Copy, Debug)]
struct Layout {
    origin_x: f64,
    origin_y: f64,
    width: u32,
    height: u32,
    point: Point,
    right: bool,
    down: bool,
}

impl Layout {
    fn compute(point: Point, screen: Bounds) -> Result<Self, String> {
        let width = 316.0_f64.min(screen.width).floor();
        let height = 108.0_f64.min(screen.height).floor();
        if width < 110.0 || height < 100.0 {
            return Err(DRAW_FAILED.into());
        }
        let right = point.x - screen.left < screen.right() - point.x;
        let down = point.y - screen.top < screen.bottom() - point.y;
        let origin_x = (point.x - if right { 24.0 } else { width - 24.0 })
            .clamp(screen.left, screen.right() - width);
        let origin_y = (point.y - if down { 24.0 } else { height - 24.0 })
            .clamp(screen.top, screen.bottom() - height);
        Ok(Self {
            origin_x,
            origin_y,
            width: width as u32,
            height: height as u32,
            point,
            right,
            down,
        })
    }

    fn local(&self, dx: f64, dy: f64) -> Point {
        Point {
            x: self.point.x - self.origin_x + if self.right { dx } else { -dx },
            y: self.point.y - self.origin_y + if self.down { dy } else { -dy },
        }
    }

    fn pill_rect(&self, text_width: f64) -> Option<PillRect> {
        let anchor = self.local(44.0, 59.0);
        let available = if self.right {
            self.width as f64 - anchor.x
        } else {
            anchor.x
        };
        let extent = (text_width + 24.0).min(available);
        if extent < 28.0 {
            return None;
        }
        let height = 32.0;
        let x = if self.right {
            anchor.x
        } else {
            anchor.x - extent
        };
        let y = (anchor.y - height / 2.0).clamp(0.0, self.height as f64 - height);
        Some(PillRect {
            x,
            y,
            width: extent,
            height,
        })
    }
}

fn dist_to_segment(p: Point, a: Point, b: Point) -> f64 {
    let abx = b.x - a.x;
    let aby = b.y - a.y;
    let len_sq = abx * abx + aby * aby;
    if len_sq == 0.0 {
        return (p.x - a.x).hypot(p.y - a.y);
    }
    let t = (((p.x - a.x) * abx + (p.y - a.y) * aby) / len_sq).clamp(0.0, 1.0);
    (p.x - (a.x + t * abx)).hypot(p.y - (a.y + t * aby))
}

fn sd_rounded_box(p: Point, rect: PillRect) -> f64 {
    let half_w = rect.width * 0.5;
    let half_h = rect.height * 0.5;
    let radius = half_w.min(half_h);
    let qx = (p.x - (rect.x + half_w)).abs() - (half_w - radius);
    let qy = (p.y - (rect.y + half_h)).abs() - (half_h - radius);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - radius
}

fn coverage(signed_distance: f64, aa: f64) -> f64 {
    ((0.5 * aa - signed_distance) / aa).clamp(0.0, 1.0)
}

fn blend_over(dst: &mut [f64; 4], color: [u8; 3], alpha: f64) {
    if alpha <= 0.0 {
        return;
    }
    let inv = 1.0 - alpha;
    dst[0] = (color[0] as f64 / 255.0) * alpha + dst[0] * inv;
    dst[1] = (color[1] as f64 / 255.0) * alpha + dst[1] * inv;
    dst[2] = (color[2] as f64 / 255.0) * alpha + dst[2] * inv;
    dst[3] = alpha + dst[3] * inv;
}

fn render_rgba(layout: &Layout, pill: Option<PillRect>, scale: u32) -> (Vec<u8>, u32, u32) {
    let scale = scale.clamp(1, 3);
    let px_w = layout.width * scale;
    let px_h = layout.height * scale;
    let inv_scale = 1.0 / scale as f64;
    let aa = inv_scale;

    let center = layout.local(0.0, 0.0);
    let tail = layout.local(49.0, 49.0);
    let tip = layout.local(18.0, 18.0);
    let wing_x = layout.local(30.0, 18.0);
    let wing_y = layout.local(18.0, 30.0);

    let mut rgba = vec![0u8; (px_w * px_h * 4) as usize];
    for py in 0..px_h {
        let y = (py as f64 + 0.5) * inv_scale;
        for px in 0..px_w {
            let x = (px as f64 + 0.5) * inv_scale;
            let p = Point { x, y };

            let ring = ((p.x - center.x).hypot(p.y - center.y) - 17.0).abs();
            let shaft = dist_to_segment(p, tail, tip);
            let head = dist_to_segment(p, wing_x, tip).min(dist_to_segment(p, tip, wing_y));
            let d = ring.min(shaft).min(head);

            let mut premul = [0.0; 4];
            blend_over(&mut premul, INK, coverage(d - 3.0, aa));
            blend_over(&mut premul, ACCENT, coverage(d - 1.5, aa));
            if let Some(rect) = pill {
                blend_over(&mut premul, INK, coverage(sd_rounded_box(p, rect), aa));
            }

            if premul[3] > 0.0 {
                let offset = ((py * px_w + px) * 4) as usize;
                let a = premul[3].clamp(0.0, 1.0);
                // PNG stores unpremultiplied (straight) RGBA.
                rgba[offset] = ((premul[0] / a).clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[offset + 1] = ((premul[1] / a).clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[offset + 2] = ((premul[2] / a).clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[offset + 3] = (a * 255.0).round() as u8;
            }
        }
    }
    (rgba, px_w, px_h)
}

fn render_png(layout: &Layout, pill: Option<PillRect>, scale: u32) -> Result<Vec<u8>, String> {
    let (rgba, width, height) = render_rgba(layout, pill, scale);
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|_| DRAW_FAILED)?;
        writer.write_image_data(&rgba).map_err(|_| DRAW_FAILED)?;
    }
    Ok(bytes)
}

#[cfg(target_os = "macos")]
mod appkit {
    use super::super::{Mark, Target};
    use super::{cocoa_origin_y, render_png, Bounds, Layout, CHANGED, DRAW_FAILED, UNAVAILABLE};
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{msg_send, AnyThread, MainThreadOnly};
    use objc2_app_kit::{
        NSBackingStoreType, NSColor, NSFont, NSImage, NSImageView, NSLineBreakMode, NSPanel,
        NSScreen, NSStatusWindowLevel, NSTextAlignment, NSTextField, NSView,
        NSWindowCollectionBehavior, NSWindowSharingType, NSWindowStyleMask,
    };
    use objc2_foundation::{MainThreadMarker, NSData, NSPoint, NSRect, NSSize, NSString};
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    };
    use std::time::{Duration, Instant};
    use tauri::{Manager, WebviewWindow};

    #[repr(C)]
    #[derive(Default)]
    struct CGRect {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    }

    const ON_SCREEN_ONLY: u32 = 1 << 0;
    const EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> *const AnyObject;
        fn CGRectMakeWithDictionaryRepresentation(
            dict: *const AnyObject,
            rect: *mut CGRect,
        ) -> bool;
        static kCGWindowNumber: *const AnyObject;
        static kCGWindowOwnerPID: *const AnyObject;
        static kCGWindowOwnerName: *const AnyObject;
        static kCGWindowLayer: *const AnyObject;
        static kCGWindowBounds: *const AnyObject;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(value: *const c_void);
    }

    struct ForegroundWindow {
        app: String,
        window_id: u32,
        pid: u32,
        bounds: Bounds,
    }

    fn frontmost_app() -> Option<(u32, Option<String>)> {
        let workspace = AnyClass::get(c"NSWorkspace")?;
        autoreleasepool(|_| unsafe {
            // SAFETY: NSWorkspace class/instance methods with documented return types;
            // all returned objects are autoreleased into this pool and copied before return.
            let shared: *mut AnyObject = msg_send![workspace, sharedWorkspace];
            if shared.is_null() {
                return None;
            }
            let front: *mut AnyObject = msg_send![shared, frontmostApplication];
            if front.is_null() {
                return None;
            }
            let pid: i32 = msg_send![front, processIdentifier];
            if pid <= 0 {
                return None;
            }
            let localized: *mut NSString = msg_send![front, localizedName];
            let name = localized
                .as_ref()
                .map(|value| value.to_string())
                .filter(|value| !value.is_empty())
                .or_else(|| {
                    let url: *mut AnyObject = msg_send![front, executableURL];
                    if url.is_null() {
                        return None;
                    }
                    let component: *mut NSString = msg_send![url, lastPathComponent];
                    component
                        .as_ref()
                        .map(|value| value.to_string())
                        .filter(|value| !value.is_empty())
                });
            Some((pid as u32, name))
        })
    }

    fn foreground_window() -> Option<ForegroundWindow> {
        let (pid, fallback_app) = frontmost_app()?;
        let pid_i32 = i32::try_from(pid).ok()?;
        autoreleasepool(|_| unsafe {
            // SAFETY: CGWindowListCopyWindowInfo returns a +1 CFArray (toll-free bridged
            // to NSArray) that is released unconditionally before leaving this closure.
            let list = CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP_ELEMENTS, 0);
            if list.is_null() {
                return None;
            }
            let mut found = None;
            let count: usize = msg_send![list, count];
            for index in 0..count {
                let info: *mut AnyObject = msg_send![list, objectAtIndex: index];
                if info.is_null() {
                    continue;
                }
                let owner: *mut AnyObject = msg_send![info, objectForKey: kCGWindowOwnerPID];
                let layer: *mut AnyObject = msg_send![info, objectForKey: kCGWindowLayer];
                let number: *mut AnyObject = msg_send![info, objectForKey: kCGWindowNumber];
                let rect_dict: *mut AnyObject = msg_send![info, objectForKey: kCGWindowBounds];
                if owner.is_null() || layer.is_null() || number.is_null() || rect_dict.is_null() {
                    continue;
                }
                let owner_pid: i32 = msg_send![owner, intValue];
                let layer_val: i32 = msg_send![layer, intValue];
                let window_id: u32 = msg_send![number, unsignedIntValue];
                let mut rect = CGRect::default();
                if owner_pid != pid_i32
                    || layer_val != 0
                    || window_id == 0
                    || !CGRectMakeWithDictionaryRepresentation(rect_dict, &mut rect)
                    || rect.width <= 0.0
                    || rect.height <= 0.0
                {
                    continue;
                }
                let owner_name: *mut NSString = msg_send![info, objectForKey: kCGWindowOwnerName];
                let app = owner_name
                    .as_ref()
                    .map(|value| value.to_string())
                    .filter(|value| !value.is_empty())
                    .or_else(|| fallback_app.clone());
                if let Some(app) = app {
                    found = Some(ForegroundWindow {
                        app,
                        window_id,
                        pid,
                        bounds: Bounds {
                            left: rect.x,
                            top: rect.y,
                            width: rect.width,
                            height: rect.height,
                        },
                    });
                }
                break;
            }
            CFRelease(list.cast());
            found
        })
    }

    pub(in super::super) fn foreground() -> Result<Target, String> {
        if crate::presence::session_locked() {
            return Err(UNAVAILABLE.into());
        }
        let window = foreground_window().ok_or(UNAVAILABLE)?;
        if crate::presence::session_locked()
            || frontmost_app().map(|(pid, _)| pid) != Some(window.pid)
        {
            return Err(CHANGED.into());
        }
        Ok(Target {
            app: window.app,
            window_id: window.window_id.to_string(),
            pid: window.pid.to_string(),
        })
    }

    static GENERATION: AtomicU64 = AtomicU64::new(0);

    struct Marker {
        owner: String,
        generation: u64,
        panel: Retained<NSPanel>,
        alive: Arc<AtomicBool>,
    }

    impl Drop for Marker {
        fn drop(&mut self) {
            self.alive.store(false, Ordering::Release);
            self.panel.orderOut(None);
            self.panel.close();
        }
    }

    thread_local! {
        // Every creation, replacement and removal runs on AppKit's main thread.
        // The panel is never a webview and cannot receive input, run scripts or focus.
        static ACTIVE: RefCell<Option<Marker>> = const { RefCell::new(None) };
    }

    fn remove_if(matches: impl FnOnce(&Marker) -> bool) {
        let previous = ACTIVE.with_borrow_mut(|slot| slot.take_if(|marker| matches(marker)));
        // Release the thread-local borrow before AppKit tears down the panel.
        drop(previous);
    }

    pub(in super::super) fn clear(owner: &str) {
        remove_if(|marker| marker.owner == owner);
    }

    pub(in super::super) fn show(owner: &WebviewWindow, mark: Option<Mark>) -> Result<(), String> {
        let Some(mark) = mark else {
            clear(owner.label());
            return Ok(());
        };
        let current = foreground_window().ok_or(UNAVAILABLE)?;
        if current.window_id.to_string() != mark.window_id
            || current.pid.to_string() != mark.pid
            || crate::presence::session_locked()
        {
            return Err(CHANGED.into());
        }
        let bounds = current.bounds;
        let point = bounds.point(&mark)?;

        let mtm = MainThreadMarker::new().ok_or(DRAW_FAILED)?;
        let screens = NSScreen::screens(mtm);
        let primary_height = screens
            .firstObject()
            .ok_or(DRAW_FAILED)?
            .frame()
            .size
            .height;
        let (screen_rect, scale) = screens
            .iter()
            .find_map(|screen| {
                let frame = screen.frame();
                let rect = Bounds {
                    left: frame.origin.x,
                    top: primary_height - (frame.origin.y + frame.size.height),
                    width: frame.size.width,
                    height: frame.size.height,
                };
                rect.contains(point).then(|| {
                    let backing = screen.backingScaleFactor();
                    let scale = if backing.is_finite() {
                        backing.clamp(1.0, 3.0).round() as u32
                    } else {
                        2
                    };
                    (rect, scale.max(1))
                })
            })
            .ok_or_else(|| "The requested point is outside the visible desktop.".to_string())?;

        let layout = Layout::compute(point, screen_rect)?;

        let label_text = mark
            .label
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty());
        let (label_view, pill) = if let Some(text) = label_text {
            let label = NSTextField::labelWithString(&NSString::from_str(text), mtm);
            label.setFont(Some(&NSFont::boldSystemFontOfSize(13.0)));
            label.setTextColor(Some(&NSColor::whiteColor()));
            label.setDrawsBackground(false);
            label.setBordered(false);
            label.setBezeled(false);
            label.setUsesSingleLineMode(true);
            label.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
            label.setAlignment(NSTextAlignment::Center);
            label.sizeToFit();
            let pill = layout.pill_rect(label.frame().size.width);
            (pill.map(|_| label), pill)
        } else {
            (None, None)
        };

        let png = render_png(&layout, pill, scale)?;
        let data = NSData::with_bytes(&png);
        let image = NSImage::initWithData(NSImage::alloc(), &data).ok_or(DRAW_FAILED)?;
        image.setSize(NSSize::new(layout.width as f64, layout.height as f64));

        let frame = NSRect::new(
            NSPoint::new(
                layout.origin_x,
                cocoa_origin_y(primary_height, layout.origin_y, layout.height as f64),
            ),
            NSSize::new(layout.width as f64, layout.height as f64),
        );
        let content_bounds = NSRect::new(
            NSPoint::new(0.0, 0.0),
            NSSize::new(layout.width as f64, layout.height as f64),
        );

        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            NSPanel::alloc(mtm),
            frame,
            NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            NSBackingStoreType::Buffered,
            false,
        );
        unsafe {
            // SAFETY: `Marker` retains `panel` and drops it after `orderOut`/`close`,
            // so AppKit must not issue an extra release on close.
            panel.setReleasedWhenClosed(false);
        }
        panel.setFloatingPanel(true);
        panel.setBecomesKeyOnlyIfNeeded(true);
        panel.setHidesOnDeactivate(false);
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(false);
        panel.setIgnoresMouseEvents(true);
        panel.setLevel(NSStatusWindowLevel + 1);
        // Exclude ByPilot's own marker overlay from screencapture / window captures.
        panel.setSharingType(NSWindowSharingType::None);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Transient
                | NSWindowCollectionBehavior::IgnoresCycle,
        );

        let container = NSView::initWithFrame(NSView::alloc(mtm), content_bounds);
        let image_view = NSImageView::initWithFrame(NSImageView::alloc(mtm), content_bounds);
        image_view.setImage(Some(&image));
        container.addSubview(&image_view);

        if let (Some(label), Some(pill)) = (label_view, pill) {
            let text_h = label.frame().size.height.min(pill.height);
            let label_frame = NSRect::new(
                NSPoint::new(
                    pill.x + 8.0,
                    (layout.height as f64 - (pill.y + pill.height))
                        + ((pill.height - text_h) / 2.0).max(0.0),
                ),
                NSSize::new((pill.width - 16.0).max(0.0), text_h),
            );
            label.setFrame(label_frame);
            container.addSubview(&label);
        }

        panel.setContentView(Some(&container));

        let latest = foreground_window();
        if latest.map(|w| (w.window_id, w.pid, w.bounds))
            != Some((current.window_id, current.pid, bounds))
            || crate::presence::session_locked()
        {
            panel.orderOut(None);
            panel.close();
            return Err(CHANGED.into());
        }

        panel.orderFrontRegardless();

        let generation = GENERATION.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
        let alive = Arc::new(AtomicBool::new(true));
        let marker = Marker {
            owner: owner.label().into(),
            generation,
            panel,
            alive: Arc::clone(&alive),
        };
        let previous = ACTIVE.replace(Some(marker));
        drop(previous);

        let app = owner.app_handle().clone();
        let target = (current.window_id, current.pid);
        let started = Instant::now();
        std::thread::spawn(move || {
            while alive.load(Ordering::Acquire) {
                let expired = started.elapsed() >= Duration::from_secs(6)
                    || crate::presence::session_locked()
                    || foreground_window().map(|w| (w.window_id, w.pid, w.bounds))
                        != Some((target.0, target.1, bounds));
                if expired {
                    let _ = app.run_on_main_thread(move || {
                        remove_if(|marker| marker.generation == generation);
                    });
                    break;
                }
                std::thread::sleep(Duration::from_millis(80));
            }
        });

        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub(super) use appkit::{clear, foreground, show};

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn scaled_screens_preserve_edges_and_reject_changed_aspect() {
        let bounds = Bounds {
            left: -1920.0,
            top: -150.0,
            width: 1920.0,
            height: 1080.0,
        };
        let mut mark = Mark {
            window_id: "10".into(),
            pid: "20".into(),
            width: 960,
            height: 540,
            x: 0.0,
            y: 1.0,
            label: None,
        };
        let point = bounds.point(&mark).unwrap();
        assert_eq!(
            point,
            Point {
                x: -1920.0,
                y: 929.0
            }
        );
        mark.x = 1.0;
        assert_eq!(bounds.point(&mark).unwrap().x, -1.0);
        mark.height = 720;
        assert!(bounds.point(&mark).is_err());

        let empty = Bounds {
            left: 0.0,
            top: 0.0,
            width: 0.0,
            height: 100.0,
        };
        assert!(empty.point(&mark).is_err());
    }

    #[test]
    fn cocoa_origin_converts_primary_and_stacked_displays() {
        // Primary 900pt display: top panel (cg_top=0, h=108) -> cocoa y = 792.
        assert_eq!(cocoa_origin_y(900.0, 0.0, 108.0), 792.0);
        // Bottom edge of primary display: cg_top=792, h=108 -> cocoa y = 0.
        assert_eq!(cocoa_origin_y(900.0, 792.0, 108.0), 0.0);
        // Upper 1080pt display (cg_top=-1080..0): top panel -> cocoa y = 1872.
        assert_eq!(cocoa_origin_y(900.0, -1080.0, 108.0), 1872.0);
    }

    #[test]
    fn marker_png_stays_on_screen_and_keeps_target_center_transparent() {
        for width in [800.0, 1280.0] {
            let screen = Bounds {
                left: 0.0,
                top: 0.0,
                width,
                height: 600.0,
            };
            for (x, y, scale) in [(24.0, 24.0, 1), (width - 24.0, 570.0, 2)] {
                let point = Point { x, y };
                assert!(screen.contains(point));
                let layout = Layout::compute(point, screen).unwrap();
                assert!(layout.origin_x >= 0.0);
                assert!(layout.origin_y >= 0.0);
                assert!(layout.origin_x + layout.width as f64 <= width);
                assert!(layout.origin_y + layout.height as f64 <= 600.0);

                let pill = layout.pill_rect(96.0);
                assert!(pill.is_some());
                let png = render_png(&layout, pill, scale).unwrap();
                let decoder = png::Decoder::new(Cursor::new(&png));
                let mut reader = decoder.read_info().unwrap();
                let info = reader.info();
                assert_eq!(info.width, layout.width * scale);
                assert_eq!(info.height, layout.height * scale);
                let mut pixels = vec![0u8; reader.output_buffer_size().unwrap()];
                reader.next_frame(&mut pixels).unwrap();

                // Center of the halo remains transparent so the pointed control stays visible.
                let cx = ((point.x - layout.origin_x) * scale as f64).round() as usize;
                let cy = ((point.y - layout.origin_y) * scale as f64).round() as usize;
                let center_offset = (cy * (layout.width * scale) as usize + cx) * 4;
                assert_eq!(&pixels[center_offset..center_offset + 4], &[0, 0, 0, 0]);

                let mut has_opaque = false;
                let mut has_antialiased = false;
                for chunk in pixels.as_chunks::<4>().0 {
                    if chunk[3] == 255 {
                        has_opaque = true;
                    } else if chunk[3] > 0 {
                        has_antialiased = true;
                    }
                }
                assert!(has_opaque);
                assert!(has_antialiased);
            }
        }
    }
}
