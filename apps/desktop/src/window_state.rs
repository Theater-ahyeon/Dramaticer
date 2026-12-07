use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

pub(crate) const DEFAULT_WIN_WIDTH: u32 = 1280;
pub(crate) const DEFAULT_WIN_HEIGHT: u32 = 840;
pub(crate) const MIN_WIN_WIDTH: u32 = 900;
pub(crate) const MIN_WIN_HEIGHT: u32 = 620;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WindowState {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) x: Option<i32>,
    pub(crate) y: Option<i32>,
    pub(crate) maximized: bool,
    /// `x`/`y` 是否按虚拟桌面物理像素记录；旧版文件缺省为 false，以便平滑迁移。
    pub(crate) physical_position: bool,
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
pub(crate) struct MonitorRect {
    /// 显示器左上角在虚拟桌面中的物理像素坐标。
    pub(crate) x: i32,
    pub(crate) y: i32,
    /// 显示器物理像素宽高。
    pub(crate) width: u32,
    pub(crate) height: u32,
    /// 该显示器自身的 DPI 缩放因子（如 1.0 / 1.25 / 1.5 / 2.0）。
    pub(crate) scale_factor: f64,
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
    pub(crate) fn to_json(&self) -> String {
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

    pub(crate) fn parse_json(text: &str) -> Option<Self> {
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

    pub(crate) fn clamped_to_monitors(&self, monitors: &[MonitorRect]) -> Self {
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

pub(crate) fn parse_json_u32(text: &str, key: &str) -> Option<u32> {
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

pub(crate) fn parse_json_string<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let raw = find_json_field_value(text, key)?;
    let inner = raw.strip_prefix('"')?.strip_suffix('"')?;
    if inner.contains('"') || inner.contains('\\') {
        return None;
    }
    Some(inner)
}

fn window_state_path(data_dir: &Path) -> PathBuf {
    data_dir.join("window-state.json")
}

pub(crate) fn load_window_state(data_dir: &Path) -> WindowState {
    let path = window_state_path(data_dir);
    match fs::read_to_string(path) {
        Ok(content) => WindowState::parse_json(&content).unwrap_or_default(),
        Err(_) => WindowState::default(),
    }
}

pub(crate) fn save_window_state(data_dir: &Path, state: &WindowState) {
    let path = window_state_path(data_dir);
    let tmp = data_dir.join("window-state.json.tmp");
    if fs::write(&tmp, state.to_json()).is_ok() && fs::rename(&tmp, &path).is_err() {
        let _ = fs::write(&path, state.to_json());
        let _ = fs::remove_file(&tmp);
    }
}

pub(crate) struct WindowStateTracker {
    pub(crate) state: WindowState,
    pub(crate) last_saved: Instant,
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
}
