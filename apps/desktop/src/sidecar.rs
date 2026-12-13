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

use tauri::{AppHandle, Emitter, Manager, Url};

use crate::prefs::{load_desktop_prefs, save_desktop_prefs, DesktopPrefs};
use crate::win_platform;
use crate::window_state::parse_json_u32;

const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(6000);
const STATUS_PROBE_TIMEOUT: Duration = Duration::from_millis(350);
const WATCHDOG_POLL_INTERVAL: Duration = Duration::from_millis(500);
const WATCHDOG_MAX_BACKOFF: Duration = Duration::from_millis(3000);
pub(crate) const SIDECAR_RESTARTED_EVENT: &str = "sidecar-restarted";
const SHUTDOWN_TOKEN_ENV: &str = "DRAMATICER_SHUTDOWN_TOKEN";
const SHUTDOWN_TOKEN_HEADER: &str = "X-Dramaticer-Shutdown-Token";
pub(crate) const DEFAULT_PREFERRED_PORT: u16 = 18787;
pub(crate) const FALLBACK_PORT_RANGE_START: u16 = 18788;
pub(crate) const FALLBACK_PORT_RANGE_END: u16 = 18799;

pub(crate) struct RunningSidecar {
    child: Child,
    _job: Option<win_platform::JobGuard>,
    url: String,
    shutdown_token: String,
    recovery_notice: Option<String>,
}

pub(crate) struct SidecarManager {
    paths: LaunchPaths,
    active: Mutex<Option<RunningSidecar>>,
    shutting_down: AtomicBool,
    restarting: AtomicBool,
}

/// 看门狗崩溃重启退避时间（指数退避，严格封顶 ≤ 3 秒）。
pub(crate) fn watchdog_backoff_delay(attempt: u32) -> Duration {
    let shift = attempt.min(4);
    let ms = 250u64.saturating_mul(1u64 << shift);
    Duration::from_millis(ms).min(WATCHDOG_MAX_BACKOFF)
}

impl SidecarManager {
    pub(crate) fn new(paths: LaunchPaths, initial: RunningSidecar) -> Self {
        Self {
            paths,
            active: Mutex::new(Some(initial)),
            shutting_down: AtomicBool::new(false),
            restarting: AtomicBool::new(false),
        }
    }

    pub(crate) fn current_url(&self) -> String {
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

    pub(crate) fn current_recovery_notice(&self) -> Option<String> {
        self.active
            .lock()
            .ok()
            .and_then(|g| g.as_ref().and_then(|s| s.recovery_notice.clone()))
    }

    pub(crate) fn data_dir(&self) -> &Path {
        &self.paths.data_dir
    }

    pub(crate) fn probe_active_tasks(&self) -> ActiveTasksSummary {
        match self.current_connection() {
            Some((url, token)) => probe_active_generation_tasks(&url, &token),
            None => ActiveTasksSummary::default(),
        }
    }

    fn stop_active_sidecar(&self) {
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

    /// 优先通过本机回环鉴权接口请求 Node 优雅停服（中止活跃回合 + SQLite WAL checkpoint），
    /// 等待退出超时后再兜底强杀，并清理 `runtime-url.txt`。
    pub(crate) fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        self.stop_active_sidecar();
    }

    pub(crate) fn restart(&self) -> Result<String, String> {
        self.restarting.store(true, Ordering::SeqCst);
        let result = (|| {
            self.stop_active_sidecar();
            let started = start_sidecar_with_recovery(&self.paths)?;
            let url = started.url.clone();
            if let Ok(mut guard) = self.active.lock() {
                *guard = Some(started);
            }
            Ok(url)
        })();
        self.restarting.store(false, Ordering::SeqCst);
        result
    }

    /// 启动运行时子进程崩溃看门狗：非主动停服期间检测到 sidecar 意外退出时，
    /// 按 ≤ 3 秒有界退避自动拉起并向前端发送 `sidecar-restarted` 事件。
    pub(crate) fn spawn_watchdog(self: &Arc<Self>, app_handle: AppHandle) {
        let mgr = Arc::clone(self);
        let _ = thread::Builder::new()
            .name("sidecar-watchdog".into())
            .spawn(move || {
                let mut consecutive_failures: u32 = 0;
                while !mgr.shutting_down.load(Ordering::SeqCst) {
                    thread::sleep(WATCHDOG_POLL_INTERVAL);
                    if mgr.shutting_down.load(Ordering::SeqCst) {
                        break;
                    }
                    if mgr.restarting.load(Ordering::SeqCst) {
                        continue;
                    }
                    let crashed_url: Option<String> = {
                        let Ok(mut guard) = mgr.active.lock() else {
                            continue;
                        };
                        match guard.as_mut() {
                            Some(running) => match running.child.try_wait() {
                                Ok(Some(_status)) => {
                                    let dead = guard.take();
                                    dead.map(|d| d.url)
                                }
                                Ok(None) => {
                                    consecutive_failures = 0;
                                    None
                                }
                                Err(_) => None,
                            },
                            None => None,
                        }
                    };
                    let Some(old_url) = crashed_url else {
                        continue;
                    };
                    if mgr.shutting_down.load(Ordering::SeqCst) {
                        break;
                    }
                    cleanup_runtime_url_file(&mgr.paths.data_dir, &old_url);
                    let delay = watchdog_backoff_delay(consecutive_failures);
                    let deadline = Instant::now() + delay;
                    while Instant::now() < deadline {
                        if mgr.shutting_down.load(Ordering::SeqCst) {
                            return;
                        }
                        thread::sleep(Duration::from_millis(50));
                    }
                    if mgr.shutting_down.load(Ordering::SeqCst) {
                        break;
                    }
                    match start_sidecar_with_recovery(&mgr.paths) {
                        Ok(restarted) => {
                            let new_url = restarted.url.clone();
                            if let Ok(mut guard) = mgr.active.lock() {
                                *guard = Some(restarted);
                            }
                            consecutive_failures = 0;
                            let _ = app_handle.emit(SIDECAR_RESTARTED_EVENT, new_url.clone());
                            if new_url != old_url {
                                if let (Some(w), Ok(parsed)) = (
                                    app_handle.get_webview_window("main"),
                                    new_url.parse::<Url>(),
                                ) {
                                    let _ = w.navigate(parsed);
                                }
                            }
                        }
                        Err(err) => {
                            eprintln!("[sidecar-watchdog] 自动重启后端失败：{err}");
                            consecutive_failures = consecutive_failures.saturating_add(1);
                        }
                    }
                }
            });
    }
}

#[derive(Clone)]
pub(crate) struct LaunchPaths {
    pub(crate) runtime_dir: PathBuf,
    pub(crate) node_exe: PathBuf,
    pub(crate) cli_js: PathBuf,
    pub(crate) web_dir: PathBuf,
    pub(crate) docs_dir: PathBuf,
    pub(crate) data_dir: PathBuf,
    pub(crate) safe_mode: bool,
}

pub(crate) fn resolve_runtime_dir_with(
    exe_dir: &Path,
    env_runtime_dir: Option<&str>,
    node_name: &str,
) -> PathBuf {
    if let Some(custom) = env_runtime_dir.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(custom);
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    // 1. Windows 安装包与绿色便携版：可执行文件同级 `runtime/`
    candidates.push(exe_dir.join("runtime"));
    if let Some(parent) = exe_dir.parent() {
        // 2. macOS `.app` 包：`Contents/MacOS/<exe>` -> `Contents/Resources/runtime`
        candidates.push(parent.join("Resources").join("runtime"));
        // 3. Linux `.deb` / AppImage (`.../bin/<exe>`)：`../lib/<pkg>/runtime`
        for pkg_dir in ["Dramaticer", "dramaticer-desktop", "dramaticer"] {
            candidates.push(parent.join("lib").join(pkg_dir).join("runtime"));
        }
        // 4. 本地开发态 (`target/release` -> `../../dist-release/runtime`)
        if let Some(grand) = parent.parent() {
            candidates.push(grand.join("dist-release").join("runtime"));
        }
    }
    // 5. Linux 系统标准安装目录兜底
    for pkg_dir in ["Dramaticer", "dramaticer-desktop", "dramaticer"] {
        candidates.push(PathBuf::from("/usr/lib").join(pkg_dir).join("runtime"));
    }

    if let Some(found) = candidates.iter().find(|dir| dir.join(node_name).exists()) {
        return found.clone();
    }
    if let Some(found) = candidates.iter().find(|dir| dir.exists()) {
        return found.clone();
    }
    exe_dir.join("runtime")
}

pub(crate) fn resolve_paths() -> Result<LaunchPaths, String> {
    let exe_path = env::current_exe().map_err(|e| format!("无法获取程序路径：{e}"))?;
    let exe_dir = exe_path
        .parent()
        .ok_or_else(|| "无法获取程序所在目录".to_string())?
        .to_path_buf();

    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let env_runtime_dir = env::var("DRAMATICER_RUNTIME_DIR").ok();
    let runtime_dir = resolve_runtime_dir_with(&exe_dir, env_runtime_dir.as_deref(), node_name);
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

    let env_data_dir = env::var("DRAMATICER_DATA_DIR").ok();
    let user_data_base = os_user_data_base_dir();
    let data_dir = resolve_data_dir(&exe_dir, env_data_dir.as_deref(), user_data_base.as_deref());
    fs::create_dir_all(&data_dir)
        .map_err(|e| format!("无法创建数据目录 {}：{e}", data_dir.display()))?;

    Ok(LaunchPaths {
        runtime_dir,
        node_exe,
        cli_js,
        web_dir,
        docs_dir,
        data_dir,
        safe_mode: false,
    })
}

fn os_user_data_base_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        env::var_os("APPDATA")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                env::var_os("USERPROFILE")
                    .filter(|v| !v.is_empty())
                    .map(|p| PathBuf::from(p).join("AppData").join("Roaming"))
            })
    }
    #[cfg(target_os = "macos")]
    {
        env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(|p| PathBuf::from(p).join("Library").join("Application Support"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        env::var_os("XDG_DATA_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                env::var_os("HOME")
                    .filter(|v| !v.is_empty())
                    .map(|p| PathBuf::from(p).join(".local").join("share"))
            })
    }
}

pub(crate) fn resolve_data_dir(
    exe_dir: &Path,
    env_data_dir: Option<&str>,
    user_data_base_dir: Option<&Path>,
) -> PathBuf {
    if let Some(custom) = env_data_dir.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(custom);
    }
    if exe_dir.join("portable.flag").exists() || exe_dir.join("data").join("dramaticer.db").exists()
    {
        return exe_dir.join("data");
    }
    if let Some(base) = user_data_base_dir {
        return base.join("Dramaticer");
    }
    exe_dir.join("data")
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
pub(crate) struct ActiveTasksSummary {
    pub(crate) active_turns: u32,
    pub(crate) active_assistants: u32,
    pub(crate) active_worldsmiths: u32,
}

impl ActiveTasksSummary {
    pub(crate) fn total(&self) -> u32 {
        self.active_turns
            .saturating_add(self.active_assistants)
            .saturating_add(self.active_worldsmiths)
    }
}

fn parse_active_tasks_response(body: &str) -> ActiveTasksSummary {
    ActiveTasksSummary {
        active_turns: parse_json_u32(body, "activeTurnCount").unwrap_or(0),
        active_assistants: parse_json_u32(body, "activeAssistantCount").unwrap_or(0),
        active_worldsmiths: parse_json_u32(body, "activeWorldsmithCount").unwrap_or(0),
    }
}

fn probe_active_generation_tasks(url: &str, shutdown_token: &str) -> ActiveTasksSummary {
    let response = send_loopback_http_request(
        url,
        |addr| {
            format!(
                "GET /api/system/active-tasks HTTP/1.1\r\nHost: {addr}\r\n{SHUTDOWN_TOKEN_HEADER}: {shutdown_token}\r\nConnection: close\r\n\r\n"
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
    parse_active_tasks_response(body)
}

pub(crate) fn format_active_tasks_confirm_message(
    summary: ActiveTasksSummary,
    action_label: &str,
) -> String {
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

pub(crate) fn read_live_runtime_url(data_dir: &Path) -> Option<String> {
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

fn preferred_port_with(env_port: Option<&str>, prefs: &DesktopPrefs) -> u16 {
    if let Some(raw) = env_port {
        if let Ok(port) = raw.trim().parse::<u16>() {
            return port;
        }
    }
    if let Some(port) = prefs.preferred_port.filter(|&p| p > 0) {
        return port;
    }
    if let Some(port) = prefs.last_port.filter(|&p| p > 0) {
        return port;
    }
    DEFAULT_PREFERRED_PORT
}

fn port_fallback_candidates(requested_port: u16) -> Vec<u16> {
    if requested_port == 0 {
        return Vec::new();
    }
    let mut candidates = Vec::new();
    for port in FALLBACK_PORT_RANGE_START..=FALLBACK_PORT_RANGE_END {
        if port != requested_port {
            candidates.push(port);
        }
    }
    candidates.push(0);
    candidates
}

fn extract_port_from_url(url: &str) -> Option<u16> {
    let (_, sock_addr) = parse_loopback_socket_addr(url)?;
    Some(sock_addr.port()).filter(|&p| p > 0)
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
        .env(SHUTDOWN_TOKEN_ENV, &shutdown_token);
    if paths.safe_mode {
        cmd.env("DRAMATICER_SAFE_MODE", "1");
    }
    if env::var_os("NODE_USE_ENV_PROXY").is_none() {
        cmd.env("NODE_USE_ENV_PROXY", "1");
    }
    cmd.arg(&paths.cli_js)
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
    win_platform::configure_process_group(&mut cmd);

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

    // 1. 若指定了固定端口且冲突，依次尝试 18788..=18799 后再回退至系统分配的空闲端口 0。
    if requested_port != 0 && is_port_conflict_error(&first_err) {
        for candidate_port in port_fallback_candidates(requested_port) {
            match start_once(candidate_port) {
                Ok(value) => {
                    let notice = format!(
                        "指定端口 {requested_port} 已被占用，已自动改用空闲端口启动（{}）。",
                        get_url(&value)
                    );
                    return Ok(RecoveryOutcome {
                        value,
                        recovery_notice: Some(notice),
                    });
                }
                Err(err) if is_port_conflict_error(&err) => continue,
                Err(_) => break,
            }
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

/// 带容错降级的后端启动：遇到端口冲突按 18788..18799 -> 0 自动回退并记录 last_port；遇到坏 YAML 配置备份后降级启动。
pub(crate) fn start_sidecar_with_recovery(paths: &LaunchPaths) -> Result<RunningSidecar, String> {
    let prefs = load_desktop_prefs(&paths.data_dir);
    let env_port = env::var("DRAMATICER_PORT").ok();
    let requested_port = preferred_port_with(env_port.as_deref(), &prefs);
    let outcome = recover_sidecar_startup(
        &paths.data_dir,
        requested_port,
        |port| start_sidecar_once(paths, port),
        |sidecar| sidecar.url.as_str(),
    )?;
    let mut running = outcome.value;
    running.recovery_notice = outcome.recovery_notice;
    if let Some(bound_port) = extract_port_from_url(&running.url) {
        if prefs.last_port != Some(bound_port) {
            let mut next_prefs = prefs;
            next_prefs.last_port = Some(bound_port);
            save_desktop_prefs(&paths.data_dir, &next_prefs);
        }
    }
    Ok(running)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::win_platform::{event_name_for_data_dir, mutex_name_for_data_dir};
    use std::net::TcpListener;

    fn make_temp_test_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let name = format!(
            "dramaticer-desktop-test-{tag}-{}-{stamp}",
            std::process::id()
        );
        let primary = env::temp_dir().join(&name);
        if fs::create_dir_all(&primary).is_ok() {
            return primary;
        }
        let fallback = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(name);
        fs::create_dir_all(&fallback).expect("create test temp dir");
        fallback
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
        assert_eq!(
            calls, 1,
            "non-config error must not trigger quarantine retries"
        );
        assert_eq!(fs::read_to_string(&channels).unwrap(), "default: healthy\n");
        assert_eq!(fs::read_to_string(&images).unwrap(), "provider: healthy\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn config_recovery_quarantines_only_implicated_file_and_rolls_back_on_non_config_retry_failure()
    {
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
        assert!(
            channels1.exists(),
            "healthy channels.yaml must remain untouched"
        );
        assert!(
            !images1.exists(),
            "broken images.yaml should be moved to .bak"
        );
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
        assert!(
            channels3.exists(),
            "healthy channels.yaml should be restored"
        );
        assert!(
            !images3.exists(),
            "broken images.yaml should stay quarantined"
        );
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

        // 启动本地回环临时监听器模拟 /api/system/active-tasks 与 /api/system/shutdown。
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
                if req.starts_with("GET /api/system/active-tasks ") {
                    let body = r#"{"activeTurnCount":2,"activeAssistantCount":1,"activeWorldsmithCount":1}"#;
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
        assert_eq!(summary.active_worldsmiths, 1);
        assert_eq!(summary.total(), 4);
        assert!(format_active_tasks_confirm_message(summary, "退出").contains("4 个生成任务"));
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
    fn preferred_port_fallback_sequence_and_data_dir_resolution() {
        assert_eq!(
            preferred_port_with(None, &DesktopPrefs::default()),
            DEFAULT_PREFERRED_PORT
        );
        assert_eq!(
            preferred_port_with(
                None,
                &DesktopPrefs {
                    last_port: Some(18789),
                    ..Default::default()
                }
            ),
            18789
        );
        assert_eq!(
            preferred_port_with(
                None,
                &DesktopPrefs {
                    preferred_port: Some(18790),
                    last_port: Some(18789),
                    ..Default::default()
                }
            ),
            18790
        );
        assert_eq!(
            preferred_port_with(
                Some("19001"),
                &DesktopPrefs {
                    preferred_port: Some(18790),
                    last_port: Some(18789),
                    ..Default::default()
                }
            ),
            19001
        );

        let dir = make_temp_test_dir("port-fallback");
        let mut tried_ports = Vec::new();
        let outcome = recover_sidecar_startup(
            &dir,
            18787,
            |port| {
                tried_ports.push(port);
                if port == 18787 || port == 18788 {
                    Err("Error: listen EADDRINUSE: address already in use".to_string())
                } else {
                    Ok(format!("http://127.0.0.1:{port}"))
                }
            },
            |s| s.as_str(),
        )
        .expect("should fall back from 18787 to 18788 then 18789");
        assert_eq!(tried_ports, vec![18787, 18788, 18789]);
        assert_eq!(outcome.value, "http://127.0.0.1:18789");

        // 数据目录解析优先级：DRAMATICER_DATA_DIR > portable.flag/legacy db > %APPDATA%/Dramaticer
        let exe_dir = dir.join("exe");
        let appdata_dir = dir.join("appdata");
        fs::create_dir_all(&exe_dir).unwrap();
        fs::create_dir_all(&appdata_dir).unwrap();
        assert_eq!(
            resolve_data_dir(&exe_dir, None, Some(&appdata_dir)),
            appdata_dir.join("Dramaticer")
        );
        assert_eq!(
            resolve_data_dir(&exe_dir, Some("D:/custom-data"), Some(&appdata_dir)),
            PathBuf::from("D:/custom-data")
        );
        fs::write(exe_dir.join("portable.flag"), "").unwrap();
        assert_eq!(
            resolve_data_dir(&exe_dir, None, Some(&appdata_dir)),
            exe_dir.join("data")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn watchdog_backoff_is_bounded_and_monotonic() {
        let d0 = watchdog_backoff_delay(0);
        let d1 = watchdog_backoff_delay(1);
        let d2 = watchdog_backoff_delay(2);
        let d3 = watchdog_backoff_delay(3);
        let d4 = watchdog_backoff_delay(4);
        let d99 = watchdog_backoff_delay(99);
        assert_eq!(d0, Duration::from_millis(250));
        assert_eq!(d1, Duration::from_millis(500));
        assert_eq!(d2, Duration::from_millis(1000));
        assert_eq!(d3, Duration::from_millis(2000));
        assert_eq!(d4, WATCHDOG_MAX_BACKOFF);
        assert_eq!(d99, WATCHDOG_MAX_BACKOFF);
        assert!(d0 <= d1 && d1 <= d2 && d2 <= d3 && d3 <= d4 && d4 <= Duration::from_secs(3));
    }

    #[test]
    fn resolves_runtime_dir_across_windows_macos_linux_and_dev_layouts() {
        let root = make_temp_test_dir("runtime-layout");

        // 1. 环境变量优先级最高
        let custom_dir = root.join("custom-rt");
        assert_eq!(
            resolve_runtime_dir_with(
                &root.join("win"),
                Some(&custom_dir.to_string_lossy()),
                "node.exe",
            ),
            custom_dir
        );

        // 2. Windows / 便携版：`exe_dir/runtime`
        let win_exe_dir = root.join("win-bundle");
        let win_rt = win_exe_dir.join("runtime");
        fs::create_dir_all(&win_rt).unwrap();
        fs::write(win_rt.join("node.exe"), b"").unwrap();
        assert_eq!(
            resolve_runtime_dir_with(&win_exe_dir, None, "node.exe"),
            win_rt
        );

        // 3. macOS `.app`：`Contents/MacOS` -> `Contents/Resources/runtime`
        let mac_exe_dir = root.join("Dramaticer.app").join("Contents").join("MacOS");
        let mac_rt = root
            .join("Dramaticer.app")
            .join("Contents")
            .join("Resources")
            .join("runtime");
        fs::create_dir_all(&mac_exe_dir).unwrap();
        fs::create_dir_all(&mac_rt).unwrap();
        fs::write(mac_rt.join("node"), b"").unwrap();
        // 空的同级 runtime 不应遮蔽真实 Resources/runtime
        fs::create_dir_all(mac_exe_dir.join("runtime")).unwrap();
        assert_eq!(resolve_runtime_dir_with(&mac_exe_dir, None, "node"), mac_rt);

        // 4. Linux `.deb` / AppImage：`.../bin` -> `.../lib/Dramaticer/runtime`
        let linux_exe_dir = root.join("usr").join("bin");
        let linux_rt = root.join("usr").join("lib").join("Dramaticer").join("runtime");
        fs::create_dir_all(&linux_exe_dir).unwrap();
        fs::create_dir_all(&linux_rt).unwrap();
        fs::write(linux_rt.join("node"), b"").unwrap();
        assert_eq!(
            resolve_runtime_dir_with(&linux_exe_dir, None, "node"),
            linux_rt
        );

        // 5. Linux 小写包目录兼容：`.../lib/dramaticer-desktop/runtime`
        let linux2_exe_dir = root.join("alt").join("bin");
        let linux2_rt = root
            .join("alt")
            .join("lib")
            .join("dramaticer-desktop")
            .join("runtime");
        fs::create_dir_all(&linux2_exe_dir).unwrap();
        fs::create_dir_all(&linux2_rt).unwrap();
        fs::write(linux2_rt.join("node"), b"").unwrap();
        assert_eq!(
            resolve_runtime_dir_with(&linux2_exe_dir, None, "node"),
            linux2_rt
        );

        // 6. 本地开发态：`target/release` -> `../../dist-release/runtime`
        let dev_exe_dir = root.join("repo").join("target").join("release");
        let dev_rt = root.join("repo").join("dist-release").join("runtime");
        fs::create_dir_all(&dev_exe_dir).unwrap();
        fs::create_dir_all(&dev_rt).unwrap();
        fs::write(dev_rt.join("node"), b"").unwrap();
        assert_eq!(resolve_runtime_dir_with(&dev_exe_dir, None, "node"), dev_rt);

        let _ = fs::remove_dir_all(&root);
    }
}
