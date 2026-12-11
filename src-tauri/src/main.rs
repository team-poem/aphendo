#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod sophie;
mod capture_windows;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::ShortcutState;
use tauri_plugin_updater::UpdaterExt;

/// One frozen frame per overlay window label (u32 LE width, height, then RGBA). `busy` spans
/// hide → grab → overlays, so a second hotkey press meanwhile is ignored.
#[derive(Default)]
struct Snip {
    busy: AtomicBool,
    sophie_was_visible: AtomicBool,
    image_was_visible: AtomicBool,
    frames: Mutex<HashMap<String, Vec<u8>>>,
}

/// Keep the latest requested task IDs until the main webview is ready to receive them.
#[derive(Default)]
struct PendingPetTodos {
    todo_ids: Mutex<Option<Vec<String>>>,
}

fn validated_pet_todo_ids(todo_ids: Vec<String>) -> Result<Vec<String>, String> {
    if todo_ids.is_empty() || todo_ids.iter().any(|id| id.trim().is_empty()) {
        return Err("열 업무가 없습니다".into());
    }
    let mut seen = HashSet::new();
    Ok(todo_ids
        .into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect())
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
async fn start_snip(app: AppHandle) -> Result<(), String> {
    let snip = app.state::<Snip>();
    if snip.busy.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let result = open_overlays(&app).await;
    if result.is_err() {
        finish_snip(app.clone(), app.state::<Snip>());
    }
    result
}

/// Freezes every monitor and covers each with its own overlay. A selection stays within one monitor:
/// macOS won't draw one window across screens of different scale.
async fn open_overlays(app: &AppHandle) -> Result<(), String> {
    let monitors = app.available_monitors().map_err(err)?;
    let focus = monitor_under_cursor(app)?;
    let mac = cfg!(target_os = "macos");
    // xcap takes physical pixels on Windows and CoreGraphics points on macOS.
    let centers: Vec<(i32, i32)> = monitors
        .iter()
        .map(|m| {
            let (pos, size, k) = (m.position(), m.size(), if mac { m.scale_factor() } else { 1.0 });
            (((pos.x as f64 + size.width as f64 / 2.0) / k) as i32, ((pos.y as f64 + size.height as f64 / 2.0) / k) as i32)
        })
        .collect();

    app.state::<Snip>().sophie_was_visible.store(app.get_webview_window("sophie").is_some_and(|w| w.is_visible().unwrap_or(false)), Ordering::SeqCst);
    app.state::<Snip>().image_was_visible.store(app.get_webview_window("capture-image").is_some_and(|w| w.is_visible().unwrap_or(false)), Ordering::SeqCst);
    for label in ["main", "pet", "sophie", "capture-image"] {
        if let Some(w) = app.get_webview_window(label) {
            w.hide().map_err(err)?;
        }
    }
    let frames = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(120));
        centers
            .into_iter()
            .map(|(cx, cy)| {
                let image = xcap::Monitor::from_point(cx, cy).and_then(|m| m.capture_image()).map_err(err)?;
                // Raw RGBA behind a width/height header: the frame never leaves the machine, so encoding is wasted time.
                let mut raw = Vec::with_capacity(8 + image.as_raw().len());
                raw.extend_from_slice(&image.width().to_le_bytes());
                raw.extend_from_slice(&image.height().to_le_bytes());
                raw.extend_from_slice(image.as_raw());
                Ok(raw)
            })
            .collect::<Result<Vec<_>, String>>()
    })
    .await
    .map_err(err)??;

    let mut focused = None;
    for (i, (monitor, frame)) in monitors.iter().zip(frames).enumerate() {
        let label = format!("overlay-{i}");
        app.state::<Snip>().frames.lock().unwrap().insert(label.clone(), frame);
        let overlay = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("overlay.html".into()))
            .title("화면 캡처")
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            // Otherwise macOS spends the first click on another monitor's overlay just activating it.
            .accept_first_mouse(true)
            .visible(false)
            .build()
            .map_err(err)?;
        let (pos, size) = (*monitor.position(), *monitor.size());
        // macOS converts physical coords with the window's *current* screen scale, which breaks on mixed-DPI
        // setups (the overlay landed on the Retina screen at 2x). Points are global there; Windows uses pixels.
        if mac {
            let k = monitor.scale_factor();
            overlay.set_position(LogicalPosition::new(pos.x as f64 / k, pos.y as f64 / k)).map_err(err)?;
            overlay.set_size(LogicalSize::new(size.width as f64 / k, size.height as f64 / k)).map_err(err)?;
        } else {
            overlay.set_position(PhysicalPosition::new(pos.x, pos.y)).map_err(err)?;
            overlay.set_size(PhysicalSize::new(size.width, size.height)).map_err(err)?;
        }
        overlay.show().map_err(err)?;
        // Covers the macOS menu bar without a new Space; elsewhere it is plain fullscreen on this monitor.
        overlay.set_simple_fullscreen(true).map_err(err)?;
        if monitor.position() == focus.position() {
            focused = Some(overlay);
        }
    }
    match focused {
        Some(w) => w.set_focus().map_err(err),
        None => Ok(()),
    }
}

/// `Monitor::position/size` are in each monitor's own pixels, so on macOS mixed-DPI setups they only
/// line up after dividing by that monitor's scale (points). The cursor there comes back in points ×
/// the primary screen's scale, which is why `monitor_from_point` picks the wrong screen.
fn monitor_under_cursor(app: &AppHandle) -> Result<tauri::Monitor, String> {
    let primary = app.primary_monitor().map_err(err)?.ok_or("모니터를 찾을 수 없음")?;
    let cursor = app.cursor_position().map_err(err)?;
    let mac = cfg!(target_os = "macos");
    let k0 = if mac { primary.scale_factor() } else { 1.0 };
    let (cx, cy) = (cursor.x / k0, cursor.y / k0);
    let hit = app.available_monitors().map_err(err)?.into_iter().find(|m| {
        let k = if mac { m.scale_factor() } else { 1.0 };
        let (x, y) = (m.position().x as f64 / k, m.position().y as f64 / k);
        let (w, h) = (m.size().width as f64 / k, m.size().height as f64 / k);
        cx >= x && cx < x + w && cy >= y && cy < y + h
    });
    Ok(hit.unwrap_or(primary))
}

#[tauri::command]
fn frozen_image(window: tauri::WebviewWindow, snip: State<Snip>) -> Result<tauri::ipc::Response, String> {
    snip.frames.lock().unwrap().get(window.label()).cloned().map(tauri::ipc::Response::new).ok_or_else(|| "캡처된 화면 없음".into())
}

/// Idempotent: closes every overlay, drops the frames, re-shows the widget.
#[tauri::command]
fn finish_snip(app: AppHandle, snip: State<Snip>) {
    snip.frames.lock().unwrap().clear();
    for (label, w) in app.webview_windows() {
        if label.starts_with("overlay-") {
            let _ = w.destroy();
        }
    }
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.show();
    }
    if snip.sophie_was_visible.swap(false, Ordering::SeqCst) {
        if let Some(window) = app.get_webview_window("sophie") { let _ = window.show(); }
    }
    if snip.image_was_visible.swap(false, Ordering::SeqCst) {
        if let Some(window) = app.get_webview_window("capture-image") { let _ = window.show(); }
    }
    let _ = show_main(app);
    snip.busy.store(false, Ordering::SeqCst);
}

#[tauri::command]
fn show_main(app: AppHandle) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("메인 창 없음")?;
    main.unminimize().map_err(err)?;
    main.show().map_err(err)?;
    main.set_focus().map_err(err)
}

#[tauri::command]
fn open_pet_todos(
    app: AppHandle,
    pending: State<PendingPetTodos>,
    todo_ids: Vec<String>,
) -> Result<(), String> {
    let ids = validated_pet_todo_ids(todo_ids)?;
    *pending.todo_ids.lock().map_err(err)? = Some(ids);
    show_main(app.clone())?;
    // This is only a wakeup: IDs remain available even if the main listener has not mounted yet.
    app.emit_to("main", "pet-navigation", ()).map_err(err)
}

#[tauri::command]
fn open_weekly(app: AppHandle) -> Result<(), String> {
    show_main(app.clone())?;
    app.emit_to("main", "open-page", "weekly").map_err(err)
}

#[tauri::command]
fn open_update(app: AppHandle) -> Result<(), String> {
    show_main(app.clone())?;
    app.emit_to("main", "open-page", "update").map_err(err)
}

#[tauri::command]
fn take_pet_todos(pending: State<PendingPetTodos>) -> Result<Option<Vec<String>>, String> {
    Ok(pending.todo_ids.lock().map_err(err)?.take())
}

const AUTOSTART_ARG: &str = "--autostart";

const PET_SIZE: (f64, f64) = (240.0, 200.0);

/// Idempotent. The pet sits at the bottom-right of the primary monitor's work area, clear of the taskbar and dock.
// Async: building a window inside a sync command deadlocks WebView2 on Windows.
#[tauri::command]
async fn set_pet(app: AppHandle, visible: bool) -> Result<(), String> {
    // Async commands run concurrently; two calls must not both find no pet and build two.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let existing = app.get_webview_window("pet");
    if !visible {
        existing.map_or(Ok(()), |w| w.destroy().map_err(err))?;
        // A hidden main window is reachable only through the pet, so it comes back with it.
        if app.get_webview_window("main").is_some_and(|m| !m.is_visible().unwrap_or(true)) {
            show_main(app)?;
        }
        return Ok(());
    }
    if existing.is_some() {
        return Ok(());
    }
    let monitor = app.primary_monitor().map_err(err)?.ok_or("모니터를 찾을 수 없음")?;
    let area = monitor.work_area();
    let k = monitor.scale_factor();
    let (x, y) = ((area.position.x as f64 + area.size.width as f64) / k - PET_SIZE.0, (area.position.y as f64 + area.size.height as f64) / k - PET_SIZE.1);
    let pet = WebviewWindowBuilder::new(&app, "pet", WebviewUrl::App("pet.html".into()))
        .title("Mozzi Pet")
        .inner_size(PET_SIZE.0, PET_SIZE.1)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .visible(false)
        .build()
        .map_err(err)?;
    if cfg!(target_os = "macos") {
        pet.set_position(LogicalPosition::new(x, y)).map_err(err)?;
    } else {
        pet.set_position(PhysicalPosition::new((x * k) as i32, (y * k) as i32)).map_err(err)?;
    }
    pet.show().map_err(err)
}

/// The newer version on the release feed, if any.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    let update = app.updater().map_err(err)?.check().await.map_err(err)?;
    Ok(update.map(|u| u.version))
}

/// Downloads, verifies the signature, installs, restarts. On Windows the installer closes the app itself.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let Some(update) = app.updater().map_err(err)?.check().await.map_err(err)? else {
        return Err("이미 최신 버전입니다".into());
    };
    update.download_and_install(|_, _| {}, || {}).await.map_err(err)?;
    app.restart();
}

#[cfg(windows)]
fn set_taskbar_icon(window: &tauri::WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{LoadIconW, SendMessageW, ICON_BIG, WM_SETICON};

    // Tauri sets the small window icon; set the large icon from the same executable resource.
    unsafe {
        let module = GetModuleHandleW(PCWSTR::null())?;
        let resource = PCWSTR(tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID as usize as *const u16);
        let icon = LoadIconW(Some(module.into()), resource)?;
        SendMessageW(window.hwnd()?, WM_SETICON, Some(WPARAM(ICON_BIG as usize)), Some(LPARAM(icon.0 as isize)));
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // Run before global shortcuts and setup: reopening the shortcut must restore the
        // existing (possibly hidden) window, not start another server or register hotkeys twice.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Err(e) = show_main(app.clone()) {
                eprintln!("could not restore the existing window: {e}");
            }
        }))
        .manage(Snip::default())
        .manage(PendingPetTodos::default())
        .manage(sophie::PendingSuggestion::default())
        .manage(capture_windows::CaptureWindows::default())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_shortcuts(["alt+shift+s"])
                .expect("valid shortcut")
                .with_handler(|app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = start_snip(app).await {
                                eprintln!("snip failed: {e}");
                            }
                        });
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::Builder::new().arg(AUTOSTART_ARG).build())
        .invoke_handler(tauri::generate_handler![
            start_snip,
            open_weekly,
            open_update,
            frozen_image,
            finish_snip,
            check_update,
            install_update,
            set_pet,
            show_main,
            open_pet_todos,
            take_pet_todos,
            sophie::open_sophie,
            sophie::review_sophie_suggestion,
            sophie::take_sophie_suggestion,
            capture_windows::open_capture_review,
            capture_windows::take_capture_review,
            capture_windows::open_capture_image,
            capture_windows::current_capture_image
        ])
        // Closing the main window quits the app, pet included; there is no tray to bring a hidden window back.
        .on_window_event(|window, event| {
            if window.label() == "sophie" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .setup(|app| {
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                if let Err(e) = set_taskbar_icon(&window) {
                    eprintln!("taskbar icon failed: {e}");
                }
            }
            // Started at login: wait in the taskbar instead of opening over whatever the user does first.
            if std::env::args().any(|a| a == AUTOSTART_ARG) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.minimize();
                }
            }
            // Only the first instance reaches setup; reopening the app restores its main window.
            tauri::async_runtime::spawn(async {
                if let Err(e) = capture_core::serve(capture_core::data_dir(), None, capture_core::PORT).await {
                    eprintln!("core server stopped: {e}");
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run tauri app");
}

#[cfg(test)]
mod tests {
    use super::validated_pet_todo_ids;

    #[test]
    fn pet_navigation_preserves_id_order_and_removes_duplicates() {
        let ids = vec!["task-b", "task-a", "task-b"]
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            validated_pet_todo_ids(ids).unwrap(),
            vec!["task-b", "task-a"]
        );
    }

    #[test]
    fn pet_navigation_rejects_missing_targets() {
        for ids in [
            vec![],
            vec![String::new()],
            vec!["task-a".into(), " \t".into()],
        ] {
            assert!(validated_pet_todo_ids(ids).is_err());
        }
    }
}
