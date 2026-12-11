use serde_json::Value;
use std::collections::VecDeque;
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

#[derive(Default)]
pub struct PendingSuggestion(pub Mutex<VecDeque<Value>>);

fn validate_draft(draft: &Value) -> Result<(), String> {
    let title = draft.get("title").and_then(Value::as_str).unwrap_or("");
    let detail = draft.get("detail").and_then(Value::as_str).unwrap_or("");
    if title.trim().is_empty() || title.chars().count() > 500 || detail.chars().count() > 20_000 {
        return Err("등록안의 제목 또는 내용이 올바르지 않습니다".into());
    }
    if let Some(due) = draft.get("due").filter(|v| !v.is_null()) {
        let date = due.as_str().ok_or("마감일 형식이 올바르지 않습니다")?;
        if date.len() != 10
            || !date.bytes().enumerate().all(|(i, b)| {
                if i == 4 || i == 7 {
                    b == b'-'
                } else {
                    b.is_ascii_digit()
                }
            })
        {
            return Err("마감일 형식이 올바르지 않습니다".into());
        }
        let year: u32 = date[..4].parse().unwrap_or(0);
        let month: u32 = date[5..7].parse().unwrap_or(0);
        let day: u32 = date[8..].parse().unwrap_or(0);
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let days = match month {
            2 if leap => 29,
            2 => 28,
            4 | 6 | 9 | 11 => 30,
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            _ => 0,
        };
        if year == 0 || day == 0 || day > days {
            return Err("존재하지 않는 마감일입니다".into());
        }
    }
    Ok(())
}

/// Physical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// Right-aligned with the pets and clear of them by `gap`, above when it fits, else on the roomier side,
/// so the pets stay clickable. Without pets, bottom-right of the work area.
fn chat_rect(area: Rect, pets: Option<Rect>, w: f64, h: f64, gap: f64, margin: f64) -> Rect {
    let w = w.min(area.w);
    let bottom = area.y + area.h;
    let (right, y, h) = match pets {
        Some(p) => {
            let above = (p.y - gap - area.y).max(0.0);
            let below = (bottom - (p.y + p.h + gap)).max(0.0);
            if above >= h || above >= below {
                let h = h.min(above);
                (p.x + p.w, p.y - gap - h, h)
            } else {
                (p.x + p.w, p.y + p.h + gap, h.min(below))
            }
        }
        None => {
            let h = h.min(area.h);
            (area.x + area.w - margin, (bottom - margin - h).max(area.y), h)
        }
    };
    Rect { x: (right - w).clamp(area.x, area.x + area.w - w), y, w, h }
}

fn place(app: &AppHandle, window: &WebviewWindow, logical_size: (f64, f64)) -> Result<(), String> {
    let pets = app.get_webview_window("pet").filter(|p| p.is_visible().unwrap_or(false));
    let monitor = match pets.as_ref().and_then(|p| p.current_monitor().ok().flatten()) {
        Some(monitor) => monitor,
        None => super::monitor_under_cursor(app)?,
    };
    let k = monitor.scale_factor();
    let a = monitor.work_area();
    let area = Rect { x: a.position.x as f64, y: a.position.y as f64, w: a.size.width as f64, h: a.size.height as f64 };
    let pets = match pets {
        Some(p) => {
            let (pos, size) = (p.outer_position().map_err(super::err)?, p.outer_size().map_err(super::err)?);
            Some(Rect { x: pos.x as f64, y: pos.y as f64, w: size.width as f64, h: size.height as f64 })
        }
        None => None,
    };
    let r = chat_rect(area, pets, logical_size.0 * k, logical_size.1 * k, 12.0 * k, 24.0 * k);
    let (w, h) = (r.w / k, r.h / k);
    window.set_min_size(Some(LogicalSize::new(360.0_f64.min(w), 420.0_f64.min(h)))).map_err(super::err)?;
    // Same reason as the capture overlay: macOS converts physical coordinates with the window's current screen scale.
    if cfg!(target_os = "macos") {
        window.set_size(LogicalSize::new(w, h)).map_err(super::err)?;
        window.set_position(LogicalPosition::new(r.x / k, r.y / k)).map_err(super::err)
    } else {
        window.set_size(PhysicalSize::new(r.w.round() as u32, r.h.round() as u32)).map_err(super::err)?;
        window.set_position(PhysicalPosition::new(r.x.round() as i32, r.y.round() as i32)).map_err(super::err)
    }
}

// Async window creation avoids WebView2's synchronous-command deadlock.
#[tauri::command]
pub async fn open_sophie(app: AppHandle) -> Result<(), String> {
    static CREATE: Mutex<()> = Mutex::new(());
    let _turn = CREATE.lock().map_err(super::err)?;
    let window = match app.get_webview_window("sophie") {
        Some(window) if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) => {
            return window.set_focus().map_err(super::err);
        }
        Some(window) => {
            // A window the user resized keeps its size; only its spot follows the pets.
            let size = window.inner_size().map_err(super::err)?.to_logical::<f64>(window.scale_factor().map_err(super::err)?);
            window.unminimize().map_err(super::err)?;
            place(&app, &window, (size.width, size.height))?;
            window
        }
        None => {
            let window = WebviewWindowBuilder::new(&app, "sophie", WebviewUrl::App("sophie.html".into()))
                .title("모찌 · Mozzi")
                .inner_size(460.0, 650.0)
                .decorations(false)
                .resizable(true)
                .visible(false)
                .build()
                .map_err(super::err)?;
            place(&app, &window, (460.0, 650.0))?;
            window
        }
    };
    window.show().map_err(super::err)?;
    window.set_focus().map_err(super::err)
}

/// Only transports a draft to the existing registration form. This never writes a task.
#[tauri::command]
pub fn review_sophie_suggestion(
    app: AppHandle,
    pending: State<PendingSuggestion>,
    draft: Value,
) -> Result<(), String> {
    validate_draft(&draft)?;
    let mut slot = pending.0.lock().map_err(super::err)?;
    if slot.len() >= 12 {
        return Err("앞선 등록안을 확인한 뒤 다시 시도해주세요".into());
    }
    super::show_main(app.clone())?;
    slot.push_back(draft);
    drop(slot);
    // Queued content survives a listener that has not mounted yet.
    app.emit_to("main", "sophie-suggestion", ())
        .map_err(super::err)
}

#[tauri::command]
pub fn take_sophie_suggestion(pending: State<PendingSuggestion>) -> Result<Option<Value>, String> {
    Ok(pending.0.lock().map_err(super::err)?.pop_front())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn overlaps(a: Rect, b: Rect) -> bool {
        a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    }

    #[test]
    fn chat_never_covers_the_pets_on_any_scale() {
        for k in [1.0, 1.25, 1.5, 2.0] {
            // A 1080p work area above a 48px taskbar, scaled; the pets sit bottom-right as set_pet puts them.
            let area = Rect { x: 0.0, y: 0.0, w: 1920.0 * k, h: 1032.0 * k };
            let pets = Rect { x: area.w - 240.0 * k, y: area.h - 200.0 * k, w: 240.0 * k, h: 200.0 * k };
            let chat = chat_rect(area, Some(pets), 460.0 * k, 650.0 * k, 12.0 * k, 24.0 * k);
            assert!(!overlaps(chat, pets), "scale {k}: {chat:?}");
            assert_eq!(chat.y + chat.h, pets.y - 12.0 * k, "sits just above the pets");
            assert_eq!(chat.x + chat.w, pets.x + pets.w, "right-aligned with the pets");
            assert_eq!(chat.h, 650.0 * k, "full height fits above");
        }
    }

    #[test]
    fn chat_shrinks_or_moves_below_when_the_pets_leave_no_room_above() {
        let area = Rect { x: 0.0, y: 0.0, w: 1366.0, h: 728.0 };
        let low = Rect { x: 1126.0, y: 528.0, w: 240.0, h: 200.0 };
        let chat = chat_rect(area, Some(low), 460.0, 650.0, 12.0, 24.0);
        assert!(!overlaps(chat, low) && chat.y >= area.y, "{chat:?}");
        assert_eq!(chat.h, 516.0, "shrinks to the room above");
        let dragged_up = Rect { x: 600.0, y: 40.0, w: 240.0, h: 200.0 };
        let chat = chat_rect(area, Some(dragged_up), 460.0, 650.0, 12.0, 24.0);
        assert!(!overlaps(chat, dragged_up) && chat.y + chat.h <= area.y + area.h, "{chat:?}");
        assert_eq!(chat.y, 252.0, "opens below pets dragged to the top");
        // A second monitor to the left at negative coordinates.
        let left = Rect { x: -1920.0, y: 0.0, w: 1920.0, h: 1040.0 };
        let pets = Rect { x: -240.0, y: 840.0, w: 240.0, h: 200.0 };
        let chat = chat_rect(left, Some(pets), 460.0, 650.0, 12.0, 24.0);
        assert!(!overlaps(chat, pets) && chat.x >= left.x && chat.x + chat.w <= 0.0, "{chat:?}");
    }

    #[test]
    fn chat_without_pets_keeps_the_bottom_right_corner() {
        let area = Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1040.0 };
        assert_eq!(chat_rect(area, None, 460.0, 650.0, 12.0, 24.0), Rect { x: 1436.0, y: 366.0, w: 460.0, h: 650.0 });
    }

    #[test]
    fn accepts_reviewable_draft_and_rejects_empty_or_unbounded_input() {
        assert!(validate_draft(
            &json!({"title":"심사지 검토","detail":"배점 확인","due":"2026-12-04"})
        )
        .is_ok());
        assert!(validate_draft(&json!({"title":"  "})).is_err());
        assert!(validate_draft(&json!({"title":"a".repeat(501)})).is_err());
        assert!(validate_draft(&json!({"title":"심사지","due":"금요일"})).is_err());
        assert!(validate_draft(&json!({"title":"심사지","due":"2026-02-30"})).is_err());
        assert!(validate_draft(&json!({"title":"심사지","due":"2028-02-29"})).is_ok());
    }
}
