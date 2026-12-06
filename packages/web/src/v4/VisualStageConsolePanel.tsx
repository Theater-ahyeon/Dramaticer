import type { ImageWorkflowView } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { AdvancedImageSection } from "./AdvancedImageSection";
import { ImageSettings } from "./ImageSettings";
import { TtsSettingsSection } from "./TtsSettingsSection";
import {
	type ImageSettingsDraft,
	buildImageSettingsDraft,
	parseImageSettingsDraft,
} from "./image-form";
import {
	type FormFieldError,
	describeSettingsPath,
	settingsErrorsFromFailure,
} from "./settings-form";
import { useToast } from "./ui";

/**
 * 视觉舞台扩展控制台（按需懒加载）：仅在故事启用 `native.visual-stage` 后挂载，
 * 收拢画面整理参数（原「高级设置」内的生图段）以及人物视觉档案 / 服装 / 词库（原「改设定」内的生图段）。
 */
export function VisualStageConsolePanel({
	storyId,
}: {
	readonly storyId: string;
}) {
	const toast = useToast();
	const [draft, setDraft] = useState<ImageSettingsDraft | null>(null);
	const [workflows, setWorkflows] = useState<readonly ImageWorkflowView[]>([]);
	const [loadError, setLoadError] = useState<unknown>(null);
	const [errors, setErrors] = useState<readonly FormFieldError[]>([]);
	const [busy, setBusy] = useState(false);
	const [saved, setSaved] = useState(false);

	useEffect(() => {
		let active = true;
		setLoadError(null);
		setErrors([]);
		setSaved(false);
		void (async () => {
			try {
				const [settings, wfView] = await Promise.all([
					api.getSettings(storyId),
					api.getImageWorkflows(),
				]);
				if (!active) return;
				setDraft(buildImageSettingsDraft(settings.imageConfig));
				setWorkflows(wfView.workflows);
			} catch (error) {
				if (active) setLoadError(error);
			}
		})();
		return () => {
			active = false;
		};
	}, [storyId]);

	const saveImageSettings = (): void => {
		if (draft === null || busy) return;
		const parsed = parseImageSettingsDraft(draft);
		if (parsed.errors.length > 0) {
			setErrors(parsed.errors);
			setSaved(false);
			return;
		}
		setBusy(true);
		setErrors([]);
		setSaved(false);
		void api
			.updateSettings(storyId, { imageConfig: parsed.config })
			.then((updated) => {
				setDraft(buildImageSettingsDraft(updated.imageConfig));
				setSaved(true);
				toast("生图设置已保存");
			})
			.catch((error: unknown) => {
				setErrors(settingsErrorsFromFailure(error));
			})
			.finally(() => {
				setBusy(false);
			});
	};

	return (
		<div className="visual-stage-panel" data-testid="visual-stage-panel">
			<ErrorNotice error={loadError} />
			{draft !== null ? (
				<>
					<AdvancedImageSection
						storyId={storyId}
						image={draft}
						imageWorkflows={workflows}
						settingsBusy={busy}
						onUpdateImage={(patch) => {
							setDraft((previous) =>
								previous === null ? previous : { ...previous, ...patch },
							);
							setSaved(false);
						}}
						onError={(error) => setErrors(settingsErrorsFromFailure(error))}
					/>
					{errors.length > 0 ? (
						<ul className="settings-errors" role="alert">
							{errors.map((error, index) => (
								<li key={`${error.path}-${index}`}>
									{error.path.length === 0
										? error.message
										: `${describeSettingsPath(error.path)}：${error.message}`}
								</li>
							))}
						</ul>
					) : null}
					<div className="plan-toolbar">
						<button type="button" onClick={saveImageSettings} disabled={busy}>
							{busy ? "正在保存…" : "保存生图设置"}
						</button>
						{saved ? <span className="ledger-tag">已保存</span> : null}
					</div>
				</>
			) : loadError === null ? (
				<p className="muted">正在读取画面整理配置…</p>
			) : null}
			<ImageSettings storyId={storyId} />
			<TtsSettingsSection storyId={storyId} />
		</div>
	);
}
