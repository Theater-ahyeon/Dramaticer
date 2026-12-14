import type {
	CharacterProfileDto,
	CharacterProfileExportDto,
} from "@dramaticer/protocol";
import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { NEXT_TESTIDS } from "../../lib/testids";
import { StudioDeleteConfirm } from "./StudioDeleteConfirm";
import { parseImportedCharacterProfiles } from "./studio-import-parsers";
import {
	STUDIO_RESOURCE_KEYS,
	downloadJson,
	fileToBase64,
	readErrorMessage,
	splitCsv,
	useStudioDeps,
	useStudioResource,
} from "./studio-store";

interface ProfilePayloadFields {
	readonly description: string;
	readonly personality: string;
	readonly scenario: string;
	readonly firstMes: string;
	readonly extra: Readonly<Record<string, unknown>>;
}

function parsePayload(raw: string): ProfilePayloadFields {
	try {
		const obj = JSON.parse(raw) as Record<string, unknown>;
		if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
			throw new Error("invalid");
		}
		const { description, personality, scenario, firstMes, first_mes, ...rest } =
			obj;
		return {
			description: typeof description === "string" ? description : "",
			personality: typeof personality === "string" ? personality : "",
			scenario: typeof scenario === "string" ? scenario : "",
			firstMes:
				typeof firstMes === "string"
					? firstMes
					: typeof first_mes === "string"
						? first_mes
						: "",
			extra: rest,
		};
	} catch {
		return {
			description: "",
			personality: "",
			scenario: "",
			firstMes: "",
			extra: {},
		};
	}
}

interface ProfileDraft {
	readonly id: string | null;
	readonly name: string;
	readonly folder: string;
	readonly tagsText: string;
	readonly favorite: boolean;
	readonly creatorNotes: string;
	readonly avatarMediaId: string | null;
	readonly description: string;
	readonly personality: string;
	readonly scenario: string;
	readonly firstMes: string;
	readonly extraPayload: Readonly<Record<string, unknown>>;
}

function emptyDraft(): ProfileDraft {
	return {
		id: null,
		name: "",
		folder: "",
		tagsText: "",
		favorite: false,
		creatorNotes: "",
		avatarMediaId: null,
		description: "",
		personality: "",
		scenario: "",
		firstMes: "",
		extraPayload: {},
	};
}

function toDraft(p: CharacterProfileDto): ProfileDraft {
	const fields = parsePayload(p.payloadJson);
	return {
		id: p.id,
		name: p.name,
		folder: p.folder ?? "",
		tagsText: p.tags.join(", "),
		favorite: p.favorite,
		creatorNotes: p.creatorNotes,
		avatarMediaId: p.avatarMediaId,
		description: fields.description,
		personality: fields.personality,
		scenario: fields.scenario,
		firstMes: fields.firstMes,
		extraPayload: fields.extra,
	};
}

/** 角色档案工作室：创建、编辑、头像上传、以此档案开新故事、JSON 导出与软删。 */
export function CharacterProfilesStudio() {
	const { api, store } = useStudioDeps();
	const navigate = useNavigate();
	const fetcher = useCallback(() => api.listCharacterProfiles(), [api]);
	const res = useStudioResource(STUDIO_RESOURCE_KEYS.profiles, fetcher);
	const profiles = res.data?.profiles ?? [];

	const [search, setSearch] = useState("");
	const [onlyFav, setOnlyFav] = useState(false);
	const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{
		text: string;
		error?: boolean;
	} | null>(null);

	const filtered = useMemo(() => {
		const q = search.trim().toLowerCase();
		return profiles.filter((p) => {
			if (onlyFav && !p.favorite) return false;
			if (!q) return true;
			return `${p.name} ${p.folder ?? ""} ${p.tags.join(" ")} ${p.creatorNotes}`
				.toLowerCase()
				.includes(q);
		});
	}, [profiles, search, onlyFav]);

	const selectProfile = (p: CharacterProfileDto) => {
		setDraft(toDraft(p));
		setNotice(null);
	};

	const handleSave = async () => {
		if (!draft.name.trim()) {
			setNotice({ text: "请填写角色名称", error: true });
			return;
		}
		setBusy(true);
		setNotice(null);
		const payloadJson = JSON.stringify({
			...draft.extraPayload,
			description: draft.description,
			personality: draft.personality,
			scenario: draft.scenario,
			firstMes: draft.firstMes,
		});
		const body = {
			name: draft.name.trim(),
			folder: draft.folder.trim() || null,
			tags: splitCsv(draft.tagsText),
			favorite: draft.favorite,
			creatorNotes: draft.creatorNotes,
			avatarMediaId: draft.avatarMediaId,
			payloadJson,
		};
		try {
			const saved =
				draft.id === null
					? await api.createCharacterProfile(body)
					: await api.updateCharacterProfile(draft.id, body);
			setDraft(toDraft(saved));
			store.invalidate(STUDIO_RESOURCE_KEYS.profiles, true);
			setNotice({ text: `已保存角色档案「${saved.name}」` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleAvatarUpload = async (file: File | null) => {
		if (!file) return;
		setBusy(true);
		setNotice(null);
		try {
			const contentBase64 = await fileToBase64(file);
			const uploaded = await api.uploadMediaBlob({
				contentBase64,
				mimeType: file.type || "image/png",
				kind: "avatar",
				filename: file.name,
			});
			setDraft((prev) => ({ ...prev, avatarMediaId: uploaded.blob.id }));
			setNotice({ text: "头像已上传，点击保存以绑定至角色档案" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleStartStory = async () => {
		if (!draft.id) return;
		setBusy(true);
		setNotice(null);
		try {
			const started = await api.startStoryFromProfile(draft.id, {
				title: draft.name.trim() || undefined,
			});
			navigate(`/stories/${encodeURIComponent(started.story.id)}/play`);
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleExport = () => {
		const target = draft.id
			? profiles.filter((p) => p.id === draft.id)
			: profiles;
		const payload: CharacterProfileExportDto = {
			version: 1,
			exportedAt: new Date().toISOString(),
			profiles: target,
		};
		downloadJson(
			draft.id ? `profile-${draft.name || draft.id}.json` : "profiles.json",
			payload,
		);
	};

	const handleImport = async (file: File | null) => {
		if (!file) return;
		setBusy(true);
		setNotice(null);
		try {
			const incoming = parseImportedCharacterProfiles(
				await file.text(),
				file.name,
			);
			let lastCreated: CharacterProfileDto | null = null;
			for (const item of incoming) {
				lastCreated = await api.createCharacterProfile(item);
			}
			store.invalidate(STUDIO_RESOURCE_KEYS.profiles, true);
			if (lastCreated) setDraft(toDraft(lastCreated));
			setNotice({ text: `已导入 ${incoming.length} 份角色档案` });
		} catch (err) {
			setNotice({ text: `导入失败：${readErrorMessage(err)}`, error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleDelete = async () => {
		if (!draft.id) return;
		setBusy(true);
		setNotice(null);
		try {
			await api.deleteCharacterProfile(draft.id);
			setDraft(emptyDraft());
			store.invalidate(STUDIO_RESOURCE_KEYS.profiles, true);
			setNotice({ text: "角色档案已移入回收站（软删）" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="studio-split" data-testid="studio-profiles">
			<section className="studio-card" aria-label="角色档案列表">
				<div className="studio-bar">
					<input
						className="studio-input studio-bar-grow"
						placeholder="搜索角色、标签或目录…"
						value={search}
						onChange={(e) => setSearch(e.target.value)}
					/>
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						onClick={() => {
							setDraft(emptyDraft());
							setNotice(null);
						}}
					>
						新建
					</button>
				</div>
				<div className="studio-bar">
					<label className="studio-check">
						<input
							type="checkbox"
							checked={onlyFav}
							onChange={(e) => setOnlyFav(e.target.checked)}
						/>
						仅收藏
					</label>
					<button type="button" className="studio-btn" onClick={handleExport}>
						导出 JSON
					</button>
					<label className="studio-btn">
						导入 JSON
						<input
							type="file"
							accept="application/json,.json"
							hidden
							disabled={busy}
							data-testid={NEXT_TESTIDS.studioProfilesImportInput}
							onChange={(e) => {
								const file = e.target.files?.[0] ?? null;
								e.target.value = "";
								void handleImport(file);
							}}
						/>
					</label>
				</div>
				<div className="studio-list">
					{filtered.length === 0 ? (
						<p className="studio-sub">
							{res.status === "loading"
								? "加载中…"
								: "暂无角色档案，点击「新建」创建"}
						</p>
					) : (
						filtered.map((p) => (
							<button
								key={p.id}
								type="button"
								className="studio-item"
								data-active={draft.id === p.id ? "true" : undefined}
								onClick={() => selectProfile(p)}
							>
								{p.avatarMediaId ? (
									<img
										className="studio-avatar"
										src={api.mediaBlobUrl(p.avatarMediaId, 96)}
										alt={p.name}
									/>
								) : null}
								<span className="studio-item-meta">
									<span className="studio-item-name">
										{p.favorite ? "★ " : ""}
										{p.name}
									</span>
									<span className="studio-item-sub">
										{p.folder ? `${p.folder} · ` : ""}
										{p.tags.join(" / ") || "未加标签"}
									</span>
								</span>
							</button>
						))
					)}
				</div>
			</section>

			<section className="studio-card" aria-label="角色档案编辑">
				{notice ? (
					<output
						className={
							notice.error ? "studio-notice studio-notice-err" : "studio-notice"
						}
					>
						{notice.text}
					</output>
				) : null}
				<div className="studio-bar">
					{draft.avatarMediaId ? (
						<img
							className="studio-avatar studio-avatar-lg"
							src={api.mediaBlobUrl(draft.avatarMediaId, 160)}
							alt={draft.name || "角色头像"}
						/>
					) : null}
					<label className="studio-btn">
						上传头像
						<input
							type="file"
							accept="image/png,image/jpeg,image/webp,image/gif"
							hidden
							onChange={(e) =>
								void handleAvatarUpload(e.target.files?.[0] ?? null)
							}
						/>
					</label>
					<label className="studio-check">
						<input
							type="checkbox"
							checked={draft.favorite}
							onChange={(e) =>
								setDraft((d) => ({ ...d, favorite: e.target.checked }))
							}
						/>
						收藏
					</label>
					<span className="studio-bar-grow" />
					{draft.id ? (
						<>
							<button
								type="button"
								className="studio-btn studio-btn-primary"
								disabled={busy}
								onClick={() => void handleStartStory()}
							>
								以此开新故事
							</button>
							<StudioDeleteConfirm
								targetId={draft.id}
								targetLabel={draft.name}
								disabled={busy}
								triggerTestId={NEXT_TESTIDS.studioProfilesDeleteBtn}
								confirmTestId={NEXT_TESTIDS.studioProfilesDeleteConfirm}
								cancelTestId={NEXT_TESTIDS.studioProfilesDeleteCancel}
								onConfirm={handleDelete}
							/>
						</>
					) : null}
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						disabled={busy}
						onClick={() => void handleSave()}
					>
						保存档案
					</button>
				</div>

				<div className="studio-grid">
					<label className="studio-field">
						角色名称
						<input
							className="studio-input"
							value={draft.name}
							onChange={(e) =>
								setDraft((d) => ({ ...d, name: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field">
						分类目录
						<input
							className="studio-input"
							value={draft.folder}
							onChange={(e) =>
								setDraft((d) => ({ ...d, folder: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field studio-field-full">
						标签（逗号分隔）
						<input
							className="studio-input"
							value={draft.tagsText}
							onChange={(e) =>
								setDraft((d) => ({ ...d, tagsText: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field studio-field-full">
						角色设定（Description）
						<textarea
							className="studio-textarea"
							value={draft.description}
							onChange={(e) =>
								setDraft((d) => ({ ...d, description: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field">
						性格特征（Personality）
						<textarea
							className="studio-textarea"
							value={draft.personality}
							onChange={(e) =>
								setDraft((d) => ({ ...d, personality: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field">
						初始场景（Scenario）
						<textarea
							className="studio-textarea"
							value={draft.scenario}
							onChange={(e) =>
								setDraft((d) => ({ ...d, scenario: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field studio-field-full">
						开场白（First Message）
						<textarea
							className="studio-textarea"
							value={draft.firstMes}
							onChange={(e) =>
								setDraft((d) => ({ ...d, firstMes: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field studio-field-full">
						创作者备注
						<textarea
							className="studio-textarea"
							value={draft.creatorNotes}
							onChange={(e) =>
								setDraft((d) => ({ ...d, creatorNotes: e.target.value }))
							}
						/>
					</label>
				</div>
			</section>
		</div>
	);
}
