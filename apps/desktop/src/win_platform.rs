use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use tauri::Url;

#[cfg(windows)]
mod platform {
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
        CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE,
        INFINITE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, IsIconic, MessageBoxW, SetForegroundWindow, ShowWindow, IDYES, MB_DEFBUTTON2,
        MB_ICONERROR, MB_ICONWARNING, MB_OK, MB_YESNO, SW_RESTORE, SW_SHOW,
    };

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn encode_wide_null(text: &str) -> Vec<u16> {
        OsStr::new(text).encode_wide().chain(Some(0)).collect()
    }

    pub(crate) struct JobGuard {
        handle: HANDLE,
    }

    // HANDLE 仅在主进程关闭时释放，可安全跨线程存放在 SidecarState 中。
    unsafe impl Send for JobGuard {}
    unsafe impl Sync for JobGuard {}

    impl JobGuard {
        pub(crate) fn create() -> Option<Self> {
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

        pub(crate) fn attach(&self, child: &Child) {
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

    pub(crate) struct SingleInstanceGuard {
        handle: HANDLE,
    }

    unsafe impl Send for SingleInstanceGuard {}
    unsafe impl Sync for SingleInstanceGuard {}

    impl SingleInstanceGuard {
        /// 创建命名互斥锁，防止同一数据目录被双开写坏 SQLite；若已有实例运行返回 `Ok(None)`。
        pub(crate) fn acquire(data_dir: &Path) -> Result<Option<Self>, String> {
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
    pub(crate) struct WakeEventGuard {
        handle: HANDLE,
    }

    unsafe impl Send for WakeEventGuard {}
    unsafe impl Sync for WakeEventGuard {}

    impl WakeEventGuard {
        pub(crate) fn create(data_dir: &Path) -> Option<Self> {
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

        pub(crate) fn wait(&self) -> bool {
            unsafe { WaitForSingleObject(self.handle, INFINITE) == WAIT_OBJECT_0 }
        }

        pub(crate) fn signal(&self) {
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
    pub(crate) fn signal_existing_instance(data_dir: &Path) -> bool {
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
    pub(crate) fn focus_existing_window(title: &str) -> bool {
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

    pub(crate) fn configure_no_window(cmd: &mut Command) {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    pub(crate) fn configure_process_group(_cmd: &mut Command) {}

    pub(crate) fn show_error_dialog(title: &str, message: &str) {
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

    pub(crate) fn show_warning_dialog(title: &str, message: &str) {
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

    pub(crate) fn confirm_warning_dialog(title: &str, message: &str) -> bool {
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
mod platform {
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command};
    use std::sync::atomic::{AtomicU32, Ordering};

    #[cfg(unix)]
    extern "C" {
        fn killpg(pgrp: i32, sig: i32) -> i32;
    }

    #[cfg(unix)]
    const SIGTERM: i32 = 15;

    /// 非 Windows 平台进程组守卫：在释放时向子进程组发送 SIGTERM，防止遗留孤儿 Node 进程。
    pub(crate) struct JobGuard {
        pgid: AtomicU32,
    }

    impl JobGuard {
        pub(crate) fn create() -> Option<Self> {
            Some(Self {
                pgid: AtomicU32::new(0),
            })
        }

        pub(crate) fn attach(&self, child: &Child) {
            self.pgid.store(child.id(), Ordering::SeqCst);
        }
    }

    impl Drop for JobGuard {
        fn drop(&mut self) {
            let pid = self.pgid.swap(0, Ordering::SeqCst);
            if pid > 0 {
                #[cfg(unix)]
                unsafe {
                    let _ = killpg(pid as i32, SIGTERM);
                }
            }
        }
    }

    pub(crate) struct SingleInstanceGuard {
        lock_path: PathBuf,
    }

    impl SingleInstanceGuard {
        pub(crate) fn acquire(data_dir: &Path) -> Result<Option<Self>, String> {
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
                    if crate::sidecar::read_live_runtime_url(data_dir).is_some() {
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

    pub(crate) struct WakeEventGuard;

    impl WakeEventGuard {
        pub(crate) fn create(_data_dir: &Path) -> Option<Self> {
            None
        }
        pub(crate) fn wait(&self) -> bool {
            false
        }
        pub(crate) fn signal(&self) {}
    }

    pub(crate) fn signal_existing_instance(_data_dir: &Path) -> bool {
        false
    }

    pub(crate) fn focus_existing_window(_title: &str) -> bool {
        false
    }

    pub(crate) fn configure_no_window(_cmd: &mut Command) {}

    pub(crate) fn configure_process_group(cmd: &mut Command) {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(not(unix))]
        {
            let _ = cmd;
        }
    }

    pub(crate) fn show_error_dialog(title: &str, message: &str) {
        eprintln!("[{title}] {message}");
    }

    pub(crate) fn show_warning_dialog(title: &str, message: &str) {
        eprintln!("[{title}] {message}");
    }

    pub(crate) fn confirm_warning_dialog(_title: &str, _message: &str) -> bool {
        true
    }
}

pub(crate) use platform::{
    configure_no_window, configure_process_group, confirm_warning_dialog, focus_existing_window,
    show_error_dialog, show_warning_dialog, signal_existing_instance, JobGuard,
    SingleInstanceGuard, WakeEventGuard,
};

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

pub(crate) fn mutex_name_for_data_dir(data_dir: &Path) -> String {
    format!(
        "Local\\DramaticerDesktopSingleInstance_{:016x}",
        normalized_data_dir_hash(data_dir)
    )
}

pub(crate) fn event_name_for_data_dir(data_dir: &Path) -> String {
    format!(
        "Local\\DramaticerDesktopWakeEvent_{:016x}",
        normalized_data_dir_hash(data_dir)
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NavigationAction {
    AllowInApp,
    OpenExternal,
    Deny,
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    lower == "localhost" || lower == "127.0.0.1" || lower == "::1" || lower == "[::1]"
}

pub(crate) fn classify_navigation_url(url: &Url) -> NavigationAction {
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

pub(crate) fn open_external(target: &str) {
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
        configure_no_window(&mut cmd);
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

pub(crate) fn open_folder(dir: &Path) {
    #[cfg(windows)]
    {
        let _ = Command::new("explorer.exe").arg(dir).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(dir).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(dir).spawn();
    }
}

pub(crate) fn copy_text_to_clipboard(text: &str) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("clip");
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        configure_no_window(&mut cmd);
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
