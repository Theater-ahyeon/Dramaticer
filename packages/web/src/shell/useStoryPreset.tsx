import type { StorySettings, WritingPresetDto } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";

export function useStoryPreset(
	storyId: string,
	settings: StorySettings | null,
	active = true,
) {
	const [presets, setPresets] = useState<readonly WritingPresetDto[]>([]);
	const [selection, select] = useState<string | null>(null);
	const [failedRequest, setFailedRequest] = useState<number | null>(null);
	const [retry, reload] = useState(0);
	const currentSettings = settings?.storyId === storyId ? settings : null;
	const boundId = currentSettings ? currentSettings.presetLibraryId : null;
	const ready = active && currentSettings !== null;
	useEffect(() => {
		if (!ready || !storyId) return;
		let cancelled = false;
		select(null);
		setPresets([]);
		setFailedRequest(null);
		api.listPresets().then(
			({ presets }) => {
				if (!cancelled) setPresets(presets);
			},
			() => {
				if (!cancelled) setFailedRequest(retry);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [ready, storyId, retry]);
	// 切换入口或重新套用时，以服务端确认的来源为准。没有来源的故事不能冒用全局默认。
	useEffect(() => {
		select(boundId ?? null);
	}, [boundId]);
	const current =
		boundId === undefined
			? (presets.find((p) => p.isDefault) ?? presets[0])
			: presets.find((p) => p.id === boundId);
	const selectedPresetId =
		selection !== null && presets.some((p) => p.id === selection)
			? selection
			: (current?.id ?? "");
	const apply = async () => {
		const detail = await api.getPreset(selectedPresetId);
		await api.applyStoryPreset(storyId, {
			preset: detail.rawJson,
			name: detail.name,
			presetLibraryId: selectedPresetId,
		});
		return { settings: await api.getSettings(storyId), name: detail.name };
	};
	const placeholder = currentSettings?.presetName
		? `${currentSettings.presetName}（故事副本）`
		: presets.length
			? "选择要套用的预设"
			: "暂无预设";
	const options = (
		<>
			{!current && <option value="">{placeholder}</option>}
			{presets.map((p) => (
				<option key={p.id} value={p.id}>
					{p.isDefault ? "★ " : ""}
					{p.name}
				</option>
			))}
		</>
	);
	const retryButton =
		failedRequest === retry ? (
			<button
				type="button"
				className="next-btn"
				onClick={() => reload((n) => n + 1)}
			>
				重新读取预设
			</button>
		) : null;
	return {
		selectedPresetId,
		select,
		options,
		apply,
		retryButton,
		available: ready && presets.length > 0,
	};
}
