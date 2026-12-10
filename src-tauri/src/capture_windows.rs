use std::collections::VecDeque;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
pub struct CaptureWindows {
    review: Mutex<VecDeque<String>>,
    image: Mutex<Option<String>>,
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 128 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err("캡처 ID가 올바르지 않습니다".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn open_capture_review(app: AppHandle, capture_id: String) -> Result<(), String> {
    validate_id(&capture_id)?;
    let state = app.state::<CaptureWindows>();
    let mut queue = state.review.lock().map_err(super::err)?;
    if !queue.contains(&capture_id) { queue.push_back(capture_id); }
    drop(queue);
    super::show_main(app.clone())?;
    app.emit_to("main", "capture-review-navigation", ()).map_err(super::err)
}

#[tauri::command]
pub fn take_capture_review(state: State<CaptureWindows>) -> Option<String> {
    state.review.lock().ok()?.pop_front()
}

#[tauri::command]
pub fn current_capture_image(state: State<CaptureWindows>) -> Option<String> {
    state.image.lock().ok()?.clone()
}

// Async construction avoids WebView2's synchronous-command window creation deadlock.
#[tauri::command]
pub async fn open_capture_image(app: AppHandle, capture_id: String) -> Result<(), String> {
    validate_id(&capture_id)?;
    static CREATE: Mutex<()> = Mutex::new(());
    let _turn = CREATE.lock().map_err(super::err)?;
    *app.state::<CaptureWindows>().image.lock().map_err(super::err)? = Some(capture_id.clone());
    let window = match app.get_webview_window("capture-image") {
        Some(window) => window,
        None => {
            let monitor = super::monitor_under_cursor(&app)?;
            let area = monitor.work_area();
            let scale = monitor.scale_factor();
            let width = 1000.0_f64.min(area.size.width as f64 / scale);
            let height = 800.0_f64.min(area.size.height as f64 / scale);
            let window = WebviewWindowBuilder::new(&app, "capture-image", WebviewUrl::App("capture-image.html".into()))
                .title("캡처 원본 · 모찌상사")
                .inner_size(width, height)
                .min_inner_size(320.0_f64.min(width), 360.0_f64.min(height))
                .decorations(true)
                .resizable(true)
                .visible(false)
                .build().map_err(super::err)?;
            // Position on the target monitor before sizing; Windows monitors can have different DPI.
            if cfg!(target_os = "macos") {
                window.set_position(LogicalPosition::new(area.position.x as f64 / scale, area.position.y as f64 / scale)).map_err(super::err)?;
            } else {
                window.set_position(PhysicalPosition::new(area.position.x, area.position.y)).map_err(super::err)?;
            }
            // A decorated window's outer frame must fit too, especially on low-height displays.
            let outer = window.outer_size().map_err(super::err)?;
            let inner = window.inner_size().map_err(super::err)?;
            let available_width = area.size.width.saturating_sub(outer.width.saturating_sub(inner.width)).max(1);
            let available_height = area.size.height.saturating_sub(outer.height.saturating_sub(inner.height)).max(1);
            let target_width = ((width * scale).round() as u32).min(available_width);
            let target_height = ((height * scale).round() as u32).min(available_height);
            window.set_min_size(Some(LogicalSize::new(320.0_f64.min(available_width as f64 / scale), 360.0_f64.min(available_height as f64 / scale)))).map_err(super::err)?;
            if cfg!(target_os = "macos") {
                window.set_size(LogicalSize::new(target_width as f64 / scale, target_height as f64 / scale)).map_err(super::err)?;
            } else {
                window.set_size(PhysicalSize::new(target_width, target_height)).map_err(super::err)?;
            }
            window
        }
    };
    window.emit("capture-image", &capture_id).map_err(super::err)?;
    window.unminimize().map_err(super::err)?;
    window.show().map_err(super::err)?;
    window.set_focus().map_err(super::err)
}

#[cfg(test)]
mod tests {
    use super::validate_id;
    #[test]
    fn rejects_navigation_and_script_fragments() {
        for id in ["", "../secret", "a?url=http://bad", "a#fragment", "한글", "a/b"] { assert!(validate_id(id).is_err()); }
        assert!(validate_id("capture-2026_12-abc").is_ok());
    }
}
