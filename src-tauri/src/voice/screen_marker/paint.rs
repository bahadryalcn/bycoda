//! Render a small, per-pixel-alpha surface for a click-through layered window.
use super::{DRAW_FAILED, HWND, POINT, RECT};
use std::ptr::null_mut;
use windows_sys::{
    w,
    Win32::{
        Foundation::SIZE,
        Graphics::Gdi::*,
        UI::WindowsAndMessaging::{UpdateLayeredWindow, ULW_ALPHA},
    },
};

// GDI colors use COLORREF (BGR). Keep a dark keyline around the sky-blue
// pointer for contrast on both documents and dark workspaces.
const INK: u32 = 0x352416;
const ACCENT: u32 = 0xffd354;
const PAPER: u32 = 0xffffff;

pub(super) struct Surface {
    dc: HDC,
    bitmap: HBITMAP,
    raw: *mut [u8; 4],
    size: SIZE,
    origin: POINT,
}

impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            DeleteDC(self.dc);
            DeleteObject(self.bitmap);
        }
    }
}

impl Surface {
    fn new(origin: POINT, size: SIZE) -> Result<Self, String> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: size.cx * 2,
                biHeight: -size.cy * 2,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            let dc = CreateCompatibleDC(null_mut());
            if dc.is_null() {
                return Err(DRAW_FAILED.into());
            }
            let mut bits = null_mut();
            let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            let mut image = Self {
                dc,
                bitmap,
                raw: bits.cast(),
                origin,
                size,
            };
            if bitmap.is_null() || bits.is_null() || SelectObject(dc, bitmap).is_null() {
                return Err(DRAW_FAILED.into());
            }
            image.pixels().fill([0; 4]);
            Ok(image)
        }
    }
    fn pixels(&mut self) -> &mut [[u8; 4]] {
        // The selected, top-down, double-resolution 32-bit DIB has no row padding.
        // It stays alive for this borrow. Flush GDI before touching memory directly.
        unsafe {
            GdiFlush();
            std::slice::from_raw_parts_mut(self.raw, (self.size.cx * self.size.cy * 4) as usize)
        }
    }
    fn antialias(&mut self) {
        // Average four samples in-place into the top-left quadrant. GDI leaves
        // alpha unset, so count non-empty samples for premultiplied BGRA.
        let (w, h) = (self.size.cx as usize, self.size.cy as usize);
        let stride = w * 2;
        let pixels = self.pixels();
        for y in 0..h {
            for x in 0..w {
                let i = (y * stride + x) * 2;
                let mut sum = [0u16; 4];
                for index in [i, i + 1, i + stride, i + stride + 1] {
                    let [b, g, r, _] = pixels[index];
                    if b | g | r != 0 {
                        sum[0] += b as u16;
                        sum[1] += g as u16;
                        sum[2] += r as u16;
                        sum[3] += 255;
                    }
                }
                pixels[y * stride + x] = sum.map(|v| (v / 4) as u8);
            }
        }
    }
    pub(super) fn install(&self, popup: HWND) -> Result<(), String> {
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let ok = unsafe {
            UpdateLayeredWindow(
                popup,
                null_mut(),
                &self.origin,
                &self.size,
                self.dc,
                &POINT::default(),
                0,
                &blend,
                ULW_ALPHA,
            )
        };
        if ok == 0 {
            return Err(DRAW_FAILED.into());
        }
        Ok(())
    }
}

pub(super) fn render(
    point: POINT,
    monitor: RECT,
    dpi: u32,
    label: Option<&str>,
) -> Result<Surface, String> {
    let scale = (dpi.clamp(96, 384) as f64) / 96.;
    let px = |v: i32| (v as f64 * scale).round() as i32;
    let size = SIZE {
        cx: px(316).min(monitor.right - monitor.left),
        cy: px(108).min(monitor.bottom - monitor.top),
    };
    if size.cx < px(110) || size.cy < px(100) {
        return Err(DRAW_FAILED.into());
    }
    let right = point.x - monitor.left < monitor.right - point.x;
    let down = point.y - monitor.top < monitor.bottom - point.y;
    let origin = POINT {
        x: (point.x - if right { px(24) } else { size.cx - px(24) })
            .clamp(monitor.left, monitor.right - size.cx),
        y: (point.y - if down { px(24) } else { size.cy - px(24) })
            .clamp(monitor.top, monitor.bottom - size.cy),
    };
    let mut image = Surface::new(origin, size)?;
    let dc = image.dc;
    let at = |x, y| POINT {
        x: 2 * (point.x - origin.x + if right { px(x) } else { -px(x) }),
        y: 2 * (point.y - origin.y + if down { px(y) } else { -px(y) }),
    };
    let center = at(0, 0);
    let r = 2 * px(17);
    unsafe {
        SelectObject(dc, GetStockObject(NULL_BRUSH));
        for (width, color) in [(6, INK), (3, ACCENT)] {
            let pen = CreatePen(PS_SOLID, 2 * px(width), color);
            if pen.is_null() {
                return Err(DRAW_FAILED.into());
            }
            let previous = SelectObject(dc, pen);
            let ok = Ellipse(dc, center.x - r, center.y - r, center.x + r, center.y + r) != 0
                && Polyline(dc, [at(49, 49), at(18, 18)].as_ptr(), 2) != 0
                && Polyline(dc, [at(30, 18), at(18, 18), at(18, 30)].as_ptr(), 3) != 0;
            SelectObject(dc, previous);
            DeleteObject(pen);
            if !ok {
                return Err(DRAW_FAILED.into());
            }
        }
    }
    if let Some(text) = label.map(str::trim).filter(|s| !s.is_empty()) {
        let anchor = at(44, 59);
        caption(dc, text, anchor, right, size.cx * 2, px(16))?;
    }
    image.antialias();
    Ok(image)
}

fn caption(
    dc: HDC,
    text: &str,
    anchor: POINT,
    right: bool,
    width: i32,
    unit: i32,
) -> Result<(), String> {
    let text: Vec<_> = text.encode_utf16().collect();
    let flags = DT_SINGLELINE | DT_NOPREFIX;
    let mut area = RECT::default();
    unsafe {
        let font = CreateFontW(
            -unit * 7 / 4,
            0,
            0,
            0,
            FW_SEMIBOLD as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET as u32,
            0,
            0,
            ANTIALIASED_QUALITY as u32,
            0,
            w!("Segoe UI"),
        );
        if font.is_null() {
            return Err(DRAW_FAILED.into());
        }
        let old = SelectObject(dc, font);
        DrawTextW(
            dc,
            text.as_ptr(),
            text.len() as i32,
            &mut area,
            flags | DT_CALCRECT,
        );
        let extent = (area.right + 3 * unit).min(if right { width - anchor.x } else { anchor.x });
        let x = if right { anchor.x } else { anchor.x - extent };
        let y = anchor.y - 2 * unit;
        SelectObject(dc, GetStockObject(NULL_PEN));
        SelectObject(dc, GetStockObject(DC_BRUSH));
        SetDCBrushColor(dc, INK);
        RoundRect(dc, x, y, x + extent, y + 4 * unit, 2 * unit, 2 * unit);
        SetBkMode(dc, TRANSPARENT as i32);
        SetTextColor(dc, PAPER);
        area = RECT {
            left: x + unit,
            top: y,
            right: x + extent - unit,
            bottom: y + 4 * unit,
        };
        let ok = DrawTextW(
            dc,
            text.as_ptr(),
            text.len() as i32,
            &mut area,
            flags | DT_END_ELLIPSIS | DT_CENTER | DT_VCENTER,
        );
        SelectObject(dc, old);
        DeleteObject(font);
        if ok == 0 {
            return Err(DRAW_FAILED.into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transparent_marker_stays_on_screen_and_points_without_obscuring_the_control() {
        for width in [800, 1280] {
            for (x, y, dpi) in [(24, 24, 96), (width - 24, 570, 144)] {
                let area = RECT {
                    left: 0,
                    top: 0,
                    right: width,
                    bottom: 600,
                };
                let mut image =
                    render(POINT { x, y }, area, dpi, Some("Mikrofon ayarları")).unwrap();
                let (left, top) = (image.origin.x, image.origin.y);
                let (w, h) = (image.size.cx, image.size.cy);
                assert!(left >= 0 && top >= 0 && left + w <= width && top + h <= 600);
                let pixels = image.pixels();
                assert_eq!(pixels[((y - top) * w * 2 + x - left) as usize], [0; 4]);
                let samples = (0..h)
                    .flat_map(|row| &pixels[(row * w * 2) as usize..(row * w * 2 + w) as usize]);
                assert!(samples.clone().any(|p| p[3] == 255));
                assert!(samples.clone().any(|p| p[3] > 0 && p[3] < 255));
                assert!(samples
                    .clone()
                    .all(|p| p[..3].iter().all(|channel| *channel <= p[3])));
            }
        }
    }
}
