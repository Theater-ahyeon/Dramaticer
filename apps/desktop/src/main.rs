#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{
    LogicalSize, Manager, PhysicalPosition, Position, RunEvent, Size, Url, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};

const MAIN_WINDOW_TITLE: &str = "Dramaticer";
const DEFAULT_WIN_WIDTH: u32 = 1280;
const DEFAULT_WIN_HEIGHT: u32 = 840;
const MIN_WIN_WIDTH: u32 = 900;
const MIN_WIN_HEIGHT: u32 = 620;
const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(2500);
const STATUS_PROBE_TIMEOUT: Duration = Duration::from_millis(350);
const SHUTDOWN_TOKEN_ENV: &str = "DRAMATICER_SHUTDOWN_TOKEN";
const SHUTDOWN_TOKEN_HEADER: &str = "X-Dramaticer-Shutdown-Token";

#[cfg(windows)]
mod win_platform {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::{Child, Command};
    use std::ptr;

    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForSingleObject,
        EVENT_MODIFY_STATE, INFINITE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, IsIconic, MessageBoxW, SetForegroundWindow, ShowWindow, IDYES,
        MB_DEFBUTTON2, MB_ICONERROR, MB_ICONWARNING, MB_OK, MB_YESNO, SW_RESTORE, SW_SHOW,
    };

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn encode_wide_null(text: &str) -> Vec<u16> {
        OsStr::new(text).encode_wide().chain(Some(0)).collect()
    }

    pub struct JobGuard {
        handle: HANDLE,
    }

    // HANDLE 仅在主进程关闭时释放，可安全跨线程存放在 SidecarState 中。
    unsafe impl Send for JobGuard {}
    unsafe impl Sync for JobGuard {}

    impl JobGuard {
        pub fn create() -> Option<Self> {
            unsafe {
                let handle = CreateJobObjectW(ptr::null(), ptr::null());
                if handle.is_null() {
                    return None;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    CloseHandle(handle);
                    return None;
                }
                Some(Self { handle })
            }
        }

        pub fn attach(&self, child: &Child) {
            unsafe {
                let proc_handle = child.as_raw_handle() as HANDLE;
                let _ = AssignProcessToJobObject(self.handle, proc_handle);
            }
        }
    }

    impl Drop for JobGuard {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    CloseHandle(self.handle);
                }
                self.handle = ptr::null_mut();
            }
        }
    }

    pub struct SingleInstanceGuard {
        handle: HANDLE,
    }

    unsafe impl Send for SingleInstanceGuard {}
    unsafe impl Sync for SingleInstanceGuard {}

    impl SingleInstanceGuard {
        /// 创建命名互斥锁，防止同一数据目录被双开写坏 SQLite；若已有实例运行返回 `Ok(None)`。
        pub fn acquire(data_dir: &Path) -> Result<Option<Self>, String> {
            let name = super::mutex_name_for_data_dir(data_dir);
            let wide = encode_wide_null(&name);
            unsafe {
                let handle = CreateMutexW(ptr::null(), 0, wide.as_ptr());
                if handle.is_null() {
                    return Err(format!("无法创建单实例互斥锁（错误码 {}）", GetLastError()));
                }
                if GetLastError() == ERROR_ALREADY_EXISTS {
                    CloseHandle(handle);
                    return Ok(None);
                }
                Ok(Some(Self { handle }))
            }
        }
    }

    impl Drop for SingleInstanceGuard {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    CloseHandle(self.handle);
                }
                self.handle = ptr::null_mut();
            }
        }
    }

    /// 命名自动复位事件：用于二次启动时由主实例自身唤醒托盘隐藏或最小化窗口，绕开后台进程前台抢焦限制。
    pub struct WakeEventGuard {
        handle: HANDLE,
    }

    unsafe impl Send for WakeEventGuard {}
    unsafe impl Sync for WakeEventGuard {}

    impl WakeEventGuard {
        pub fn create(data_dir: &Path) -> Option<Self> {
            let name = super::event_name_for_data_dir(data_dir);
            let wide = encode_wide_null(&name);
            unsafe {
                let handle = CreateEventW(ptr::null(), 0, 0, wide.as_ptr());
                if handle.is_null() {
                    return None;
                }
                Some(Self { handle })
            }
        }

        pub fn wait(&self) -> bool {
            unsafe { WaitForSingleObject(self.handle, INFINITE) == WAIT_OBJECT_0 }
        }

        pub fn signal(&self) {
            if !self.handle.is_null() {
                unsafe {
                    let _ = SetEvent(self.handle);
                }
            }
        }
    }

    impl Drop for WakeEventGuard {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    CloseHandle(self.handle);
                }
                self.handle = ptr::null_mut();
            }
        }
    }

    /// 二次启动时向同一数据目录的主实例发送唤醒事件。
    pub fn signal_existing_instance(data_dir: &Path) -> bool {
        let name = super::event_name_for_data_dir(data_dir);
        let wide = encode_wide_null(&name);
        unsafe {
            let handle = OpenEventW(EVENT_MODIFY_STATE, 0, wide.as_ptr());
            if handle.is_null() {
                return false;
            }
            let ok = SetEvent(handle) != 0;
            CloseHandle(handle);
            ok
        }
    }

    /// 重复启动时尝试唤醒并前置已有桌面窗口。
    pub fn focus_existing_window(title: &str) -> bool {
        let title_w = encode_wide_null(title);
        unsafe {
            let hwnd = FindWindowW(ptr::null(), title_w.as_ptr());
            if hwnd.is_null() {
                return false;
            }
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            } else {
                ShowWindow(hwnd, SW_SHOW);
            }
            SetForegroundWindow(hwnd);
            true
        }
    }

    pub fn configure_no_window(cmd: &mut Command) {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    pub fn show_error_dialog(title: &str, message: &str) {
        let title_w = encode_wide_null(title);
        let msg_w = encode_wide_null(message);
        unsafe {
            MessageBoxW(
                ptr::null_mut(),
                msg_w.as_ptr(),
                title_w.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }

    pub fn show_warning_dialog(title: &str, message: &str) {
        let title_w = encode_wide_null(title);
        let msg_w = encode_wide_null(message);
        unsafe {
            MessageBoxW(
                ptr::null_mut(),
                msg_w.as_ptr(),
                title_w.as_ptr(),
                MB_OK | MB_ICONWARNING,
            );
        }
    }

    pub fn confirm_warning_dialog(title: &str, message: &str) -> bool {
        let title_w = encode_wide_null(title);
        let msg_w = encode_wide_null(message);
        unsafe {
            MessageBoxW(
                ptr::null_mut(),
                msg_w.as_ptr(),
                title_w.as_ptr(),
                MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
            ) == IDYES
        }
    }
}

#[cfg(not(windows))]
mod win_platform {
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command};

    pub struct JobGuard;

    impl JobGuard {
        pub fn create() -> Option<Self> {
            Some(Self)
        }
        pub fn attach(&self, _child: &Child) {}
    }

    pub struct SingleInstanceGuard {
        lock_path: PathBuf,
    }

    impl SingleInstanceGuard {
        pub fn acquire(data_dir: &Path) -> Result<Option<Self>, String> {
            let lock_path = data_dir.join(".desktop.lock");
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&lock_path)
            {
                Ok(mut file) => {
                    let _ = writeln!(file, "{}", std::process::id());
                    Ok(Some(Self { lock_path }))
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    // 若已有实例健康响应则判定为双开；否则清理残留陈旧锁文件后接管。
                    if super::read_live_runtime_url(data_dir).is_some() {
                        return Ok(None);
                    }
                    let _ = fs::remove_file(&lock_path);
                    let mut file = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&lock_path)
                        .map_err(|e| format!("无法创建单实例锁文件：{e}"))?;
                    let _ = writeln!(file, "{}", std::process::id());
                    Ok(Some(Self { lock_path }))
                }
                Err(err) => Err(format!("无法创建单实例锁文件：{err}")),
            }
        }
    }

    impl Drop for SingleInstanceGuard {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.lock_path);
        }
    }

    pub struct WakeEventGuard;

    impl WakeEventGuard {
        pub fn create(_data_dir: &Path) -> Option<Self> {
            None
        }
        pub fn wait(&self) -> bool {
            false
        }
        pub fn signal(&self) {}
    }

    pub fn signal_existing_instance(_data_dir: &Path) -> bool {
        false
    }

    pub fn focus_existing_window(_title: &str) -> bool {
        false
    }

    pub fn configure_no_window(_cmd: &mut Command) {}

    pub fn show_error_dialog(title: &str, message: &str) {
        eprintln!("[{title}] {message}");
    }

    pub fn show_warning_dialog(title: &str, message: &str) {
        eprintln!("[{title}] {message}");
    }

    pub fn confirm_warning_dialog(_title: &str, _message: &str) -> bool {
        true
    }
}

/// FNV-1a 64 位摘要，用于为不同数据目录生成稳定、隔离的命名互斥锁标识。
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn normalized_data_dir_hash(data_dir: &Path) -> u64 {
    let canonical = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let normalized = canonical
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    fnv1a_64(normalized.as_bytes())
}

fn mutex_name_for_data_dir(data_dir: &Path) -> String {
    format!(
        "Local\\DramaticerDesktopSingleInstance_{:016x}",
        normalized_data_dir_hash(data_dir)
    )
}

fn event_name_for_data_dir(data_dir: &Path) -> String {
    format!(
        "Local\\DramaticerDesktopWakeEvent_{:016x}",
        normalized_data_dir_hash(data_dir)
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct WindowState {
    width: u32,
    height: u32,
    x: Option<i32>,
    y: Option<i32>,
    maximized: bool,
    /// `x`/`y` 是否按虚拟桌面物理像素记录；旧版文件缺省为 false，以便平滑迁移。
    physical_position: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_WIN_WIDTH,
            height: DEFAULT_WIN_HEIGHT,
            x: None,
            y: None,
            maximized: false,
            physical_position: true,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct MonitorRect {
    /// 显示器左上角在虚拟桌面中的物理像素坐标。
    x: i32,
    y: i32,
    /// 显示器物理像素宽高。
    width: u32,
    height: u32,
    /// 该显示器自身的 DPI 缩放因子（如 1.0 / 1.25 / 1.5 / 2.0）。
    scale_factor: f64,
}

impl MonitorRect {
    fn safe_scale(&self) -> f64 {
        self.scale_factor.max(0.5)
    }

    fn logical_width(&self) -> u32 {
        (f64::from(self.width) / self.safe_scale())
            .floor()
            .max(f64::from(MIN_WIN_WIDTH)) as u32
    }

    fn logical_height(&self) -> u32 {
        (f64::from(self.height) / self.safe_scale())
            .floor()
            .max(f64::from(MIN_WIN_HEIGHT)) as u32
    }

    fn contains_point(&self, px: i32, py: i32) -> bool {
        let right = self.x.saturating_add(self.width as i32);
        let bottom = self.y.saturating_add(self.height as i32);
        px >= self.x && px < right && py >= self.y && py < bottom
    }

    /// 校验窗口标题栏是否在该显示器的物理可视区域内（按该屏自身 DPI 计算窗口与安全边距）。
    fn titlebar_visible(&self, px: i32, py: i32, logical_width: u32) -> bool {
        let scale = self.safe_scale();
        let phys_w = (f64::from(logical_width) * scale).round() as i32;
        let min_vis_x = (120.0 * scale).round() as i32;
        let min_vis_y = (60.0 * scale).round() as i32;
        let top_slack = (16.0 * scale).round() as i32;
        let max_left_overhang = phys_w / 2;
        let right = self.x.saturating_add(self.width as i32);
        let bottom = self.y.saturating_add(self.height as i32);
        let win_right = px.saturating_add(phys_w);
        px >= self.x.saturating_sub(max_left_overhang)
            && win_right >= self.x.saturating_add(min_vis_x)
            && px <= right.saturating_sub(min_vis_x)
            && py >= self.y.saturating_sub(top_slack)
            && py <= bottom.saturating_sub(min_vis_y)
    }
}

impl WindowState {
    fn to_json(&self) -> String {
        let x_val = self
            .x
            .map(|v| v.to_string())
            .unwrap_or_else(|| "null".to_string());
        let y_val = self
            .y
            .map(|v| v.to_string())
            .unwrap_or_else(|| "null".to_string());
        format!(
            "{{\n  \"width\": {},\n  \"height\": {},\n  \"x\": {},\n  \"y\": {},\n  \"maximized\": {},\n  \"physicalPosition\": {}\n}}\n",
            self.width, self.height, x_val, y_val, self.maximized, self.physical_position
        )
    }

    fn parse_json(text: &str) -> Option<Self> {
        let trimmed = text.trim();
        if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
            return None;
        }
        let width = parse_json_u32(trimmed, "width")?;
        let height = parse_json_u32(trimmed, "height")?;
        if width < 320 || height < 240 || width > 16384 || height > 16384 {
            return None;
        }
        let x = parse_json_opt_i32(trimmed, "x");
        let y = parse_json_opt_i32(trimmed, "y");
        let maximized = parse_json_bool(trimmed, "maximized").unwrap_or(false);
        let physical_position = parse_json_bool(trimmed, "physicalPosition").unwrap_or(false);
        Some(Self {
            width: width.max(MIN_WIN_WIDTH),
            height: height.max(MIN_WIN_HEIGHT),
            x,
            y,
            maximized,
            physical_position,
        })
    }

    fn clamped_to_monitors(&self, monitors: &[MonitorRect]) -> Self {
        let mut width = self.width.max(MIN_WIN_WIDTH);
        let mut height = self.height.max(MIN_WIN_HEIGHT);
        if monitors.is_empty() {
            return Self {
                width,
                height,
                x: self.x,
                y: self.y,
                maximized: self.maximized,
                physical_position: self.physical_position,
            };
        }

        let primary = monitors[0];
        let candidate_physical = match (self.x, self.y) {
            (Some(raw_x), Some(raw_y)) => {
                if self.physical_position {
                    Some((raw_x, raw_y))
                } else {
                    // 兼容旧版逻辑坐标：按主屏缩放比换算为物理坐标后再逐屏校验。
                    let scale = primary.safe_scale();
                    Some((
                        (f64::from(raw_x) * scale).round() as i32,
                        (f64::from(raw_y) * scale).round() as i32,
                    ))
                }
            }
            _ => None,
        };

        let matched_monitor = candidate_physical.and_then(|(px, py)| {
            monitors
                .iter()
                .copied()
                .find(|m| {
                    let scale = m.safe_scale();
                    let mid_x = px.saturating_add((f64::from(width) * scale * 0.5).round() as i32);
                    let probe_y = py.saturating_add((24.0 * scale).round() as i32);
                    m.contains_point(mid_x, probe_y) && m.titlebar_visible(px, py, width)
                })
                .or_else(|| {
                    monitors
                        .iter()
                        .copied()
                        .find(|m| m.titlebar_visible(px, py, width))
                })
        });

        match (candidate_physical, matched_monitor) {
            (Some((px, py)), Some(target)) => {
                width = width.min(target.logical_width());
                height = height.min(target.logical_height());
                let (x, y) = if target.titlebar_visible(px, py, width) {
                    (Some(px), Some(py))
                } else {
                    (None, None)
                };
                Self {
                    width,
                    height,
                    x,
                    y,
                    maximized: self.maximized,
                    physical_position: true,
                }
            }
            _ => {
                // 未命中任何显示器（例如拔掉副屏）时回退到主屏居中，并按主屏逻辑尺寸限幅。
                width = width.min(primary.logical_width());
                height = height.min(primary.logical_height());
                Self {
                    width,
                    height,
                    x: None,
                    y: None,
                    maximized: self.maximized,
                    physical_position: true,
                }
            }
        }
    }
}

fn find_json_field_value<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{key}\"");
    let key_idx = text.find(&needle)?;
    let rest = &text[key_idx + needle.len()..];
    let colon_idx = rest.find(':')?;
    let after_colon = rest[colon_idx + 1..].trim_start();
    let end_idx = after_colon
        .find([',', '}', '\n', '\r'])
        .unwrap_or(after_colon.len());
    Some(after_colon[..end_idx].trim())
}

fn parse_json_u32(text: &str, key: &str) -> Option<u32> {
    find_json_field_value(text, key)?.parse::<u32>().ok()
}

fn parse_json_opt_i32(text: &str, key: &str) -> Option<i32> {
    let raw = find_json_field_value(text, key)?;
    if raw == "null" {
        return None;
    }
    raw.parse::<i32>().ok()
}

fn parse_json_bool(text: &str, key: &str) -> Option<bool> {
    match find_json_field_value(text, key)? {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

fn parse_json_string<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let raw = find_json_field_value(text, key)?;
    let inner = raw.strip_prefix('"')?.strip_suffix('"')?;
    if inner.contains('"') || inner.contains('\\') {
        return None;
    }
    Some(inner)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CloseAction {
    Quit,
    Tray,
}

impl Default for CloseAction {
    fn default() -> Self {
        Self::Quit
    }
}

impl CloseAction {
    fn as_str(self) -> &'static str {
        match self {
            Self::Quit => "quit",
            Self::Tray => "tray",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "quit" => Some(Self::Quit),
            "tray" => Some(Self::Tray),
            _ => None,
        }
    }

    fn toggled(self) -> Self {
        match self {
            Self::Quit => Self::Tray,
            Self::Tray => Self::Quit,
        }
    }

    fn menu_label(self) -> &'static str {
        match self {
            Self::Tray => "关闭窗口时：最小化到托盘",
            Self::Quit => "关闭窗口时：直接退出",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
struct DesktopPrefs {
    close_action: CloseAction,
}

impl DesktopPrefs {
    fn to_json(self) -> String {
        format!(
            "{{\n  \"close_action\": \"{}\"\n}}\n",
            self.close_action.as_str()
        )
    }

    fn parse_json(text: &str) -> Option<Self> {
        let trimmed = text.trim();
        if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
            return None;
        }
        let raw_action = parse_json_string(trimmed, "close_action")?;
        let close_action = CloseAction::parse(raw_action)?;
        Some(Self { close_action })
    }
}

fn desktop_prefs_path(data_dir: &Path) -> PathBuf {
    data_dir.join("desktop-prefs.json")
}

fn load_desktop_prefs(data_dir: &Path) -> DesktopPrefs {
    let path = desktop_prefs_path(data_dir);
    match fs::read_to_string(path) {
        Ok(content) => DesktopPrefs::parse_json(&content).unwrap_or_default(),
        Err(_) => DesktopPrefs::default(),
    }
}

fn save_desktop_prefs(data_dir: &Path, prefs: &DesktopPrefs) {
    let path = desktop_prefs_path(data_dir);
    let tmp = data_dir.join("desktop-prefs.json.tmp");
    let encoded = prefs.to_json();
    if fs::write(&tmp, &encoded).is_ok() && fs::rename(&tmp, &path).is_err() {
        let _ = fs::write(&path, &encoded);
        let _ = fs::remove_file(&tmp);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CloseWindowDecision {
    AllowClose,
    HideToTray,
    IgnorePendingConfirm,
    ConfirmActiveTasks,
}

fn resolve_close_window_decision(
    close_action: CloseAction,
    headless_smoke: bool,
    force_close: bool,
    close_confirming: bool,
    probe_active: impl FnOnce() -> ActiveTasksSummary,
) -> (CloseWindowDecision, ActiveTasksSummary) {
    if headless_smoke || force_close {
        return (CloseWindowDecision::AllowClose, ActiveTasksSummary::default());
    }
    if close_action == CloseAction::Tray {
        return (CloseWindowDecision::HideToTray, ActiveTasksSummary::default());
    }
    if close_confirming {
        return (
            CloseWindowDecision::IgnorePendingConfirm,
            ActiveTasksSummary::default(),
        );
    }
    let active = probe_active();
    if active.total() > 0 {
        (CloseWindowDecision::ConfirmActiveTasks, active)
    } else {
        (CloseWindowDecision::AllowClose, active)
    }
}

fn window_state_path(data_dir: &Path) -> PathBuf {
    data_dir.join("window-state.json")
}

fn load_window_state(data_dir: &Path) -> WindowState {
    let path = window_state_path(data_dir);
    match fs::read_to_string(path) {
        Ok(content) => WindowState::parse_json(&content).unwrap_or_default(),
        Err(_) => WindowState::default(),
    }
}

fn save_window_state(data_dir: &Path, state: &WindowState) {
    let path = window_state_path(data_dir);
    let tmp = data_dir.join("window-state.json.tmp");
    if fs::write(&tmp, state.to_json()).is_ok() {
        if fs::rename(&tmp, &path).is_err() {
            let _ = fs::write(&path, state.to_json());
            let _ = fs::remove_file(&tmp);
        }
    }
}

struct WindowStateTracker {
    state: WindowState,
    last_saved: Instant,
}

struct RunningSidecar {
    child: Child,
    _job: Option<win_platform::JobGuard>,
    url: String,
    shutdown_token: String,
    recovery_notice: Option<String>,
}

struct SidecarManager {
    paths: LaunchPaths,
    active: Mutex<Option<RunningSidecar>>,
}

impl SidecarManager {
    fn new(paths: LaunchPaths, initial: RunningSidecar) -> Self {
        Self {
            paths,
            active: Mutex::new(Some(initial)),
        }
    }

    fn current_url(&self) -> String {
        self.active
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|s| s.url.clone()))
            .unwrap_or_default()
    }

    fn current_connection(&self) -> Option<(String, String)> {
        self.active
            .lock()
            .ok()
            .and_then(|g| {
                g.as_ref()
                    .map(|s| (s.url.clone(), s.shutdown_token.clone()))
            })
    }

    fn current_recovery_notice(&self) -> Option<String> {
        self.active
            .lock()
            .ok()
            .and_then(|g| g.as_ref().and_then(|s| s.recovery_notice.clone()))
    }

    fn data_dir(&self) -> &Path {
        &self.paths.data_dir
    }

    fn probe_active_tasks(&self) -> ActiveTasksSummary {
        match self.current_connection() {
            Some((url, token)) => probe_active_generation_tasks(&url, &token),
            None => ActiveTasksSummary::default(),
        }
    }

    /// 优先通过本机回环鉴权接口请求 Node 优雅停服（中止活跃回合 + SQLite WAL checkpoint），
    /// 等待退出超时后再兜底强杀，并清理 `runtime-url.txt`。
    fn shutdown(&self) {
        let taken = self.active.lock().ok().and_then(|mut guard| guard.take());
        let Some(mut running) = taken else {
            return;
        };
        let requested = request_graceful_shutdown(&running.url, &running.shutdown_token);
        let exited_cleanly = if requested {
            wait_for_child_exit(&mut running.child, GRACEFUL_SHUTDOWN_TIMEOUT)
        } else {
            matches!(running.child.try_wait(), Ok(Some(_)))
        };
        if !exited_cleanly {
            let _ = running.child.kill();
            let _ = running.child.wait();
        }
        cleanup_runtime_url_file(&self.paths.data_dir, &running.url);
    }

    fn restart(&self) -> Result<String, String> {
        self.shutdown();
        let started = start_sidecar_with_recovery(&self.paths)?;
        let url = started.url.clone();
        if let Ok(mut guard) = self.active.lock() {
            *guard = Some(started);
        }
        Ok(url)
    }
}

#[derive(Clone)]
struct LaunchPaths {
    runtime_dir: PathBuf,
    node_exe: PathBuf,
    cli_js: PathBuf,
    web_dir: PathBuf,
    docs_dir: PathBuf,
    data_dir: PathBuf,
}

fn resolve_paths() -> Result<LaunchPaths, String> {
    let exe_path = env::current_exe().map_err(|e| format!("无法获取程序路径：{e}"))?;
    let exe_dir = exe_path
        .parent()
        .ok_or_else(|| "无法获取程序所在目录".to_string())?
        .to_path_buf();

    let runtime_dir = if let Ok(custom) = env::var("DRAMATICER_RUNTIME_DIR") {
        PathBuf::from(custom)
    } else {
        let sibling = exe_dir.join("runtime");
        if sibling.exists() {
            sibling
        } else {
            exe_dir
                .parent()
                .and_then(Path::parent)
                .map(|p| p.join("dist-release").join("runtime"))
                .unwrap_or(sibling)
        }
    };

    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let node_exe = runtime_dir.join(node_name);
    let cli_js = runtime_dir
        .join("packages")
        .join("server")
        .join("dist")
        .join("cli.js");
    let web_dir = runtime_dir.join("packages").join("web").join("dist");
    let docs_dir = runtime_dir.join("docs");

    if !node_exe.exists() {
        return Err(format!(
            "未找到内置运行时 {}，请确认桌面安装包已完整解压。",
            node_exe.display()
        ));
    }
    if !cli_js.exists() {
        return Err(format!(
            "未找到后端入口 {}，请确认桌面安装包已完整解压。",
            cli_js.display()
        ));
    }

    let data_dir = match env::var("DRAMATICER_DATA_DIR") {
        Ok(custom) if !custom.trim().is_empty() => PathBuf::from(custom),
        _ => exe_dir.join("data"),
    };
    fs::create_dir_all(&data_dir)
        .map_err(|e| format!("无法创建数据目录 {}：{e}", data_dir.display()))?;

    Ok(LaunchPaths {
        runtime_dir,
        node_exe,
        cli_js,
        web_dir,
        docs_dir,
        data_dir,
    })
}

fn extract_loopback_url(line: &str) -> Option<String> {
    let prefix = "http://127.0.0.1:";
    let idx = line.find(prefix)?;
    let rest = &line[idx + prefix.len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    Some(format!("{prefix}{digits}"))
}

fn parse_loopback_socket_addr(url: &str) -> Option<(String, SocketAddr)> {
    let addr_str = url.strip_prefix("http://")?;
    let host_port = addr_str.split('/').next()?;
    let sock_addr: SocketAddr = host_port.parse().ok()?;
    if !sock_addr.ip().is_loopback() {
        return None;
    }
    Some((host_port.to_string(), sock_addr))
}

fn send_loopback_http_request(
    url: &str,
    request_builder: impl FnOnce(&str) -> String,
    timeout: Duration,
) -> Option<String> {
    let (host_port, sock_addr) = parse_loopback_socket_addr(url)?;
    let mut stream = TcpStream::connect_timeout(&sock_addr, timeout).ok()?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let req = request_builder(&host_port);
    stream.write_all(req.as_bytes()).ok()?;
    let mut response = String::new();
    let _ = stream.read_to_string(&mut response);
    if response.is_empty() {
        return None;
    }
    Some(response)
}

fn http_status_ok(response: &str) -> bool {
    response.starts_with("HTTP/1.1 200")
        || response.starts_with("HTTP/1.0 200")
        || response.starts_with("HTTP/1.1 204")
        || response.starts_with("HTTP/1.0 204")
}

fn probe_health(url: &str) -> bool {
    send_loopback_http_request(
        url,
        |addr| format!("GET /api/health HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"),
        Duration::from_millis(1500),
    )
    .is_some_and(|resp| resp.starts_with("HTTP/1.1 200") || resp.starts_with("HTTP/1.0 200"))
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct ActiveTasksSummary {
    active_turns: u32,
    active_assistants: u32,
}

impl ActiveTasksSummary {
    fn total(&self) -> u32 {
        self.active_turns.saturating_add(self.active_assistants)
    }
}

fn parse_backup_status_active_tasks(body: &str) -> ActiveTasksSummary {
    ActiveTasksSummary {
        active_turns: parse_json_u32(body, "activeTurnCount").unwrap_or(0),
        active_assistants: parse_json_u32(body, "activeAssistantCount").unwrap_or(0),
    }
}

fn probe_active_generation_tasks(url: &str, shutdown_token: &str) -> ActiveTasksSummary {
    let response = send_loopback_http_request(
        url,
        |addr| {
            format!(
                "GET /api/backup/status HTTP/1.1\r\nHost: {addr}\r\n{SHUTDOWN_TOKEN_HEADER}: {shutdown_token}\r\nConnection: close\r\n\r\n"
            )
        },
        STATUS_PROBE_TIMEOUT,
    );
    let Some(resp) = response else {
        return ActiveTasksSummary::default();
    };
    if !resp.starts_with("HTTP/1.1 200") && !resp.starts_with("HTTP/1.0 200") {
        return ActiveTasksSummary::default();
    }
    let Some((_, body)) = resp.split_once("\r\n\r\n") else {
        return ActiveTasksSummary::default();
    };
    parse_backup_status_active_tasks(body)
}

fn format_active_tasks_confirm_message(summary: ActiveTasksSummary, action_label: &str) -> String {
    let total = summary.total();
    format!(
        "当前有 {total} 个生成任务正在进行，现在{action_label}会中断本次生成。\n\n确定要{action_label}吗？"
    )
}

fn generate_shutdown_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};

    let pid = u64::from(std::process::id());
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut out = String::with_capacity(64);
    for round in 0u64..4 {
        let state = RandomState::new();
        let mut hasher = state.build_hasher();
        hasher.write_u64(pid);
        hasher.write_u128(nanos);
        hasher.write_u64(round);
        let part = hasher.finish();
        out.push_str(&format!("{part:016x}"));
    }
    out
}

fn request_graceful_shutdown(url: &str, shutdown_token: &str) -> bool {
    if shutdown_token.is_empty() {
        return false;
    }
    send_loopback_http_request(
        url,
        |addr| {
            format!(
                "POST /api/system/shutdown HTTP/1.1\r\nHost: {addr}\r\n{SHUTDOWN_TOKEN_HEADER}: {shutdown_token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
        },
        Duration::from_millis(400),
    )
    .is_some_and(|resp| http_status_ok(&resp))
}

fn wait_for_child_exit(child: &mut Child, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => {
                if Instant::now() >= deadline {
                    return false;
                }
                thread::sleep(Duration::from_millis(40));
            }
            Err(_) => return false,
        }
    }
}

fn cleanup_runtime_url_file(data_dir: &Path, expected_url: &str) {
    let runtime_url_path = data_dir.join("runtime-url.txt");
    if !runtime_url_path.exists() {
        return;
    }
    let should_remove = match fs::read_to_string(&runtime_url_path) {
        Ok(content) => {
            let trimmed = content.trim();
            trimmed.is_empty() || trimmed == expected_url
        }
        Err(_) => true,
    };
    if should_remove {
        let _ = fs::remove_file(&runtime_url_path);
    }
}

fn read_live_runtime_url(data_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(data_dir.join("runtime-url.txt")).ok()?;
    let url = extract_loopback_url(raw.trim())?;
    if probe_health(&url) {
        Some(url)
    } else {
        None
    }
}

fn is_port_conflict_error(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("eaddrinuse") || lower.contains("address already in use")
}

fn is_config_startup_error(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("channels.yaml")
        || lower.contains("images.yaml")
        || lower.contains("yaml")
        || stderr.contains("渠道配置")
        || stderr.contains("生图配置")
        || stderr.contains("配置解析")
}

fn detect_mentioned_configs(stderr: &str) -> (bool, bool) {
    let lower = stderr.to_ascii_lowercase();
    let mentions_channels =
        lower.contains("channels.yaml") || stderr.contains("渠道配置") || stderr.contains("渠道");
    let mentions_images = lower.contains("images.yaml") || stderr.contains("生图配置");
    (mentions_channels, mentions_images)
}

fn quarantine_config_file(path: &Path) -> Option<PathBuf> {
    if !path.exists() {
        return None;
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let file_name = path.file_name()?.to_string_lossy();
    let mut backup = path.with_file_name(format!("{file_name}.broken-{stamp}.bak"));
    let mut seq = 1u32;
    while backup.exists() && seq < 1000 {
        backup = path.with_file_name(format!("{file_name}.broken-{stamp}-{seq}.bak"));
        seq += 1;
    }
    fs::rename(path, &backup).ok()?;
    Some(backup)
}

fn restore_quarantined_file(original: &Path, backup: &Path) {
    if !original.exists() && backup.exists() {
        let _ = fs::rename(backup, original);
    }
}

fn restore_quarantined_files(quarantined: &[(PathBuf, PathBuf)]) {
    for (original, backup) in quarantined.iter().rev() {
        restore_quarantined_file(original, backup);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NavigationAction {
    AllowInApp,
    OpenExternal,
    Deny,
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    lower == "localhost" || lower == "127.0.0.1" || lower == "::1" || lower == "[::1]"
}

fn classify_navigation_url(url: &Url) -> NavigationAction {
    match url.scheme().to_ascii_lowercase().as_str() {
        "about" | "blob" | "data" => NavigationAction::AllowInApp,
        "http" | "https" => {
            if url.host_str().is_some_and(is_loopback_host) {
                NavigationAction::AllowInApp
            } else {
                NavigationAction::OpenExternal
            }
        }
        _ => NavigationAction::Deny,
    }
}

fn preferred_port() -> u16 {
    env::var("DRAMATICER_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .unwrap_or(0)
}

fn start_sidecar_once(paths: &LaunchPaths, port: u16) -> Result<RunningSidecar, String> {
    let job = win_platform::JobGuard::create();
    let shutdown_token = generate_shutdown_token();
    let db_path = paths.data_dir.join("dramaticer.db");
    let env_path = paths.data_dir.join(".env");
    let channels_path = paths.data_dir.join("channels.yaml");
    let images_path = paths.data_dir.join("images.yaml");
    let media_dir = paths.data_dir.join("images");

    let mut cmd = Command::new(&paths.node_exe);
    cmd.current_dir(&paths.runtime_dir)
        .env(SHUTDOWN_TOKEN_ENV, &shutdown_token)
        .arg(&paths.cli_js)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("--db")
        .arg(&db_path)
        .arg("--env")
        .arg(&env_path)
        .arg("--channels")
        .arg(&channels_path)
        .arg("--images")
        .arg(&images_path)
        .arg("--media-dir")
        .arg(&media_dir)
        .arg("--docs-root")
        .arg(&paths.docs_dir)
        .arg("--web")
        .arg(&paths.web_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    win_platform::configure_no_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动内置 Node 后端失败：{e}"))?;
    if let Some(ref guard) = job {
        guard.attach(&child);
    }

    let detected_url: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let stderr_buf: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));

    if let Some(stdout) = child.stdout.take() {
        let url_slot = Arc::clone(&detected_url);
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(found) = extract_loopback_url(&line) {
                    if let Ok(mut guard) = url_slot.lock() {
                        if guard.is_none() {
                            *guard = Some(found);
                        }
                    }
                }
            }
        });
    }

    if let Some(stderr) = child.stderr.take() {
        let err_slot = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(mut guard) = err_slot.lock() {
                    if guard.len() < 4096 {
                        guard.push_str(&line);
                        guard.push('\n');
                    }
                }
            }
        });
    }

    let deadline = Instant::now() + Duration::from_secs(25);
    let mut ready_url: Option<String> = None;
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            let err_log = stderr_buf.lock().map(|s| s.clone()).unwrap_or_default();
            return Err(format!(
                "后端进程异常退出（退出码 {:?}）。\n{}",
                status.code(),
                err_log.trim()
            ));
        }
        let candidate = detected_url.lock().ok().and_then(|g| g.clone());
        if let Some(url) = candidate {
            if probe_health(&url) {
                ready_url = Some(url);
                break;
            }
        }
        thread::sleep(Duration::from_millis(120));
    }

    let url = match ready_url {
        Some(u) => u,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            let err_log = stderr_buf.lock().map(|s| s.clone()).unwrap_or_default();
            return Err(format!(
                "Dramaticer 后端未能在 25 秒内就绪。\n{}",
                err_log.trim()
            ));
        }
    };

    let _ = fs::write(paths.data_dir.join("runtime-url.txt"), format!("{url}\n"));

    Ok(RunningSidecar {
        child,
        _job: job,
        url,
        shutdown_token,
        recovery_notice: None,
    })
}

#[derive(Debug)]
struct RecoveryOutcome<T> {
    value: T,
    recovery_notice: Option<String>,
}

fn format_quarantine_notice(quarantined: &[(PathBuf, PathBuf)]) -> String {
    let names: Vec<String> = quarantined
        .iter()
        .map(|(_, bak)| {
            bak.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    format!(
        "检测到配置文件存在语法或格式错误，已将原文件备份为：{}。\n应用已按默认状态启动，请在「设置」中重新配置。",
        names.join("、")
    )
}

fn record_recovery_log(data_dir: &Path, notice: &str, original_err: &str) {
    let _ = fs::write(
        data_dir.join("startup-recovery.log"),
        format!("{notice}\n\n原始启动错误：\n{original_err}\n"),
    );
}

/// 可测试的启动容错核心：
/// 1. 端口冲突自动回退至系统分配空闲端口；
/// 2. 仅当报错明确为配置文件错误且存在配置文件时，仅隔离报错涉及的文件；
/// 3. 隔离后重试若仍失败（尤其是非配置错误），自动回滚恢复全部原文件名，绝不误伤健康配置。
fn recover_sidecar_startup<T>(
    data_dir: &Path,
    requested_port: u16,
    mut start_once: impl FnMut(u16) -> Result<T, String>,
    get_url: impl Fn(&T) -> &str,
) -> Result<RecoveryOutcome<T>, String> {
    let first_err = match start_once(requested_port) {
        Ok(value) => {
            return Ok(RecoveryOutcome {
                value,
                recovery_notice: None,
            })
        }
        Err(err) => err,
    };

    // 1. 若指定了固定端口且冲突，回退至系统分配的空闲端口重试。
    if requested_port != 0 && is_port_conflict_error(&first_err) {
        if let Ok(value) = start_once(0) {
            let notice = format!(
                "指定端口 {requested_port} 已被占用，已自动改用空闲端口启动（{}）。",
                get_url(&value)
            );
            return Ok(RecoveryOutcome {
                value,
                recovery_notice: Some(notice),
            });
        }
    }

    // 2. 仅在明确为配置解析/格式错误时才隔离损坏文件，严禁对超时、锁库等非配置错误隔离健康 YAML。
    let channels_path = data_dir.join("channels.yaml");
    let images_path = data_dir.join("images.yaml");
    if is_config_startup_error(&first_err) && (channels_path.exists() || images_path.exists()) {
        let retry_port = if is_port_conflict_error(&first_err) {
            0
        } else {
            requested_port
        };
        let (mentions_channels, mentions_images) = detect_mentioned_configs(&first_err);
        let mut quarantined: Vec<(PathBuf, PathBuf)> = Vec::new();

        let try_quarantine = |target: &Path, list: &mut Vec<(PathBuf, PathBuf)>| -> bool {
            if let Some(bak) = quarantine_config_file(target) {
                list.push((target.to_path_buf(), bak));
                true
            } else {
                false
            }
        };

        if mentions_channels || mentions_images {
            if mentions_images {
                try_quarantine(&images_path, &mut quarantined);
            }
            if mentions_channels {
                try_quarantine(&channels_path, &mut quarantined);
            }
            if !quarantined.is_empty() {
                match start_once(retry_port) {
                    Ok(value) => {
                        let notice = format_quarantine_notice(&quarantined);
                        record_recovery_log(data_dir, &notice, &first_err);
                        return Ok(RecoveryOutcome {
                            value,
                            recovery_notice: Some(notice),
                        });
                    }
                    Err(second_err) => {
                        // 仅当二次失败仍是配置错误且另一份配置仍在原位时，才尝试补隔离另一份配置。
                        if is_config_startup_error(&second_err) {
                            let (second_ch, second_img) = detect_mentioned_configs(&second_err);
                            let mut extra_quarantined = false;
                            if !mentions_channels
                                && channels_path.exists()
                                && (second_ch || !second_img)
                            {
                                extra_quarantined |=
                                    try_quarantine(&channels_path, &mut quarantined);
                            }
                            if !mentions_images
                                && images_path.exists()
                                && (second_img || !second_ch)
                            {
                                extra_quarantined |=
                                    try_quarantine(&images_path, &mut quarantined);
                            }
                            if extra_quarantined {
                                match start_once(retry_port) {
                                    Ok(value) => {
                                        let notice = format_quarantine_notice(&quarantined);
                                        record_recovery_log(data_dir, &notice, &first_err);
                                        return Ok(RecoveryOutcome {
                                            value,
                                            recovery_notice: Some(notice),
                                        });
                                    }
                                    Err(third_err) => {
                                        restore_quarantined_files(&quarantined);
                                        return Err(third_err);
                                    }
                                }
                            }
                        }
                        restore_quarantined_files(&quarantined);
                        return Err(second_err);
                    }
                }
            }
        } else {
            // 报错为通用 YAML/配置错误但未指明文件名：逐个试探并优先回滚未定位的文件，避免误伤健康配置。
            let candidates: Vec<PathBuf> = [channels_path, images_path]
                .into_iter()
                .filter(|p| p.exists())
                .collect();
            if let Some(first_cand) = candidates.first() {
                if try_quarantine(first_cand, &mut quarantined) {
                    match start_once(retry_port) {
                        Ok(value) => {
                            let notice = format_quarantine_notice(&quarantined);
                            record_recovery_log(data_dir, &notice, &first_err);
                            return Ok(RecoveryOutcome {
                                value,
                                recovery_notice: Some(notice),
                            });
                        }
                        Err(second_err) => {
                            if !is_config_startup_error(&second_err) {
                                restore_quarantined_files(&quarantined);
                                return Err(second_err);
                            }
                            if let Some(second_cand) = candidates.get(1) {
                                // 先恢复第一份再单独隔离第二份，确认是否仅第二份损坏。
                                restore_quarantined_files(&quarantined);
                                quarantined.clear();
                                if try_quarantine(second_cand, &mut quarantined) {
                                    match start_once(retry_port) {
                                        Ok(value) => {
                                            let notice = format_quarantine_notice(&quarantined);
                                            record_recovery_log(data_dir, &notice, &first_err);
                                            return Ok(RecoveryOutcome {
                                                value,
                                                recovery_notice: Some(notice),
                                            });
                                        }
                                        Err(third_err) => {
                                            if !is_config_startup_error(&third_err) {
                                                restore_quarantined_files(&quarantined);
                                                return Err(third_err);
                                            }
                                            // 两份可能同时损坏，再补隔离第一份尝试一次；仍失败则全部回滚。
                                            if try_quarantine(first_cand, &mut quarantined) {
                                                match start_once(retry_port) {
                                                    Ok(value) => {
                                                        let notice =
                                                            format_quarantine_notice(&quarantined);
                                                        record_recovery_log(
                                                            data_dir,
                                                            &notice,
                                                            &first_err,
                                                        );
                                                        return Ok(RecoveryOutcome {
                                                            value,
                                                            recovery_notice: Some(notice),
                                                        });
                                                    }
                                                    Err(fourth_err) => {
                                                        restore_quarantined_files(&quarantined);
                                                        return Err(fourth_err);
                                                    }
                                                }
                                            }
                                            restore_quarantined_files(&quarantined);
                                            return Err(third_err);
                                        }
                                    }
                                }
                            }
                            restore_quarantined_files(&quarantined);
                            return Err(second_err);
                        }
                    }
                }
            }
        }
    }

    Err(first_err)
}

/// 带容错降级的后端启动：遇到端口冲突自动回退随机空闲端口；遇到坏 YAML 配置备份后降级启动。
fn start_sidecar_with_recovery(paths: &LaunchPaths) -> Result<RunningSidecar, String> {
    let requested_port = preferred_port();
    let outcome = recover_sidecar_startup(
        &paths.data_dir,
        requested_port,
        |port| start_sidecar_once(paths, port),
        |sidecar| sidecar.url.as_str(),
    )?;
    let mut running = outcome.value;
    running.recovery_notice = outcome.recovery_notice;
    Ok(running)
}

fn open_external(target: &str) {
    let trimmed = target.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return;
    }
    let Ok(parsed) = Url::parse(trimmed) else {
        return;
    };
    let scheme = parsed.scheme();
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return;
    }
    let safe_url = parsed.as_str();
    #[cfg(windows)]
    {
        // 不经 cmd.exe /C start，避免 URL 中的 `&`/`|`/`^` 字符被 shell 误解或截断。
        let mut cmd = Command::new("rundll32.exe");
        cmd.args(["url.dll,FileProtocolHandler", safe_url]);
        win_platform::configure_no_window(&mut cmd);
        let _ = cmd.spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(safe_url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(safe_url).spawn();
    }
}

fn open_folder(dir: &Path) {
    #[cfg(windows)]
    {
        let _ = Command::new("explorer.exe").arg(dir).spawn();
    }
    #[cfg(not(windows))]
    {
        if let Some(s) = dir.to_str() {
            open_external(s);
        }
    }
}

fn copy_text_to_clipboard(text: &str) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("clip");
        cmd.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
        win_platform::configure_no_window(&mut cmd);
        if let Ok(mut child) = cmd.spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut child) = Command::new("pbcopy").stdin(Stdio::piped()).spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(mut child) = Command::new("xclip")
            .args(["-selection", "clipboard"])
            .stdin(Stdio::piped())
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
}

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
                                    let msg =
                                        format_active_tasks_confirm_message(active, "重启后端服务");
                                    if !win_platform::confirm_warning_dialog("确认重启后端服务", &msg)
                                    {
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
                            *guard
                        } else {
                            return;
                        };
                        save_desktop_prefs(manager_for_menu.data_dir(), &next_prefs);
                        let _ =
                            toggle_close_item_for_menu.set_text(next_prefs.close_action.menu_label());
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn make_temp_test_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = env::temp_dir().join(format!(
            "dramaticer-desktop-test-{tag}-{}-{stamp}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn window_state_round_trip_and_invalid_json() {
        let state = WindowState {
            width: 1440,
            height: 920,
            x: Some(120),
            y: Some(64),
            maximized: true,
            physical_position: true,
        };
        let encoded = state.to_json();
        assert_eq!(WindowState::parse_json(&encoded), Some(state));
        assert_eq!(WindowState::parse_json("{ broken"), None);
        assert_eq!(
            WindowState::parse_json(r#"{"width": 100, "height": 100}"#),
            None
        );

        // 旧版未含 physicalPosition 的存档应按 legacy 逻辑坐标解析。
        let legacy = WindowState::parse_json(
            r#"{"width": 1280, "height": 840, "x": 100, "y": 50, "maximized": false}"#,
        )
        .expect("legacy json should parse");
        assert!(!legacy.physical_position);
    }

    #[test]
    fn window_state_clamps_offscreen_coordinates_to_center() {
        let monitors = [MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            scale_factor: 1.0,
        }];
        let offscreen = WindowState {
            width: 2400,
            height: 1400,
            x: Some(3200),
            y: Some(50),
            maximized: false,
            physical_position: true,
        };
        let clamped = offscreen.clamped_to_monitors(&monitors);
        assert_eq!(clamped.width, 1920);
        assert_eq!(clamped.height, 1080);
        assert_eq!(clamped.x, None);
        assert_eq!(clamped.y, None);

        let onscreen = WindowState {
            width: 1200,
            height: 800,
            x: Some(200),
            y: Some(100),
            maximized: false,
            physical_position: true,
        };
        let kept = onscreen.clamped_to_monitors(&monitors);
        assert_eq!(kept.x, Some(200));
        assert_eq!(kept.y, Some(100));
    }

    #[test]
    fn window_state_handles_mixed_dpi_secondary_monitors() {
        // 主屏 1080p @ 100% (0..1920) + 右侧副屏 4K @ 150% (1920..5760, 物理高 2160)
        let monitors = [
            MonitorRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
                scale_factor: 1.0,
            },
            MonitorRect {
                x: 1920,
                y: 0,
                width: 3840,
                height: 2160,
                scale_factor: 1.5,
            },
        ];
        // 位于 4K 副屏物理坐标 (2400, 200) 的窗口必须保留原物理坐标并按副屏 DPI 限幅。
        let on_4k = WindowState {
            width: 1600,
            height: 1000,
            x: Some(2400),
            y: Some(200),
            maximized: false,
            physical_position: true,
        };
        let kept = on_4k.clamped_to_monitors(&monitors);
        assert_eq!(kept.x, Some(2400));
        assert_eq!(kept.y, Some(200));
        assert_eq!(kept.width, 1600);
        assert_eq!(kept.height, 1000);
        assert!(kept.physical_position);

        // 主屏 4K @ 200% (0..3840) + 左侧副屏 1080p @ 100% (-1920..0)
        let left_mixed = [
            MonitorRect {
                x: 0,
                y: 0,
                width: 3840,
                height: 2160,
                scale_factor: 2.0,
            },
            MonitorRect {
                x: -1920,
                y: 0,
                width: 1920,
                height: 1080,
                scale_factor: 1.0,
            },
        ];
        let on_left = WindowState {
            width: 1280,
            height: 840,
            x: Some(-1600),
            y: Some(80),
            maximized: false,
            physical_position: true,
        };
        let kept_left = on_left.clamped_to_monitors(&left_mixed);
        assert_eq!(kept_left.x, Some(-1600));
        assert_eq!(kept_left.y, Some(80));

        // 拔掉左侧副屏后，仅剩主屏，原 (-1600, 80) 必须回退居中而非留在屏外。
        let unplugged = on_left.clamped_to_monitors(&left_mixed[..1]);
        assert_eq!(unplugged.x, None);
        assert_eq!(unplugged.y, None);
    }

    #[test]
    fn navigation_policy_allows_loopback_and_safe_schemes_only() {
        let allow_cases = [
            "http://127.0.0.1:8787/",
            "http://127.0.0.1:45678/stories/abc",
            "http://localhost:8787/settings",
            "http://[::1]:8787/",
            "about:blank",
            "about:srcdoc",
            "blob:http://127.0.0.1:8787/1234",
            "data:text/html,<h1>ok</h1>",
        ];
        for raw in allow_cases {
            let url = Url::parse(raw).expect("valid url");
            assert_eq!(
                classify_navigation_url(&url),
                NavigationAction::AllowInApp,
                "expected allow for {raw}"
            );
        }

        let external_cases = [
            "https://example.com/docs",
            "http://example.com/?a=1&b=2",
            "https://127.0.0.1.evil.invalid/",
            "http://192.168.1.8:8787/",
        ];
        for raw in external_cases {
            let url = Url::parse(raw).expect("valid url");
            assert_eq!(
                classify_navigation_url(&url),
                NavigationAction::OpenExternal,
                "expected external for {raw}"
            );
        }

        let deny_cases = ["file:///C:/Windows/win.ini", "javascript:alert(1)"];
        for raw in deny_cases {
            let url = Url::parse(raw).expect("valid url");
            assert_eq!(
                classify_navigation_url(&url),
                NavigationAction::Deny,
                "expected deny for {raw}"
            );
        }
    }

    #[test]
    fn config_recovery_never_quarantines_on_non_config_error() {
        let dir = make_temp_test_dir("non-config");
        let channels = dir.join("channels.yaml");
        let images = dir.join("images.yaml");
        fs::write(&channels, "default: healthy\n").unwrap();
        fs::write(&images, "provider: healthy\n").unwrap();

        let mut calls = 0u32;
        let res = recover_sidecar_startup(
            &dir,
            0,
            |_| {
                calls += 1;
                Err::<String, String>("Dramaticer 后端未能在 25 秒内就绪。\nSQLITE_BUSY".into())
            },
            |s| s.as_str(),
        );
        assert!(res.is_err());
        assert_eq!(calls, 1, "non-config error must not trigger quarantine retries");
        assert_eq!(fs::read_to_string(&channels).unwrap(), "default: healthy\n");
        assert_eq!(fs::read_to_string(&images).unwrap(), "provider: healthy\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn config_recovery_quarantines_only_implicated_file_and_rolls_back_on_non_config_retry_failure() {
        // 1. 仅 images.yaml 报错时，绝不触碰健康的 channels.yaml。
        let dir1 = make_temp_test_dir("only-images");
        let channels1 = dir1.join("channels.yaml");
        let images1 = dir1.join("images.yaml");
        fs::write(&channels1, "channels: ok\n").unwrap();
        fs::write(&images1, "images: [broken\n").unwrap();

        let mut step1 = 0u32;
        let outcome = recover_sidecar_startup(
            &dir1,
            0,
            |_| {
                step1 += 1;
                if step1 == 1 {
                    Err("YAMLParseError in images.yaml line 1".to_string())
                } else {
                    Ok("http://127.0.0.1:41234".to_string())
                }
            },
            |s| s.as_str(),
        )
        .expect("should recover after quarantining images.yaml");
        assert!(channels1.exists(), "healthy channels.yaml must remain untouched");
        assert!(!images1.exists(), "broken images.yaml should be moved to .bak");
        assert!(outcome
            .recovery_notice
            .as_deref()
            .unwrap_or("")
            .contains("images.yaml.broken-"));
        let _ = fs::remove_dir_all(&dir1);

        // 2. 隔离后重试若遇到非配置错误（如锁库/超时），必须自动回滚恢复原文件名。
        let dir2 = make_temp_test_dir("rollback");
        let channels2 = dir2.join("channels.yaml");
        let images2 = dir2.join("images.yaml");
        fs::write(&channels2, "channels: user-data\n").unwrap();
        fs::write(&images2, "images: user-data\n").unwrap();

        let mut step2 = 0u32;
        let err = recover_sidecar_startup(
            &dir2,
            0,
            |_| {
                step2 += 1;
                if step2 == 1 {
                    Err::<String, String>("channels.yaml 解析失败".into())
                } else {
                    Err("SQLITE_BUSY: database is locked".into())
                }
            },
            |s| s.as_str(),
        )
        .expect_err("should fail and rollback");
        assert!(err.contains("SQLITE_BUSY"));
        assert_eq!(
            fs::read_to_string(&channels2).unwrap(),
            "channels: user-data\n",
            "channels.yaml must be rolled back after non-config retry failure"
        );
        assert_eq!(fs::read_to_string(&images2).unwrap(), "images: user-data\n");
        let _ = fs::remove_dir_all(&dir2);

        // 3. 通用 YAML 报错未指明文件名，且仅 images.yaml 损坏：应恢复 channels.yaml 并仅隔离 images.yaml。
        let dir3 = make_temp_test_dir("generic-yaml");
        let channels3 = dir3.join("channels.yaml");
        let images3 = dir3.join("images.yaml");
        fs::write(&channels3, "channels: healthy\n").unwrap();
        fs::write(&images3, "images: broken\n").unwrap();

        let outcome3 = recover_sidecar_startup(
            &dir3,
            0,
            |_| {
                if images3.exists() {
                    Err("YAMLParseError: unexpected end of stream".to_string())
                } else {
                    Ok("http://127.0.0.1:45555".to_string())
                }
            },
            |s| s.as_str(),
        )
        .expect("should isolate only broken images.yaml");
        assert!(channels3.exists(), "healthy channels.yaml should be restored");
        assert!(!images3.exists(), "broken images.yaml should stay quarantined");
        assert!(outcome3
            .recovery_notice
            .as_deref()
            .unwrap_or("")
            .contains("images.yaml.broken-"));
        let _ = fs::remove_dir_all(&dir3);
    }

    #[test]
    fn loopback_graceful_shutdown_and_status_probe_work() {
        let token = generate_shutdown_token();
        assert_eq!(token.len(), 64);

        // 启动本地回环临时监听器模拟 /api/backup/status 与 /api/system/shutdown。
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");
        let expected_token = token.clone();
        let server_thread = thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut buf = [0u8; 2048];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(req.contains(&format!("{SHUTDOWN_TOKEN_HEADER}: {expected_token}")));
                if req.starts_with("GET /api/backup/status ") {
                    let body = r#"{"fileBacked":true,"activeTurnCount":2,"activeAssistantCount":1}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                } else if req.starts_with("POST /api/system/shutdown ") {
                    let _ = stream
                        .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
                }
            }
        });

        let summary = probe_active_generation_tasks(&base_url, &token);
        assert_eq!(summary.active_turns, 2);
        assert_eq!(summary.active_assistants, 1);
        assert_eq!(summary.total(), 3);
        assert!(format_active_tasks_confirm_message(summary, "退出").contains("3 个生成任务"));
        assert!(request_graceful_shutdown(&base_url, &token));
        server_thread.join().expect("server thread");

        // runtime-url.txt 仅清理与当前实例匹配的地址。
        let dir = make_temp_test_dir("runtime-url");
        let url_file = dir.join("runtime-url.txt");
        fs::write(&url_file, format!("{base_url}\n")).unwrap();
        cleanup_runtime_url_file(&dir, "http://127.0.0.1:9999");
        assert!(url_file.exists(), "should keep unrelated runtime-url.txt");
        cleanup_runtime_url_file(&dir, &base_url);
        assert!(!url_file.exists(), "should remove matching runtime-url.txt");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn error_classifiers_and_instance_names_are_deterministic() {
        assert!(is_port_conflict_error(
            "Error: listen EADDRINUSE: address already in use"
        ));
        assert!(!is_port_conflict_error("other error"));
        assert!(is_config_startup_error(
            "YAMLParseError in channels.yaml line 4"
        ));
        assert!(is_config_startup_error("渠道配置错误"));
        assert!(!is_config_startup_error("SQLITE_BUSY: database is locked"));

        let a = mutex_name_for_data_dir(Path::new("C:/dramaticer/data"));
        let b = mutex_name_for_data_dir(Path::new("c:\\dramaticer\\data"));
        assert_eq!(a, b);
        assert!(a.starts_with("Local\\DramaticerDesktopSingleInstance_"));

        let ea = event_name_for_data_dir(Path::new("C:/dramaticer/data"));
        let eb = event_name_for_data_dir(Path::new("c:\\dramaticer\\data"));
        assert_eq!(ea, eb);
        assert!(ea.starts_with("Local\\DramaticerDesktopWakeEvent_"));
    }

    #[test]
    fn desktop_prefs_round_trip_corrupted_fallback_and_persistence() {
        assert_eq!(DesktopPrefs::default().close_action, CloseAction::Quit);
        assert_eq!(
            CloseAction::Tray.menu_label(),
            "关闭窗口时：最小化到托盘"
        );
        assert_eq!(CloseAction::Quit.menu_label(), "关闭窗口时：直接退出");
        assert_eq!(CloseAction::Quit.toggled(), CloseAction::Tray);
        assert_eq!(CloseAction::Tray.toggled(), CloseAction::Quit);

        for action in [CloseAction::Quit, CloseAction::Tray] {
            let prefs = DesktopPrefs {
                close_action: action,
            };
            let encoded = prefs.to_json();
            assert_eq!(DesktopPrefs::parse_json(&encoded), Some(prefs));
        }

        // 宽松空白与格式变化应正常解析，损坏/非法值必须安全返回 None。
        assert_eq!(
            DesktopPrefs::parse_json(r#"{"close_action":"tray"}"#),
            Some(DesktopPrefs {
                close_action: CloseAction::Tray
            })
        );
        for bad in [
            "",
            "{ broken",
            "{}",
            r#"{"close_action": "minimize"}"#,
            r#"{"close_action": 123}"#,
            r#"{"close_action": true}"#,
            r#"{"close_action": "tray\"}"#,
        ] {
            assert_eq!(
                DesktopPrefs::parse_json(bad),
                None,
                "expected None for invalid desktop-prefs json: {bad}"
            );
        }

        // 落盘读写与损坏文件安全回退默认值。
        let dir = make_temp_test_dir("desktop-prefs");
        assert_eq!(load_desktop_prefs(&dir), DesktopPrefs::default());

        let tray_prefs = DesktopPrefs {
            close_action: CloseAction::Tray,
        };
        save_desktop_prefs(&dir, &tray_prefs);
        assert!(desktop_prefs_path(&dir).exists());
        assert!(!dir.join("desktop-prefs.json.tmp").exists());
        assert_eq!(load_desktop_prefs(&dir), tray_prefs);

        let quit_prefs = DesktopPrefs {
            close_action: CloseAction::Quit,
        };
        save_desktop_prefs(&dir, &quit_prefs);
        assert_eq!(load_desktop_prefs(&dir), quit_prefs);

        fs::write(desktop_prefs_path(&dir), "{ corrupted json").unwrap();
        assert_eq!(
            load_desktop_prefs(&dir),
            DesktopPrefs::default(),
            "corrupted desktop-prefs.json must safely fall back to default"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn close_window_decision_respects_tray_vs_quit_and_active_tasks() {
        let mut probed = false;
        let (decision, _) = resolve_close_window_decision(
            CloseAction::Tray,
            false,
            false,
            false,
            || {
                probed = true;
                ActiveTasksSummary {
                    active_turns: 2,
                    active_assistants: 0,
                }
            },
        );
        assert_eq!(decision, CloseWindowDecision::HideToTray);
        assert!(
            !probed,
            "hide-to-tray must not block or interrupt active tasks with a close probe"
        );

        let (headless_decision, _) = resolve_close_window_decision(
            CloseAction::Tray,
            true,
            false,
            false,
            ActiveTasksSummary::default,
        );
        assert_eq!(headless_decision, CloseWindowDecision::AllowClose);

        let (force_decision, _) = resolve_close_window_decision(
            CloseAction::Tray,
            false,
            true,
            false,
            ActiveTasksSummary::default,
        );
        assert_eq!(force_decision, CloseWindowDecision::AllowClose);

        let (quit_idle, _) = resolve_close_window_decision(
            CloseAction::Quit,
            false,
            false,
            false,
            ActiveTasksSummary::default,
        );
        assert_eq!(quit_idle, CloseWindowDecision::AllowClose);

        let (quit_busy, summary) = resolve_close_window_decision(
            CloseAction::Quit,
            false,
            false,
            false,
            || ActiveTasksSummary {
                active_turns: 1,
                active_assistants: 1,
            },
        );
        assert_eq!(quit_busy, CloseWindowDecision::ConfirmActiveTasks);
        assert_eq!(summary.total(), 2);

        let (quit_confirming, _) = resolve_close_window_decision(
            CloseAction::Quit,
            false,
            false,
            true,
            || ActiveTasksSummary {
                active_turns: 1,
                active_assistants: 0,
            },
        );
        assert_eq!(quit_confirming, CloseWindowDecision::IgnorePendingConfirm);
    }
}
