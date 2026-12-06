#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

#[cfg(windows)]
mod win_platform {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};
    use std::ptr;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub struct JobGuard {
        handle: HANDLE,
    }

    // HANDLE 仅在主进程关闭时释放，可安全跨线程存放在 AppState 中。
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

    pub fn configure_no_window(cmd: &mut Command) {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    pub fn show_error_dialog(title: &str, message: &str) {
        let title_w: Vec<u16> = OsStr::new(title).encode_wide().chain(Some(0)).collect();
        let msg_w: Vec<u16> = OsStr::new(message).encode_wide().chain(Some(0)).collect();
        unsafe {
            MessageBoxW(
                ptr::null_mut(),
                msg_w.as_ptr(),
                title_w.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
}

#[cfg(not(windows))]
mod win_platform {
    use std::process::{Child, Command};

    pub struct JobGuard;

    impl JobGuard {
        pub fn create() -> Option<Self> {
            Some(Self)
        }
        pub fn attach(&self, _child: &Child) {}
    }

    pub fn configure_no_window(_cmd: &mut Command) {}

    pub fn show_error_dialog(title: &str, message: &str) {
        eprintln!("[{title}] {message}");
    }
}

struct SidecarState {
    child: Mutex<Option<Child>>,
    _job: Option<win_platform::JobGuard>,
    url: String,
    data_dir: PathBuf,
}

impl SidecarState {
    fn shutdown(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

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

fn start_sidecar(paths: &LaunchPaths) -> Result<SidecarState, String> {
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
        .arg("0")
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

    Ok(SidecarState {
        child: Mutex::new(Some(child)),
        _job: job,
        url,
        data_dir: paths.data_dir.clone(),
    })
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

    let sidecar = match start_sidecar(&paths) {
        Ok(s) => Arc::new(s),
        Err(msg) => {
            if !headless_smoke {
                win_platform::show_error_dialog("Dramaticer 启动失败", &msg);
            } else {
                eprintln!("{msg}");
            }
            std::process::exit(1);
        }
    };

    let sidecar_for_setup = Arc::clone(&sidecar);
    let sidecar_for_exit = Arc::clone(&sidecar);

    let app = tauri::Builder::default()
        .setup(move |app| {
            let parsed_url: Url = sidecar_for_setup
                .url
                .parse()
                .map_err(|e| format!("无效的服务地址：{e}"))?;

            let mut win_builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(parsed_url),
            )
            .title("Dramaticer")
            .inner_size(1280.0, 840.0)
            .min_inner_size(900.0, 620.0)
            .center();
            if headless_smoke {
                win_builder = win_builder.visible(false);
            }
            let _window = win_builder.build()?;

            let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let browser_item =
                MenuItem::with_id(app, "browser", "在浏览器中打开", true, None::<&str>)?;
            let data_item =
                MenuItem::with_id(app, "data_dir", "打开数据目录", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item =
                MenuItem::with_id(app, "quit", "退出 Dramaticer", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&show_item, &browser_item, &data_item, &sep, &quit_item],
            )?;

            let url_for_menu = sidecar_for_setup.url.clone();
            let dir_for_menu = sidecar_for_setup.data_dir.clone();
            let sidecar_for_quit = Arc::clone(&sidecar_for_setup);

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip(format!("Dramaticer ({})", sidecar_for_setup.url))
                .on_menu_event(move |app_handle, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(w) = app_handle.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "browser" => open_external(&url_for_menu),
                    "data_dir" => open_folder(&dir_for_menu),
                    "quit" => {
                        sidecar_for_quit.shutdown();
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
            sidecar_for_exit.shutdown();
        }
    });
}
