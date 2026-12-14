#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod prefs;
mod safe_mode;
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
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{
    DragDropEvent, LogicalSize, Manager, PhysicalPosition, Position, RunEvent, Size, Url,
    WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

use prefs::{
    load_desktop_prefs, resolve_close_window_decision, save_desktop_prefs, CloseWindowDecision,
};
use safe_mode::{
    append_safe_mode_query, begin_startup_and_check_safe_mode, build_file_drop_eval_script,
    collect_cli_open_paths, mark_clean_shutdown,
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

fn should_dispatch_cli_drop_on_page_load(event: PageLoadEvent, url: &Url) -> bool {
    if !matches!(event, PageLoadEvent::Finished) {
        return false;
    }
    let scheme = url.scheme();
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    classify_navigation_url(url) == NavigationAction::AllowInApp
}

fn main() {
    let cli_args: Vec<String> = env::args().collect();
    let headless_smoke = env::var("DRAMATICER_HEADLESS_SMOKE").as_deref() == Ok("1");
    let mut paths = match resolve_paths() {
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
    let cli_open_paths = collect_cli_open_paths(&cli_args);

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

    let safe_mode_env = env::var("DRAMATICER_SAFE_MODE").ok();
    let safe_mode_decision =
        begin_startup_and_check_safe_mode(&paths.data_dir, &cli_args, safe_mode_env.as_deref());
    paths.safe_mode = safe_mode_decision.enabled;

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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let current_url = append_safe_mode_query(
                &manager_for_setup.current_url(),
                manager_for_setup.data_dir().exists() && safe_mode_decision.enabled,
            );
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

            let pending_cli_drop_script = Arc::new(Mutex::new(if cli_open_paths.is_empty() {
                None
            } else {
                build_file_drop_eval_script(&cli_open_paths)
            }));
            let pending_cli_drop_for_load = Arc::clone(&pending_cli_drop_script);

            let mut win_builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
                    .title(MAIN_WINDOW_TITLE)
                    .inner_size(f64::from(restored.width), f64::from(restored.height))
                    .min_inner_size(f64::from(MIN_WIN_WIDTH), f64::from(MIN_WIN_HEIGHT))
                    .visible(false)
                    .on_page_load(move |webview_win, payload| {
                        if !should_dispatch_cli_drop_on_page_load(payload.event(), payload.url()) {
                            return;
                        }
                        if let Some(script) = pending_cli_drop_for_load
                            .lock()
                            .ok()
                            .and_then(|mut g| g.take())
                        {
                            let _ = webview_win.eval(&script);
                        }
                    })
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
                WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                    if let Some(script) = build_file_drop_eval_script(paths) {
                        let _ = win_for_events.eval(&script);
                    }
                }
                _ => {}
            });

            if safe_mode_decision.enabled {
                let reason = if safe_mode_decision.explicit_flag {
                    "已通过启动参数/环境变量进入安全模式：已暂停自定义样式与非核心扩展，可在界面顶部横幅恢复默认配置。".to_string()
                } else {
                    format!(
                        "检测到连续 {} 次异常退出，已自动进入崩溃安全模式：已暂停自定义样式与非核心扩展。",
                        safe_mode_decision.consecutive_crashes
                    )
                };
                if !headless_smoke {
                    thread::spawn(move || {
                        win_platform::show_warning_dialog("Dramaticer 安全模式", &reason);
                    });
                } else {
                    eprintln!("[safe-mode] {reason}");
                }
            }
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
            mark_clean_shutdown(&data_dir_for_exit);
            manager_for_exit.shutdown();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updater_artifacts_and_trust_config_are_enabled() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["bundle"]["createUpdaterArtifacts"], true);
        let plugins = config["plugins"].as_object().expect("plugins map");
        assert_eq!(plugins.len(), 1, "仅保留当前存在的 updater 插件配置");
        let updater = &config["plugins"]["updater"];
        let pubkey = updater["pubkey"].as_str().expect("updater public key");
        let public_key = base64::Engine::decode(
            &base64::engine::general_purpose::STANDARD,
            pubkey,
        )
        .expect("updater 公钥外层 base64");
        let public_key = String::from_utf8(public_key).expect("updater 公钥 UTF-8");
        let public_key = public_key.lines().last().expect("minisign 公钥正文");
        minisign_verify::PublicKey::from_base64(public_key).expect("有效的 minisign 公钥");
        let endpoints = updater["endpoints"].as_array().expect("updater endpoints");
        assert_eq!(
            endpoints,
            &vec![serde_json::json!(
                "https://updates.dramaticer.example/{{target}}/{{arch}}/latest.json"
            )]
        );
        assert!(endpoints.iter().all(|endpoint| endpoint
            .as_str()
            .is_some_and(|url| url.starts_with("https://"))));
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert!(capability["permissions"]
            .as_array()
            .is_some_and(|permissions| permissions.iter().any(|p| p == "updater:default")));
    }

    #[test]
    fn cli_drop_only_dispatches_on_finished_in_app_http_load() {
        let app_url = Url::parse("http://127.0.0.1:18787/").unwrap();
        let blank_url = Url::parse("about:blank").unwrap();
        let external_url = Url::parse("https://example.com/").unwrap();

        assert!(should_dispatch_cli_drop_on_page_load(
            PageLoadEvent::Finished,
            &app_url
        ));
        assert!(!should_dispatch_cli_drop_on_page_load(
            PageLoadEvent::Started,
            &app_url
        ));
        assert!(!should_dispatch_cli_drop_on_page_load(
            PageLoadEvent::Finished,
            &blank_url
        ));
        assert!(!should_dispatch_cli_drop_on_page_load(
            PageLoadEvent::Finished,
            &external_url
        ));
    }
}
