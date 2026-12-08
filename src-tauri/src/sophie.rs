use serde_json::Value;
use std::collections::VecDeque;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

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

// Async window creation avoids WebView2's synchronous-command deadlock.
#[tauri::command]
pub async fn open_sophie(app: AppHandle) -> Result<(), String> {
    static CREATE: Mutex<()> = Mutex::new(());
    let _turn = CREATE.lock().map_err(super::err)?;
    let window = match app.get_webview_window("sophie") {
        Some(window) => window,
        None => {
            let monitor = super::monitor_under_cursor(&app)?;
            let area = monitor.work_area();
            let scale = monitor.scale_factor();
            let available_w = area.size.width as f64 / scale;
            let available_h = area.size.height as f64 / scale;
            let width = 460.0_f64.min(available_w);
            let height = 650.0_f64.min(available_h);
            WebviewWindowBuilder::new(&app, "sophie", WebviewUrl::App("sophie.html".into()))
                .title("쏘피 · Mozzi")
                .inner_size(width, height)
                .min_inner_size(360.0_f64.min(width), 420.0_f64.min(height))
                .position(
                    area.position.x as f64 / scale + (available_w - width - 24.0).max(0.0),
                    area.position.y as f64 / scale + (available_h - height - 24.0).max(0.0),
                )
                .decorations(false)
                .resizable(true)
                .visible(false)
                .build()
                .map_err(super::err)?
        }
    };
    window.unminimize().map_err(super::err)?;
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
