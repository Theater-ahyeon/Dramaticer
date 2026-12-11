#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod prefs;
mod sidecar;
mod win_platform;
mod window_state;

use std::env;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{
    LogicalSize, Manager, PhysicalPosition, Position, RunEvent, Size, Url, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};

use prefs::{
    load_desktop_prefs, resolve_close_window_decision, save_desktop_prefs, CloseWindowDecision,
};
use sidecar::{
    format_active_tasks_confirm_message, read_live_runtime_url, resolve_paths,
    start_sidecar_with_recovery, SidecarManager,
};
use win_platform::{
    classify_navigation_url, copy_text_to_clipboard, open_external, open_folder, NavigationAction,
};
use window_state::{
    load_window_state, save_window_state, MonitorRect, WindowStateTracker, MIN_WIN_HEIGHT,
    MIN_WIN_WIDTH,
};

const MAIN_WINDOW_TITLE: &str = "Dramaticer";

fn main() {
    let headless_smoke = env::var("DRAMATICER_HEADLESS_SMOKE").as_deref() == Ok("1");
    let paths = match resolve_paths() {
        Ok(p) => p,
        Err(msg) => {
            if !headless_smoke {
                win_platform::show_error_dialog("Dramaticer 启动失败", &msg);
            } else {
                eprintln!("{msg}");
            }
            std::process::exit(1);
        }
    };

    // 单实例锁：防止同一数据目录被重复打开写坏本地 SQLite。
    let _single_instance = match win_platform::SingleInstanceGuard::acquire(&paths.data_dir) {
        Ok(Some(guard)) => guard,
        Ok(None) => {
            let signaled = win_platform::signal_existing_instance(&paths.data_dir);
            let focused = win_platform::focus_existing_window(MAIN_WINDOW_TITLE);
            if !signaled && !focused {
                if let Some(live_url) = read_live_runtime_url(&paths.data_dir) {
                    open_external(&live_url);
                }
            }
            std::process::exit(0);
        }
        Err(msg) => {
            if !headless_smoke {
                win_platform::show_error_dialog("Dramaticer 启动失败", &msg);
            } else {
                eprintln!("{msg}");
            }
            std::process::exit(1);
        }
    };

    let wake_event = win_platform::WakeEventGuard::create(&paths.data_dir).map(Arc::new);
    let wake_event_for_setup = wake_event.clone();
    let wake_event_for_exit = wake_event.clone();
    let app_exiting = Arc::new(AtomicBool::new(false));
    let app_exiting_for_setup = Arc::clone(&app_exiting);
    let app_exiting_for_exit = Arc::clone(&app_exiting);

    let initial_sidecar = match start_sidecar_with_recovery(&paths) {
        Ok(s) => s,
        Err(msg) => {
            if !headless_smoke {
                win_platform::show_error_dialog("Dramaticer 启动失败", &msg);
            } else {
                eprintln!("{msg}");
            }
            std::process::exit(1);
        }
    };

    let manager = Arc::new(SidecarManager::new(paths.clone(), initial_sidecar));
    let manager_for_setup = Arc::clone(&manager);
    let manager_for_exit = Arc::clone(&manager);

    let initial_window_state = load_window_state(&paths.data_dir);
    let initial_desktop_prefs = load_desktop_prefs(&paths.data_dir);
    let desktop_prefs = Arc::new(Mutex::new(initial_desktop_prefs));
    let desktop_prefs_for_setup = Arc::clone(&desktop_prefs);
    let tracker = Arc::new(Mutex::new(WindowStateTracker {
        state: initial_window_state.clone(),
        last_saved: Instant::now(),
    }));
    let tracker_for_setup = Arc::clone(&tracker);
    let tracker_for_exit = Arc::clone(&tracker);
    let data_dir_for_exit = paths.data_dir.clone();

    let app = tauri::Builder::default()
        .setup(move |app| {
            let current_url = manager_for_setup.current_url();
            let parsed_url: Url = current_url
                .parse()
                .map_err(|e| format!("无效的服务地址：{e}"))?;

            let monitors: Vec<MonitorRect> = app
                .available_monitors()
                .unwrap_or_default()
                .into_iter()
                .map(|m| {
                    let pos = m.position();
                    let size = m.size();
                    MonitorRect {
                        x: pos.x,
                        y: pos.y,
                        width: size.width.max(1),
                        height: size.height.max(1),
                        scale_factor: m.scale_factor().max(0.5),
                    }
                })
                .collect();
            let restored = initial_window_state.clamped_to_monitors(&monitors);

            let mut win_builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
                    .title(MAIN_WINDOW_TITLE)
                    .inner_size(f64::from(restored.width), f64::from(restored.height))
                    .min_inner_size(f64::from(MIN_WIN_WIDTH), f64::from(MIN_WIN_HEIGHT))
                    .visible(false)
                    .on_navigation(|url| match classify_navigation_url(url) {
                        NavigationAction::AllowInApp => true,
                        NavigationAction::OpenExternal => {
                            open_external(url.as_str());
                            false
                        }
                        NavigationAction::Deny => false,
                    })
                    .on_new_window(|url, _features| {
                        match classify_navigation_url(&url) {
                            NavigationAction::OpenExternal => open_external(url.as_str()),
                            NavigationAction::AllowInApp => {
                                let scheme = url.scheme();
                                if scheme.eq_ignore_ascii_case("http")
                                    || scheme.eq_ignore_ascii_case("https")
                                {
                                    open_external(url.as_str());
                                }
                            }
                            NavigationAction::Deny => {}
                        }
                        NewWindowResponse::Deny
                    });
            if restored.x.is_none() || restored.y.is_none() {
                win_builder = win_builder.center();
            }
            let window = win_builder.build()?;
            if let (Some(px), Some(py)) = (restored.x, restored.y) {
                let _ = window.set_position(Position::Physical(PhysicalPosition::new(px, py)));
                let _ = window.set_size(Size::Logical(LogicalSize::new(
                    f64::from(restored.width),
                    f64::from(restored.height),
                )));
            }
            if !headless_smoke {
                if restored.maximized {
                    let _ = window.maximize();
                }
                let _ = window.show();
                let _ = window.set_focus();
            }

            if let Some(wake_evt) = wake_event_for_setup {
                let handle_for_wake = app.handle().clone();
                let exiting_flag = Arc::clone(&app_exiting_for_setup);
                thread::spawn(move || {
                    while wake_evt.wait() {
                        if exiting_flag.load(Ordering::SeqCst) {
                            break;
                        }
                        let handle_ui = handle_for_wake.clone();
                        let _ = handle_for_wake.run_on_main_thread(move || {
                            if let Some(w) = handle_ui.get_webview_window("main") {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        });
                    }
                });
            }

            let win_for_events = window.clone();
            let tracker_for_events = Arc::clone(&tracker_for_setup);
            let data_dir_for_events = manager_for_setup.data_dir().to_path_buf();
            let manager_for_close = Arc::clone(&manager_for_setup);
            let prefs_for_close = Arc::clone(&desktop_prefs_for_setup);
            let force_close = Arc::new(AtomicBool::new(false));
            let close_confirming = Arc::new(AtomicBool::new(false));
            let close_confirming_for_tray = Arc::clone(&close_confirming);
            window.on_window_event(move |event| match event {
                WindowEvent::Resized(size) => {
                    if size.width == 0 || size.height == 0 {
                        return;
                    }
                    if win_for_events.is_minimized().unwrap_or(false) {
                        return;
                    }
                    let scale = win_for_events.scale_factor().unwrap_or(1.0).max(0.5);
                    let maximized = win_for_events.is_maximized().unwrap_or(false);
                    if let Ok(mut guard) = tracker_for_events.lock() {
                        guard.state.maximized = maximized;
                        if !maximized {
                            let logical = size.to_logical::<u32>(scale);
                            if logical.width >= MIN_WIN_WIDTH && logical.height >= MIN_WIN_HEIGHT {
                                guard.state.width = logical.width;
                                guard.state.height = logical.height;
                            }
                        }
                        if guard.last_saved.elapsed() >= Duration::from_millis(250) {
                            save_window_state(&data_dir_for_events, &guard.state);
                            guard.last_saved = Instant::now();
                        }
                    }
                }
                WindowEvent::Moved(pos) => {
                    if win_for_events.is_minimized().unwrap_or(false)
                        || win_for_events.is_maximized().unwrap_or(false)
                    {
                        return;
                    }
                    if let Ok(mut guard) = tracker_for_events.lock() {
                        guard.state.x = Some(pos.x);
                        guard.state.y = Some(pos.y);
                        guard.state.physical_position = true;
                        if guard.last_saved.elapsed() >= Duration::from_millis(250) {
                            save_window_state(&data_dir_for_events, &guard.state);
                            guard.last_saved = Instant::now();
                        }
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    if let Ok(mut guard) = tracker_for_events.lock() {
                        if !win_for_events.is_minimized().unwrap_or(false) {
                            let scale = win_for_events.scale_factor().unwrap_or(1.0).max(0.5);
                            let maximized = win_for_events.is_maximized().unwrap_or(false);
                            guard.state.maximized = maximized;
                            if !maximized {
                                if let Ok(size) = win_for_events.inner_size() {
                                    let logical = size.to_logical::<u32>(scale);
                                    if logical.width >= MIN_WIN_WIDTH
                                        && logical.height >= MIN_WIN_HEIGHT
                                    {
                                        guard.state.width = logical.width;
                                        guard.state.height = logical.height;
                                    }
                                }
                                if let Ok(pos) = win_for_events.outer_position() {
                                    guard.state.x = Some(pos.x);
                                    guard.state.y = Some(pos.y);
                                    guard.state.physical_position = true;
                                }
                            }
                        }
                        save_window_state(&data_dir_for_events, &guard.state);
                        guard.last_saved = Instant::now();
                    }

                    let close_action = prefs_for_close
                        .lock()
                        .map(|g| g.close_action)
                        .unwrap_or_default();
                    let (decision, active) = resolve_close_window_decision(
                        close_action,
                        headless_smoke,
                        force_close.load(Ordering::SeqCst),
                        close_confirming.load(Ordering::SeqCst),
                        || manager_for_close.probe_active_tasks(),
                    );
                    match decision {
                        CloseWindowDecision::AllowClose => return,
                        CloseWindowDecision::HideToTray => {
                            api.prevent_close();
                            let _ = win_for_events.hide();
                            return;
                        }
                        CloseWindowDecision::IgnorePendingConfirm => {
                            api.prevent_close();
                            return;
                        }
                        CloseWindowDecision::ConfirmActiveTasks => {
                            api.prevent_close();
                            if !close_confirming.swap(true, Ordering::SeqCst) {
                                let win_to_close = win_for_events.clone();
                                let allow_flag = Arc::clone(&force_close);
                                let confirming_flag = Arc::clone(&close_confirming);
                                let msg = format_active_tasks_confirm_message(active, "退出");
                                thread::spawn(move || {
                                    let confirmed = win_platform::confirm_warning_dialog(
                                        "确认退出 Dramaticer",
                                        &msg,
                                    );
                                    confirming_flag.store(false, Ordering::SeqCst);
                                    if confirmed {
                                        allow_flag.store(true, Ordering::SeqCst);
                                        let _ = win_to_close.close();
                                    }
                                });
                            }
                        }
                    }
                }
                _ => {}
            });

            if let Some(notice) = manager_for_setup.current_recovery_notice() {
                if !headless_smoke {
                    thread::spawn(move || {
                        win_platform::show_warning_dialog("Dramaticer 已降级启动", &notice);
                    });
                } else {
                    eprintln!("[recovery] {notice}");
                }
            }

            let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let browser_item =
                MenuItem::with_id(app, "browser", "在浏览器中打开", true, None::<&str>)?;
            let copy_url_item =
                MenuItem::with_id(app, "copy_url", "复制访问地址", true, None::<&str>)?;
            let restart_item =
                MenuItem::with_id(app, "restart", "重启后端服务", true, None::<&str>)?;
            let data_item =
                MenuItem::with_id(app, "data_dir", "打开数据目录", true, None::<&str>)?;
            let initial_close_action = desktop_prefs_for_setup
                .lock()
                .map(|g| g.close_action)
                .unwrap_or_default();
            let toggle_close_item = MenuItem::with_id(
                app,
                "toggle_close_action",
                initial_close_action.menu_label(),
                true,
                None::<&str>,
            )?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item =
                MenuItem::with_id(app, "quit", "退出 Dramaticer", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &browser_item,
                    &copy_url_item,
                    &restart_item,
                    &data_item,
                    &toggle_close_item,
                    &sep,
                    &quit_item,
                ],
            )?;

            let manager_for_menu = Arc::clone(&manager_for_setup);
            let prefs_for_menu = Arc::clone(&desktop_prefs_for_setup);
            let toggle_close_item_for_menu = toggle_close_item.clone();
            let tooltip_text = if manager_for_setup.current_recovery_notice().is_some() {
                format!("Dramaticer（已降级启动 · {current_url}）")
            } else {
                format!("Dramaticer ({current_url})")
            };

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip(tooltip_text)
                .on_menu_event(move |app_handle, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(w) = app_handle.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "browser" => {
                        let url = manager_for_menu.current_url();
                        if !url.is_empty() {
                            open_external(&url);
                        }
                    }
                    "copy_url" => {
                        let url = manager_for_menu.current_url();
                        if !url.is_empty() {
                            copy_text_to_clipboard(&url);
                        }
                    }
                    "restart" => {
                        let mgr = Arc::clone(&manager_for_menu);
                        let handle = app_handle.clone();
                        thread::spawn(move || {
                            if !headless_smoke {
                                let active = mgr.probe_active_tasks();
                                if active.total() > 0 {
                                    let msg = format_active_tasks_confirm_message(
                                        active,
                                        "重启后端服务",
                                    );
                                    if !win_platform::confirm_warning_dialog(
                                        "确认重启后端服务",
                                        &msg,
                                    ) {
                                        return;
                                    }
                                }
                            }
                            match mgr.restart() {
                                Ok(new_url) => {
                                    if let (Some(w), Ok(parsed)) =
                                        (handle.get_webview_window("main"), new_url.parse::<Url>())
                                    {
                                        let _ = w.navigate(parsed);
                                    }
                                }
                                Err(msg) => {
                                    win_platform::show_error_dialog("重启后端服务失败", &msg);
                                }
                            }
                        });
                    }
                    "data_dir" => open_folder(manager_for_menu.data_dir()),
                    "toggle_close_action" => {
                        let next_prefs = if let Ok(mut guard) = prefs_for_menu.lock() {
                            guard.close_action = guard.close_action.toggled();
                            let disk_prefs = load_desktop_prefs(manager_for_menu.data_dir());
                            guard.preferred_port = disk_prefs.preferred_port;
                            guard.last_port = disk_prefs.last_port;
                            *guard
                        } else {
                            return;
                        };
                        save_desktop_prefs(manager_for_menu.data_dir(), &next_prefs);
                        let _ = toggle_close_item_for_menu
                            .set_text(next_prefs.close_action.menu_label());
                    }
                    "quit" => {
                        if headless_smoke {
                            manager_for_menu.shutdown();
                            app_handle.exit(0);
                            return;
                        }
                        if close_confirming_for_tray.swap(true, Ordering::SeqCst) {
                            return;
                        }
                        let mgr = Arc::clone(&manager_for_menu);
                        let handle = app_handle.clone();
                        let confirming_flag = Arc::clone(&close_confirming_for_tray);
                        thread::spawn(move || {
                            let active = mgr.probe_active_tasks();
                            let should_quit = if active.total() > 0 {
                                let msg = format_active_tasks_confirm_message(active, "退出");
                                win_platform::confirm_warning_dialog("确认退出 Dramaticer", &msg)
                            } else {
                                true
                            };
                            confirming_flag.store(false, Ordering::SeqCst);
                            if should_quit {
                                mgr.shutdown();
                                handle.exit(0);
                            }
                        });
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;
            manager_for_setup.spawn_watchdog(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("初始化 Tauri 桌面壳失败");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            app_exiting_for_exit.store(true, Ordering::SeqCst);
            if let Some(ref wake_evt) = wake_event_for_exit {
                wake_evt.signal();
            }
            if let Ok(guard) = tracker_for_exit.lock() {
                save_window_state(&data_dir_for_exit, &guard.state);
            }
            manager_for_exit.shutdown();
        }
    });
}
