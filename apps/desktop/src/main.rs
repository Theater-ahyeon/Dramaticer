#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const MAIN_WINDOW_TITLE: &str = "Dramaticer";
const DEFAULT_WIN_WIDTH: u32 = 1280;
const DEFAULT_WIN_HEIGHT: u32 = 840;
const MIN_WIN_WIDTH: u32 = 900;
const MIN_WIN_HEIGHT: u32 = 620;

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
        CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::CreateMutexW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, IsIconic, MessageBoxW, SetForegroundWindow, ShowWindow, MB_ICONERROR,
        MB_ICONWARNING, MB_OK, SW_RESTORE, SW_SHOW,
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

fn mutex_name_for_data_dir(data_dir: &Path) -> String {
    let canonical = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let normalized = canonical
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    format!(
        "Local\\DramaticerDesktopSingleInstance_{:016x}",
        fnv1a_64(normalized.as_bytes())
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct WindowState {
    width: u32,
    height: u32,
    x: Option<i32>,
    y: Option<i32>,
    maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_WIN_WIDTH,
            height: DEFAULT_WIN_HEIGHT,
            x: None,
            y: None,
            maximized: false,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct MonitorRect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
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
            "{{\n  \"width\": {},\n  \"height\": {},\n  \"x\": {},\n  \"y\": {},\n  \"maximized\": {}\n}}\n",
            self.width, self.height, x_val, y_val, self.maximized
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
        Some(Self {
            width: width.max(MIN_WIN_WIDTH),
            height: height.max(MIN_WIN_HEIGHT),
            x,
            y,
            maximized,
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
            };
        }

        let max_w = monitors
            .iter()
            .map(|m| m.width)
            .max()
            .unwrap_or(DEFAULT_WIN_WIDTH)
            .max(MIN_WIN_WIDTH);
        let max_h = monitors
            .iter()
            .map(|m| m.height)
            .max()
            .unwrap_or(DEFAULT_WIN_HEIGHT)
            .max(MIN_WIN_HEIGHT);
        width = width.min(max_w);
        height = height.min(max_h);

        let (x, y) = match (self.x, self.y) {
            (Some(px), Some(py)) => {
                // 至少保留标题栏区域（宽 120、高 60）处于任一显示器内，防止拔掉副屏后窗口飞出可视区。
                let visible = monitors.iter().any(|m| {
                    let right = m.x.saturating_add(m.width as i32);
                    let bottom = m.y.saturating_add(m.height as i32);
                    let win_right = px.saturating_add(width as i32);
                    win_right >= m.x.saturating_add(120)
                        && px <= right.saturating_sub(120)
                        && py >= m.y.saturating_sub(16)
                        && py <= bottom.saturating_sub(60)
                });
                if visible {
                    (Some(px), Some(py))
                } else {
                    (None, None)
                }
            }
            _ => (None, None),
        };

        Self {
            width,
            height,
            x,
            y,
            maximized: self.maximized,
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

    fn current_recovery_notice(&self) -> Option<String> {
        self.active
            .lock()
            .ok()
            .and_then(|g| g.as_ref().and_then(|s| s.recovery_notice.clone()))
    }

    fn data_dir(&self) -> &Path {
        &self.paths.data_dir
    }

    fn shutdown(&self) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(mut running) = guard.take() {
                let _ = running.child.kill();
                let _ = running.child.wait();
            }
        }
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

fn probe_health(url: &str) -> bool {
    let addr = match url.strip_prefix("http://") {
        Some(a) => a,
        None => return false,
    };
    let mut stream = match TcpStream::connect(addr) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));
    let req = format!("GET /api/health HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut response = String::new();
    let _ = stream.read_to_string(&mut response);
    response.starts_with("HTTP/1.1 200") || response.starts_with("HTTP/1.0 200")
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
        || stderr.contains("YAML")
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
    let backup = path.with_file_name(format!("{file_name}.broken-{stamp}.bak"));
    fs::rename(path, &backup).ok()?;
    Some(backup)
}

fn preferred_port() -> u16 {
    env::var("DRAMATICER_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .unwrap_or(0)
}

fn start_sidecar_once(paths: &LaunchPaths, port: u16) -> Result<RunningSidecar, String> {
    let job = win_platform::JobGuard::create();
    let db_path = paths.data_dir.join("dramaticer.db");
    let env_path = paths.data_dir.join(".env");
    let channels_path = paths.data_dir.join("channels.yaml");
    let images_path = paths.data_dir.join("images.yaml");
    let media_dir = paths.data_dir.join("images");

    let mut cmd = Command::new(&paths.node_exe);
    cmd.current_dir(&paths.runtime_dir)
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
        recovery_notice: None,
    })
}

/// 带容错降级的后端启动：遇到端口冲突自动回退随机空闲端口；遇到坏 YAML 配置备份后降级启动。
fn start_sidecar_with_recovery(paths: &LaunchPaths) -> Result<RunningSidecar, String> {
    let requested_port = preferred_port();
    let first_err = match start_sidecar_once(paths, requested_port) {
        Ok(running) => return Ok(running),
        Err(err) => err,
    };

    // 1. 若指定了固定端口且冲突，回退至系统分配的空闲端口重试。
    if requested_port != 0 && is_port_conflict_error(&first_err) {
        if let Ok(mut recovered) = start_sidecar_once(paths, 0) {
            recovered.recovery_notice = Some(format!(
                "指定端口 {requested_port} 已被占用，已自动改用空闲端口启动（{}）。",
                recovered.url
            ));
            return Ok(recovered);
        }
    }

    // 2. 若渠道或生图配置文件损坏，先安全备份（绝不删除原文件）再降级启动进入设置页。
    let channels_path = paths.data_dir.join("channels.yaml");
    let images_path = paths.data_dir.join("images.yaml");
    if is_config_startup_error(&first_err) || channels_path.exists() || images_path.exists() {
        let mut backed_up: Vec<String> = Vec::new();
        let mentions_images = first_err.to_ascii_lowercase().contains("images.yaml")
            || first_err.contains("生图配置");
        let mentions_channels = first_err.to_ascii_lowercase().contains("channels.yaml")
            || first_err.contains("渠道");

        if mentions_images {
            if let Some(bak) = quarantine_config_file(&images_path) {
                backed_up.push(bak.file_name().unwrap_or_default().to_string_lossy().into_owned());
            }
        }
        if mentions_channels || (!mentions_images && channels_path.exists()) {
            if let Some(bak) = quarantine_config_file(&channels_path) {
                backed_up.push(bak.file_name().unwrap_or_default().to_string_lossy().into_owned());
            }
        }
        if backed_up.is_empty() && images_path.exists() {
            if let Some(bak) = quarantine_config_file(&images_path) {
                backed_up.push(bak.file_name().unwrap_or_default().to_string_lossy().into_owned());
            }
        }

        if !backed_up.is_empty() {
            match start_sidecar_once(paths, 0) {
                Ok(mut recovered) => {
                    let notice = format!(
                        "检测到配置文件存在语法或格式错误，已将原文件备份为：{}。\n应用已按默认状态启动，请在「设置」中重新配置模型渠道。",
                        backed_up.join("、")
                    );
                    let _ = fs::write(
                        paths.data_dir.join("startup-recovery.log"),
                        format!("{notice}\n\n原始启动错误：\n{first_err}\n"),
                    );
                    recovered.recovery_notice = Some(notice);
                    return Ok(recovered);
                }
                Err(second_err) => {
                    // 若只隔离了 channels.yaml 仍失败且 images.yaml 存在，再隔离 images.yaml 尝试一次。
                    if images_path.exists() {
                        if let Some(bak) = quarantine_config_file(&images_path) {
                            backed_up.push(
                                bak.file_name()
                                    .unwrap_or_default()
                                    .to_string_lossy()
                                    .into_owned(),
                            );
                            if let Ok(mut recovered) = start_sidecar_once(paths, 0) {
                                let notice = format!(
                                    "检测到配置文件存在格式错误，已备份为：{}。\n应用已按默认状态启动，请在「设置」中重新配置。",
                                    backed_up.join("、")
                                );
                                let _ = fs::write(
                                    paths.data_dir.join("startup-recovery.log"),
                                    format!("{notice}\n\n原始启动错误：\n{first_err}\n"),
                                );
                                recovered.recovery_notice = Some(notice);
                                return Ok(recovered);
                            }
                        }
                    }
                    return Err(second_err);
                }
            }
        }
    }

    Err(first_err)
}

fn open_external(target: &str) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", target]);
        win_platform::configure_no_window(&mut cmd);
        let _ = cmd.spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(target).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(target).spawn();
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
            let focused = win_platform::focus_existing_window(MAIN_WINDOW_TITLE);
            if !focused {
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
                    let scale = m.scale_factor().max(0.5);
                    let pos = m.position();
                    let size = m.size();
                    MonitorRect {
                        x: (f64::from(pos.x) / scale).round() as i32,
                        y: (f64::from(pos.y) / scale).round() as i32,
                        width: (f64::from(size.width) / scale).round().max(1.0) as u32,
                        height: (f64::from(size.height) / scale).round().max(1.0) as u32,
                    }
                })
                .collect();
            let restored = initial_window_state.clamped_to_monitors(&monitors);

            let mut win_builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
                    .title(MAIN_WINDOW_TITLE)
                    .inner_size(f64::from(restored.width), f64::from(restored.height))
                    .min_inner_size(f64::from(MIN_WIN_WIDTH), f64::from(MIN_WIN_HEIGHT));
            if let (Some(x), Some(y)) = (restored.x, restored.y) {
                win_builder = win_builder.position(f64::from(x), f64::from(y));
            } else {
                win_builder = win_builder.center();
            }
            if headless_smoke {
                win_builder = win_builder.visible(false);
            }
            let window = win_builder.build()?;
            if restored.maximized && !headless_smoke {
                let _ = window.maximize();
            }

            let win_for_events = window.clone();
            let tracker_for_events = Arc::clone(&tracker_for_setup);
            let data_dir_for_events = manager_for_setup.data_dir().to_path_buf();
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
                    let scale = win_for_events.scale_factor().unwrap_or(1.0).max(0.5);
                    let logical = pos.to_logical::<i32>(scale);
                    if let Ok(mut guard) = tracker_for_events.lock() {
                        guard.state.x = Some(logical.x);
                        guard.state.y = Some(logical.y);
                        if guard.last_saved.elapsed() >= Duration::from_millis(250) {
                            save_window_state(&data_dir_for_events, &guard.state);
                            guard.last_saved = Instant::now();
                        }
                    }
                }
                WindowEvent::CloseRequested { .. } => {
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
                                    let logical = pos.to_logical::<i32>(scale);
                                    guard.state.x = Some(logical.x);
                                    guard.state.y = Some(logical.y);
                                }
                            }
                        }
                        save_window_state(&data_dir_for_events, &guard.state);
                        guard.last_saved = Instant::now();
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
                    &sep,
                    &quit_item,
                ],
            )?;

            let manager_for_menu = Arc::clone(&manager_for_setup);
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
                        thread::spawn(move || match mgr.restart() {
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
                        });
                    }
                    "data_dir" => open_folder(manager_for_menu.data_dir()),
                    "quit" => {
                        manager_for_menu.shutdown();
                        app_handle.exit(0);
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

    #[test]
    fn window_state_round_trip_and_invalid_json() {
        let state = WindowState {
            width: 1440,
            height: 920,
            x: Some(120),
            y: Some(64),
            maximized: true,
        };
        let encoded = state.to_json();
        assert_eq!(WindowState::parse_json(&encoded), Some(state));
        assert_eq!(WindowState::parse_json("{ broken"), None);
        assert_eq!(
            WindowState::parse_json(r#"{"width": 100, "height": 100}"#),
            None
        );
    }

    #[test]
    fn window_state_clamps_offscreen_coordinates_to_center() {
        let monitors = [MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        let offscreen = WindowState {
            width: 2400,
            height: 1400,
            x: Some(3200),
            y: Some(50),
            maximized: false,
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
        };
        let kept = onscreen.clamped_to_monitors(&monitors);
        assert_eq!(kept.x, Some(200));
        assert_eq!(kept.y, Some(100));
    }

    #[test]
    fn error_classifiers_and_mutex_name_are_deterministic() {
        assert!(is_port_conflict_error("Error: listen EADDRINUSE: address already in use"));
        assert!(!is_port_conflict_error("other error"));
        assert!(is_config_startup_error("YAMLParseError in channels.yaml line 4"));
        assert!(is_config_startup_error("渠道配置错误"));

        let a = mutex_name_for_data_dir(Path::new("C:/dramaticer/data"));
        let b = mutex_name_for_data_dir(Path::new("c:\\dramaticer\\data"));
        assert_eq!(a, b);
        assert!(a.starts_with("Local\\DramaticerDesktopSingleInstance_"));
    }
}
