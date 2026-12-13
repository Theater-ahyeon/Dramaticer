use std::fs;
use std::path::{Path, PathBuf};

use crate::sidecar::ActiveTasksSummary;
use crate::window_state::parse_json_string;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum CloseAction {
    #[default]
    Quit,
    Tray,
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

    pub(crate) fn toggled(self) -> Self {
        match self {
            Self::Quit => Self::Tray,
            Self::Tray => Self::Quit,
        }
    }

    pub(crate) fn menu_label(self) -> &'static str {
        match self {
            Self::Tray => "关闭窗口时：最小化到托盘",
            Self::Quit => "关闭窗口时：直接退出",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct DesktopPrefs {
    pub(crate) close_action: CloseAction,
    pub(crate) preferred_port: Option<u16>,
    pub(crate) last_port: Option<u16>,
}

impl DesktopPrefs {
    pub(crate) fn to_json(self) -> String {
        let preferred = self
            .preferred_port
            .map(|p| p.to_string())
            .unwrap_or_else(|| "null".to_string());
        let last = self
            .last_port
            .map(|p| p.to_string())
            .unwrap_or_else(|| "null".to_string());
        format!(
            "{{\n  \"close_action\": \"{}\",\n  \"preferred_port\": {},\n  \"last_port\": {}\n}}\n",
            self.close_action.as_str(),
            preferred,
            last
        )
    }

    pub(crate) fn parse_json(text: &str) -> Option<Self> {
        let trimmed = text.trim();
        if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
            return None;
        }
        let raw_action = parse_json_string(trimmed, "close_action")?;
        let close_action = CloseAction::parse(raw_action)?;
        let preferred_port = crate::window_state::parse_json_u32(trimmed, "preferred_port")
            .and_then(|v| u16::try_from(v).ok())
            .filter(|&p| p > 0);
        let last_port = crate::window_state::parse_json_u32(trimmed, "last_port")
            .and_then(|v| u16::try_from(v).ok())
            .filter(|&p| p > 0);
        Some(Self {
            close_action,
            preferred_port,
            last_port,
        })
    }
}

pub(crate) fn desktop_prefs_path(data_dir: &Path) -> PathBuf {
    data_dir.join("desktop-prefs.json")
}

pub(crate) fn load_desktop_prefs(data_dir: &Path) -> DesktopPrefs {
    let path = desktop_prefs_path(data_dir);
    match fs::read_to_string(path) {
        Ok(content) => DesktopPrefs::parse_json(&content).unwrap_or_default(),
        Err(_) => DesktopPrefs::default(),
    }
}

pub(crate) fn save_desktop_prefs(data_dir: &Path, prefs: &DesktopPrefs) {
    let path = desktop_prefs_path(data_dir);
    let tmp = data_dir.join("desktop-prefs.json.tmp");
    let encoded = prefs.to_json();
    if fs::write(&tmp, &encoded).is_ok() && fs::rename(&tmp, &path).is_err() {
        let _ = fs::write(&path, &encoded);
        let _ = fs::remove_file(&tmp);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CloseWindowDecision {
    AllowClose,
    HideToTray,
    IgnorePendingConfirm,
    ConfirmActiveTasks,
}

pub(crate) fn resolve_close_window_decision(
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
    fn desktop_prefs_round_trip_corrupted_fallback_and_persistence() {
        assert_eq!(DesktopPrefs::default().close_action, CloseAction::Quit);
        assert_eq!(CloseAction::Tray.menu_label(), "关闭窗口时：最小化到托盘");
        assert_eq!(CloseAction::Quit.menu_label(), "关闭窗口时：直接退出");
        assert_eq!(CloseAction::Quit.toggled(), CloseAction::Tray);
        assert_eq!(CloseAction::Tray.toggled(), CloseAction::Quit);

        for action in [CloseAction::Quit, CloseAction::Tray] {
            let prefs = DesktopPrefs {
                close_action: action,
                preferred_port: Some(18787),
                last_port: Some(18788),
            };
            let encoded = prefs.to_json();
            assert_eq!(DesktopPrefs::parse_json(&encoded), Some(prefs));
        }

        // 宽松空白与格式变化应正常解析，损坏/非法值必须安全返回 None。
        assert_eq!(
            DesktopPrefs::parse_json(r#"{"close_action":"tray"}"#),
            Some(DesktopPrefs {
                close_action: CloseAction::Tray,
                preferred_port: None,
                last_port: None,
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
            preferred_port: Some(18787),
            last_port: Some(18787),
        };
        save_desktop_prefs(&dir, &tray_prefs);
        assert!(desktop_prefs_path(&dir).exists());
        assert!(!dir.join("desktop-prefs.json.tmp").exists());
        assert_eq!(load_desktop_prefs(&dir), tray_prefs);

        let quit_prefs = DesktopPrefs {
            close_action: CloseAction::Quit,
            preferred_port: None,
            last_port: Some(18789),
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
                    active_worldsmiths: 0,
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
                active_worldsmiths: 1,
            },
        );
        assert_eq!(quit_busy, CloseWindowDecision::ConfirmActiveTasks);
        assert_eq!(summary.total(), 3);

        let (quit_confirming, _) = resolve_close_window_decision(
            CloseAction::Quit,
            false,
            false,
            true,
            || ActiveTasksSummary {
                active_turns: 1,
                active_assistants: 0,
                active_worldsmiths: 0,
            },
        );
        assert_eq!(quit_confirming, CloseWindowDecision::IgnorePendingConfirm);
    }
}
