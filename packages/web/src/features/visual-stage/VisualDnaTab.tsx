import {
	type CharacterVisualProfile,
	type CharacterVisualProfileRecord,
	VISUAL_LOCKED_FIELDS,
	VISUAL_LOCKED_FIELD_LABELS,
	type VisualLockedField,
	emptyVisualSlotGrid,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { ErrorNotice } from "../../components/ErrorNotice";
import { useToast } from "../../lib/toast";

function parseTagInput(raw: string): string[] {
	return raw
		.split(/[,，\n]+/)
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

function makeEmptyProfile(characterName: string): CharacterVisualProfile {
	return {
		character: characterName,
		base: ["1person"],
		defaultOutfit: "日常便服",
		outfitPath: null,
		negative: [],
		seed: null,
		backends: {},
		locked: false,
		lockedFields: [],
		slots: emptyVisualSlotGrid(),
	};
}

export interface VisualDnaTabProps {
	readonly storyId: string;
}

export function VisualDnaTab({ storyId }: VisualDnaTabProps) {
	const toast = useToast();
	const [records, setRecords] = useState<
		readonly CharacterVisualProfileRecord[]
	>([]);
	const [drafts, setDrafts] = useState<readonly CharacterVisualProfile[]>([]);
	const [selectedName, setSelectedName] = useState<string>("");
	const [newCharName, setNewCharName] = useState("");
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [generating, setGenerating] = useState(false);
	const [error, setError] = useState<unknown>(null);

	const loadProfiles = useCallback(async () => {
		if (!storyId) return;
		setLoading(true);
		setError(null);
		try {
			const res = await api.getVisualProfiles(storyId);
			setRecords(res.profiles);
			const nextDrafts = res.profiles.map((r) => ({
				...r.profile,
				lockedFields: [...(r.profile.lockedFields ?? [])],
			}));
			setDrafts(nextDrafts);
			setSelectedName((prev) =>
				prev && nextDrafts.some((p) => p.character === prev)
					? prev
					: (nextDrafts[0]?.character ?? ""),
			);
		} catch (err) {
			setError(err);
		} finally {
			setLoading(false);
		}
	}, [storyId]);

	useEffect(() => {
		void loadProfiles();
	}, [loadProfiles]);

	const selectedProfile = useMemo(
		() => drafts.find((p) => p.character === selectedName) ?? null,
		[drafts, selectedName],
	);

	const updateSelected = (
		updater: (cur: CharacterVisualProfile) => CharacterVisualProfile,
	) => {
		if (!selectedName) return;
		setDrafts((prev) =>
			prev.map((item) =>
				item.character === selectedName ? updater(item) : item,
			),
		);
	};

	const handleToggleLockedField = (field: VisualLockedField) => {
		updateSelected((cur) => {
			const existing = cur.lockedFields ?? [];
			const has = existing.includes(field);
			const nextFields = has
				? existing.filter((f) => f !== field)
				: [...existing, field];
			return { ...cur, lockedFields: nextFields };
		});
	};

	const handleAddCharacter = () => {
		const trimmed = newCharName.trim();
		if (!trimmed) return;
		if (drafts.some((d) => d.character === trimmed)) {
			setSelectedName(trimmed);
			setNewCharName("");
			return;
		}
		const created = makeEmptyProfile(trimmed);
		setDrafts((prev) => [...prev, created]);
		setSelectedName(trimmed);
		setNewCharName("");
	};

	const handleSaveAll = async () => {
		if (drafts.length === 0) return;
		setSaving(true);
		setError(null);
		try {
			const sanitized: CharacterVisualProfile[] = drafts.map((p) => ({
				...p,
				base: p.base.length > 0 ? p.base : ["portrait"],
				defaultOutfit: p.defaultOutfit.trim() || "日常便服",
				lockedFields: [...(p.lockedFields ?? [])],
				backends: {},
			}));
			const res = await api.saveVisualProfiles(storyId, sanitized);
			setRecords(res.profiles);
			setDrafts(
				res.profiles.map((r) => ({
					...r.profile,
					lockedFields: [...(r.profile.lockedFields ?? [])],
				})),
			);
			toast(`已保存 ${res.profiles.length} 份角色视觉档案与字段锁`);
		} catch (err) {
			setError(err);
		} finally {
			setSaving(false);
		}
	};

	const handleGenerateProfiles = async () => {
		setGenerating(true);
		setError(null);
		try {
			const res = await api.generateVisualProfiles(storyId);
			toast(`已入队视觉档案生成任务（#${res.jobId}），已锁定字段不会被覆盖`);
			await loadProfiles();
		} catch (err) {
			setError(err);
		} finally {
			setGenerating(false);
		}
	};

	const selectedSource =
		records.find((r) => r.character === selectedName)?.source ?? "player";

	return (
		<div className="next-stack" data-testid="visual-stage-dna-panel">
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-row">
					<input
						type="text"
						className="next-input"
						style={{ width: "160px" }}
						placeholder="新增角色名"
						aria-label="新增角色视觉档案名"
						value={newCharName}
						data-testid="visual-dna-new-name"
						onChange={(e) => setNewCharName(e.target.value)}
					/>
					<button
						type="button"
						className="next-btn"
						disabled={!newCharName.trim()}
						data-testid="visual-dna-add-btn"
						onClick={handleAddCharacter}
					>
						新增角色档案
					</button>
				</div>
				<div className="next-row">
					<button
						type="button"
						className="next-btn"
						disabled={generating}
						data-testid="visual-dna-generate-btn"
						onClick={() => void handleGenerateProfiles()}
					>
						{generating ? "生成中…" : "后台提取视觉 DNA"}
					</button>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={saving || drafts.length === 0}
						data-testid="visual-dna-save-btn"
						onClick={() => void handleSaveAll()}
					>
						{saving ? "保存中…" : "保存视觉档案"}
					</button>
				</div>
			</div>

			<ErrorNotice error={error} />

			{loading ? (
				<p className="next-muted">正在读取角色视觉档案…</p>
			) : drafts.length === 0 ? (
				<p className="next-muted">
					暂无角色视觉档案，可新增角色或点击「后台提取视觉 DNA」。
				</p>
			) : (
				<div className="vs-split">
					<div className="vs-list" aria-label="角色视觉档案列表">
						{drafts.map((prof) => (
							<button
								key={prof.character}
								type="button"
								className="vs-item-btn"
								data-selected={
									prof.character === selectedName ? "true" : undefined
								}
								data-testid={`visual-dna-char-${prof.character}`}
								onClick={() => setSelectedName(prof.character)}
							>
								<strong>{prof.character}</strong>
								<span className="next-muted">
									{prof.locked
										? "整卡锁定"
										: `锁定 ${prof.lockedFields?.length ?? 0} 项`}
								</span>
							</button>
						))}
					</div>

					{selectedProfile ? (
						<div className="next-stack" data-testid="visual-dna-editor">
							<div
								className="next-row"
								style={{ justifyContent: "space-between" }}
							>
								<strong>{selectedProfile.character}</strong>
								<span className="next-badge">来源：{selectedSource}</span>
							</div>

							<label className="vs-field-label">
								基础外貌 DNA 提示词（逗号分隔）
								<textarea
									className="next-textarea"
									rows={2}
									value={selectedProfile.base.join(", ")}
									data-testid="visual-dna-base-input"
									onChange={(e) => {
										const tags = parseTagInput(e.target.value);
										updateSelected((cur) => ({ ...cur, base: tags }));
									}}
								/>
							</label>

							<div className="next-row">
								<label className="vs-field-label" style={{ flex: "1 1 160px" }}>
									默认服装（defaultOutfit）
									<input
										type="text"
										className="next-input"
										value={selectedProfile.defaultOutfit}
										data-testid="visual-dna-outfit-input"
										onChange={(e) =>
											updateSelected((cur) => ({
												...cur,
												defaultOutfit: e.target.value,
											}))
										}
									/>
								</label>
								<label className="vs-field-label" style={{ width: "140px" }}>
									固定 Seed（可选）
									<input
										type="number"
										className="next-input"
										placeholder="随机"
										value={selectedProfile.seed ?? ""}
										data-testid="visual-dna-seed-input"
										onChange={(e) => {
											const raw = e.target.value.trim();
											const parsed =
												raw === "" ? null : Number.parseInt(raw, 10);
											updateSelected((cur) => ({
												...cur,
												seed:
													parsed !== null &&
													Number.isInteger(parsed) &&
													parsed >= 0
														? parsed
														: null,
											}));
										}}
									/>
								</label>
							</div>

							<label className="vs-field-label">
								负向排除标签（negative，逗号分隔）
								<input
									type="text"
									className="next-input"
									value={selectedProfile.negative.join(", ")}
									data-testid="visual-dna-negative-input"
									onChange={(e) => {
										const tags = parseTagInput(e.target.value);
										updateSelected((cur) => ({ ...cur, negative: tags }));
									}}
								/>
							</label>

							<label className="next-row" style={{ cursor: "pointer" }}>
								<input
									type="checkbox"
									checked={selectedProfile.locked}
									data-testid="visual-dna-locked-all"
									onChange={(e) =>
										updateSelected((cur) => ({
											...cur,
											locked: e.target.checked,
										}))
									}
								/>
								<span>整卡锁定（后台提取与换装不覆盖本角色任何视觉字段）</span>
							</label>

							<div className="next-stack" style={{ gap: "4px" }}>
								<span className="next-muted">
									细粒度字段锁（lockedFields · 锁定后后台不覆盖对应特征）：
								</span>
								<div className="vs-chip-row">
									{VISUAL_LOCKED_FIELDS.map((field) => {
										const pressed =
											selectedProfile.locked ||
											(selectedProfile.lockedFields?.includes(field) ?? false);
										return (
											<button
												key={field}
												type="button"
												className="vs-lock-chip"
												aria-pressed={pressed}
												disabled={selectedProfile.locked}
												data-testid={`visual-dna-lock-${field}`}
												onClick={() => handleToggleLockedField(field)}
											>
												{pressed ? "🔒 " : ""}
												{VISUAL_LOCKED_FIELD_LABELS[field]}
											</button>
										);
									})}
								</div>
							</div>
						</div>
					) : null}
				</div>
			)}
		</div>
	);
}
