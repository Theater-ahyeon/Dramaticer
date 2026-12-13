use std::fs;
use std::path::{Path, PathBuf};

use crate::window_state::parse_json_u32;

const CRASH_SENTINEL_FILE: &str = "desktop-crash-sentinel.json";
const MAX_DROP_FILE_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CrashSentinel {
    pub(crate) consecutive_crashes: u32,
    pub(crate) dirty_shutdown: bool,
}

impl CrashSentinel {
    pub(crate) fn to_json(self) -> String {
        format!(
            "{{\n  \"consecutive_crashes\": {},\n  \"dirty_shutdown\": {}\n}}\n",
            self.consecutive_crashes, self.dirty_shutdown
        )
    }

    pub(crate) fn parse_json(text: &str) -> Option<Self> {
        let trimmed = text.trim();
        if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
            return None;
        }
        let consecutive_crashes = parse_json_u32(trimmed, "consecutive_crashes").unwrap_or(0);
        let dirty_shutdown = trimmed.contains("\"dirty_shutdown\": true")
            || trimmed.contains("\"dirty_shutdown\":true");
        Some(Self {
            consecutive_crashes,
            dirty_shutdown,
        })
    }
}

pub(crate) fn crash_sentinel_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CRASH_SENTINEL_FILE)
}

pub(crate) fn load_crash_sentinel(data_dir: &Path) -> CrashSentinel {
    match fs::read_to_string(crash_sentinel_path(data_dir)) {
        Ok(content) => CrashSentinel::parse_json(&content).unwrap_or_default(),
        Err(_) => CrashSentinel::default(),
    }
}

pub(crate) fn save_crash_sentinel(data_dir: &Path, sentinel: &CrashSentinel) {
    let path = crash_sentinel_path(data_dir);
    let tmp = data_dir.join("desktop-crash-sentinel.json.tmp");
    let encoded = sentinel.to_json();
    if fs::write(&tmp, &encoded).is_ok() && fs::rename(&tmp, &path).is_err() {
        let _ = fs::write(&path, &encoded);
        let _ = fs::remove_file(&tmp);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SafeModeDecision {
    pub(crate) enabled: bool,
    pub(crate) consecutive_crashes: u32,
    pub(crate) explicit_flag: bool,
}

/// 在桌面端启动开始时记录脏状态并判断是否需要进入崩溃安全模式：
/// - 命令行传入 `--safe-mode` 或环境变量 `DRAMATICER_SAFE_MODE=1` 强制进入；
/// - 连续两次以上未正常退出（`dirty_shutdown == true`）自动进入安全模式。
pub(crate) fn begin_startup_and_check_safe_mode(
    data_dir: &Path,
    args: &[String],
    env_safe_mode: Option<&str>,
) -> SafeModeDecision {
    let explicit_flag = args.iter().any(|arg| arg == "--safe-mode")
        || matches!(
            env_safe_mode.map(str::trim),
            Some("1") | Some("true") | Some("TRUE")
        );
    let prev = load_crash_sentinel(data_dir);
    let next_crashes = if prev.dirty_shutdown {
        prev.consecutive_crashes.saturating_add(1)
    } else {
        0
    };
    save_crash_sentinel(
        data_dir,
        &CrashSentinel {
            consecutive_crashes: next_crashes,
            dirty_shutdown: true,
        },
    );
    SafeModeDecision {
        enabled: explicit_flag || next_crashes >= 2,
        consecutive_crashes: next_crashes,
        explicit_flag,
    }
}

/// 正常退出时清除脏关闭标记与连续崩溃计数。
pub(crate) fn mark_clean_shutdown(data_dir: &Path) {
    save_crash_sentinel(
        data_dir,
        &CrashSentinel {
            consecutive_crashes: 0,
            dirty_shutdown: false,
        },
    );
}

pub(crate) fn append_safe_mode_query(url: &str, safe_mode: bool) -> String {
    if !safe_mode {
        return url.to_string();
    }
    let sep = if url.contains('?') { '&' } else { '?' };
    format!("{url}{sep}safe_css=1&safe_mode=1")
}

pub(crate) fn is_supported_drop_filename(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.ends_with(".png")
        || lower.ends_with(".json")
        || lower.ends_with(".charx")
        || lower.ends_with(".jsonl")
        || lower.ends_with(".zip")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
        || lower.ends_with(".epub")
        || lower.ends_with(".txt")
}

pub(crate) fn collect_cli_open_paths(args: &[String]) -> Vec<PathBuf> {
    args.iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(PathBuf::from)
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(is_supported_drop_filename)
                && p.is_file()
        })
        .collect()
}

pub(crate) fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 {
            u32::from(chunk[1])
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            u32::from(chunk[2])
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub(crate) fn escape_json_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('"');
    for ch in raw.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub(crate) fn build_file_drop_eval_script(paths: &[PathBuf]) -> Option<String> {
    let mut payloads = Vec::new();
    for path in paths {
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !is_supported_drop_filename(file_name) {
            continue;
        }
        let Ok(meta) = fs::metadata(path) else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_DROP_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        let b64 = encode_base64(&bytes);
        let name_json = escape_json_string(file_name);
        payloads.push(format!("{{\"name\":{name_json},\"base64\":\"{b64}\"}}"));
    }
    if payloads.is_empty() {
        return None;
    }
    let mut script = String::from(
        "(function(){window.__DRAMATICER_DESKTOP_PENDING_DROPS__=window.__DRAMATICER_DESKTOP_PENDING_DROPS__||[];",
    );
    for payload in payloads {
        script.push_str(&format!(
            "var p={payload};window.__DRAMATICER_DESKTOP_PENDING_DROPS__.push(p);window.dispatchEvent(new CustomEvent('dramaticer:desktop-file-drop',{{detail:p}}));"
        ));
    }
    script.push_str("})();");
    Some(script)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_test_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let name = format!(
            "dramaticer-desktop-safe-test-{tag}-{}-{stamp}",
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
    fn consecutive_crashes_and_explicit_flag_trigger_safe_mode() {
        let dir = make_temp_test_dir("sentinel");
        let args_normal = vec!["Dramaticer.exe".to_string()];
        let args_safe = vec!["Dramaticer.exe".to_string(), "--safe-mode".to_string()];

        // 首次启动：dirty_shutdown 为 false -> 不进入安全模式
        let first = begin_startup_and_check_safe_mode(&dir, &args_normal, None);
        assert!(!first.enabled);
        assert_eq!(first.consecutive_crashes, 0);

        // 未正常退出再次启动：第 1 次崩溃 -> 仍尝试正常恢复
        let second = begin_startup_and_check_safe_mode(&dir, &args_normal, None);
        assert!(!second.enabled);
        assert_eq!(second.consecutive_crashes, 1);

        // 第 2 次连续崩溃后再启动 -> 触发安全模式
        let third = begin_startup_and_check_safe_mode(&dir, &args_normal, None);
        assert!(third.enabled);
        assert_eq!(third.consecutive_crashes, 2);

        // 正常退出后重置计数
        mark_clean_shutdown(&dir);
        let after_clean = begin_startup_and_check_safe_mode(&dir, &args_normal, None);
        assert!(!after_clean.enabled);
        assert_eq!(after_clean.consecutive_crashes, 0);

        // 显式参数立即进入安全模式
        let explicit = begin_startup_and_check_safe_mode(&dir, &args_safe, None);
        assert!(explicit.enabled);
        assert!(explicit.explicit_flag);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn drop_script_encodes_supported_files_and_skips_unsupported() {
        let dir = make_temp_test_dir("drop");
        let card_path = dir.join("hero.charx");
        let ignored_path = dir.join("notes.exe");
        fs::write(&card_path, b"PK\x03\x04test").unwrap();
        fs::write(&ignored_path, b"MZ").unwrap();

        assert!(is_supported_drop_filename("hero.PNG"));
        assert!(is_supported_drop_filename("backup.tar.gz"));
        assert!(!is_supported_drop_filename("malware.exe"));
        assert_eq!(encode_base64(b"Man"), "TWFu");

        let script = build_file_drop_eval_script(&[ignored_path, card_path])
            .expect("supported .charx should produce script");
        assert!(script.contains("dramaticer:desktop-file-drop"));
        assert!(script.contains("hero.charx"));
        assert!(!script.contains("notes.exe"));
        assert_eq!(
            append_safe_mode_query("http://127.0.0.1:18787", true),
            "http://127.0.0.1:18787?safe_css=1&safe_mode=1"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
