import type {
	ApiOkResult,
	CharacterOutfit,
	StageModeStateView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { ImageZoom } from "../components/chat/ImageZoom";
import { narrowScreen } from "./play-session-types";
import { TLink, errorText, sp, useToast } from "./ui";

function normalizeOutfitKey(value: string): string {
	return value.trim().toLowerCase();
}

/** 按角色名筛选视觉档案中已配置的服装列表（按名称去重）。 */
export function outfitsForStageCharacter(
	outfits: readonly CharacterOutfit[],
	characterName: string,
): readonly CharacterOutfit[] {
	const key = normalizeOutfitKey(characterName);
	if (key === "") return [];
	const seen = new Set<string>();
	const matched: CharacterOutfit[] = [];
	for (const outfit of outfits) {
		if (normalizeOutfitKey(outfit.character) !== key) continue;
		const outfitKey = normalizeOutfitKey(outfit.name);
		if (outfitKey === "" || seen.has(outfitKey)) continue;
		seen.add(outfitKey);
		matched.push(outfit);
	}
	return matched;
}

/** 解析当前场景服装与候选服装列表之间的选中值。 */
export function resolveStageOutfitSelection(
	currentOutfit: string | null,
	charOutfits: readonly CharacterOutfit[],
): { readonly value: string; readonly customOption: string | null } {
	const current = currentOutfit?.trim() ?? "";
	if (current !== "") {
		const matched = charOutfits.find(
			(item) => normalizeOutfitKey(item.name) === normalizeOutfitKey(current),
		);
		if (matched !== undefined) {
			return { value: matched.name, customOption: null };
		}
		return { value: current, customOption: current };
	}
	const fallback =
		charOutfits.find((item) => item.isDefault) ?? charOutfits[0] ?? null;
	return { value: fallback?.name ?? "", customOption: null };
}

function stageCharacterMemoryTo(
	storyId: string,
	entityId: string | null,
): string {
	const base = `/stories/${encodeURIComponent(storyId)}/memory?tab=wiki`;
	return entityId ? `${base}&page=${encodeURIComponent(entityId)}` : base;
}

function defaultStageCompact(): boolean {
	return typeof window !== "undefined" &&
		typeof window.matchMedia === "function"
		? narrowScreen()
		: false;
}

export function StageModeView({
	storyId,
	dockTick,
	hasWorkflows,
	onClose,
	initialStage = null,
	initialOutfits = [],
	initialCompact,
}: {
	readonly storyId: string;
	readonly dockTick: number;
	readonly hasWorkflows: boolean;
	readonly onClose: () => void;
	readonly initialStage?: StageModeStateView | null;
	readonly initialOutfits?: readonly CharacterOutfit[];
	readonly initialCompact?: boolean;
}) {
	const toast = useToast();
	const [stage, setStage] = useState<StageModeStateView | null>(initialStage);
	const [outfits, setOutfits] =
		useState<readonly CharacterOutfit[]>(initialOutfits);
	const [switchingOutfitFor, setSwitchingOutfitFor] = useState<string | null>(
		null,
	);
	const [compactFolded, setCompactFolded] = useState<boolean>(
		() => initialCompact ?? defaultStageCompact(),
	);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [zoomImage, setZoomImage] = useState<{
		readonly src: string;
		readonly alt: string;
	} | null>(null);

	const loadStage = useCallback(async () => {
		try {
			const next = await api.getStoryStage(storyId);
			setStage(next);
			setError(null);
			if (next.enabled) {
				void api
					.getCharacterOutfits(storyId)
					.then((res) => setOutfits(res.outfits))
					.catch(() => {});
			} else {
				setOutfits([]);
			}
		} catch (err) {
			setError(errorText(err));
		}
	}, [storyId]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: dockTick 驱动落定回合后的无开销刷新
	useEffect(() => {
		void loadStage();
	}, [loadStage, dockTick]);

	useEffect(() => {
		if (stage?.pendingBackgroundJob !== true) return;
		const timer = window.setInterval(() => {
			void loadStage();
		}, 2000);
		return () => window.clearInterval(timer);
	}, [stage?.pendingBackgroundJob, loadStage]);

	const switchCharacterOutfit = async (
		characterName: string,
		nextOutfit: string,
	) => {
		const trimmed = nextOutfit.trim();
		if (trimmed === "" || switchingOutfitFor !== null) return;
		setSwitchingOutfitFor(characterName);
		setError(null);
		try {
			if (stage?.nodeId !== null && stage?.nodeId !== undefined) {
				await api.call<ApiOkResult>("POST", sp(storyId, "/memory/state"), {
					path: ["character", characterName, "outfit"],
					value: trimmed,
				});
			} else {
				const charKey = normalizeOutfitKey(characterName);
				const nextOutfits = outfits.map((item) =>
					normalizeOutfitKey(item.character) === charKey
						? {
								...item,
								isDefault:
									normalizeOutfitKey(item.name) === normalizeOutfitKey(trimmed),
							}
						: item,
				);
				const saved = await api.saveCharacterOutfits(storyId, nextOutfits);
				setOutfits(saved.outfits);
			}
			setStage((prev) =>
				prev === null
					? null
					: {
							...prev,
							characters: prev.characters.map((item) =>
								item.name === characterName
									? { ...item, outfit: trimmed }
									: item,
							),
						},
			);
			toast(`已将 ${characterName} 的服装切换为「${trimmed}」`);
			await loadStage();
		} catch (err) {
			const msg = errorText(err);
			setError(msg);
			toast(msg);
		} finally {
			setSwitchingOutfitFor(null);
		}
	};

	const triggerGenerateBackground = async () => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const res = await api.saveStoryStageBackground(storyId, {
				mode: "generate",
				...(stage?.sceneKey ? { sceneKey: stage.sceneKey } : {}),
				...(stage?.location ? { location: stage.location } : {}),
				...(stage?.moodTag ? { moodTag: stage.moodTag } : {}),
				...(stage?.nodeId ? { sourceNodeId: stage.nodeId } : {}),
			});
			toast(res.jobEnqueued ? "已排入舞台背景异步生成" : "舞台背景已更新");
			await loadStage();
		} catch (err) {
			const msg = errorText(err);
			setError(msg);
			toast(msg);
		} finally {
			setBusy(false);
		}
	};

	if (stage !== null && !stage.enabled) {
		return null;
	}

	const bg = stage?.activeBackground ?? null;
	const generating = busy || stage?.pendingBackgroundJob === true;
	const characters = stage?.characters ?? [];

	if (compactFolded) {
		return (
			<section
				className="stage-view is-compact"
				aria-label="舞台模式"
				data-testid="stage-mode-view"
			>
				<div className="stage-compact" data-testid="stage-compact-bar">
					<div className="stage-compact-main">
						{bg?.mediaUrl ? (
							<img
								className="stage-thumb"
								src={bg.mediaUrl}
								alt={bg.location || bg.sceneKey || "舞台背景"}
							/>
						) : null}
						<span className="stage-compact-title">
							{stage?.location || "舞台"}
						</span>
						{characters.slice(0, 4).map((char) => (
							<TLink
								key={char.name}
								className="pill mute stage-compact-char"
								to={stageCharacterMemoryTo(storyId, char.entityId)}
								aria-label={`查看 ${char.name} 的记忆`}
							>
								{char.name}
							</TLink>
						))}
						{characters.length > 4 ? (
							<span className="muted num">+{characters.length - 4}</span>
						) : null}
					</div>
					<div className="stage-actions">
						<button
							type="button"
							className="btn sm"
							aria-expanded={false}
							onClick={() => setCompactFolded(false)}
						>
							展开
						</button>
						<button type="button" className="btn ghost sm" onClick={onClose}>
							收起舞台
						</button>
					</div>
				</div>
			</section>
		);
	}

	return (
		<section
			className="stage-view"
			aria-label="舞台模式"
			data-testid="stage-mode-view"
		>
			<header className="stage-head">
				<div className="stage-meta">
					<h2 className="stage-title">舞台模式</h2>
					{stage?.location ? (
						<span className="pill mute">地点：{stage.location}</span>
					) : null}
					{stage?.weather ? (
						<span className="pill mute">天气：{stage.weather}</span>
					) : null}
					{stage?.atmosphere ? (
						<span className="pill mute">氛围：{stage.atmosphere}</span>
					) : null}
				</div>
				<div className="stage-actions">
					{hasWorkflows ? (
						<button
							type="button"
							className="btn sm"
							disabled={generating}
							onClick={() => void triggerGenerateBackground()}
						>
							{generating ? "生成背景中…" : "生成背景"}
						</button>
					) : null}
					<button
						type="button"
						className="btn ghost sm"
						aria-expanded={true}
						onClick={() => setCompactFolded(true)}
					>
						折叠
					</button>
					<button type="button" className="btn ghost sm" onClick={onClose}>
						收起舞台
					</button>
				</div>
			</header>

			{error !== null ? (
				<p className="v4err" role="alert">
					{error}
				</p>
			) : null}

			<div className="stage-backdrop">
				{bg?.mediaUrl ? (
					<button
						type="button"
						className="stage-zoom-btn"
						aria-label="查看大图背景"
						onClick={() =>
							setZoomImage({
								src: bg.mediaUrl ?? "",
								alt: bg.location || bg.sceneKey || "舞台背景",
							})
						}
					>
						<img
							src={bg.mediaUrl}
							alt={bg.location || bg.sceneKey || "舞台背景"}
						/>
					</button>
				) : (
					<div className="stage-empty">
						<span>
							{generating ? "正在后台绘制舞台背景…" : "暂无舞台背景图"}
						</span>
						{!hasWorkflows && !generating ? (
							<TLink className="btn ghost sm" to="/settings?section=visual">
								前往配置生图工作流 →
							</TLink>
						) : null}
					</div>
				)}
			</div>

			{stage?.sceneSummary ? (
				<div className="stage-summary">
					<span className="label">场次复盘</span>
					<p>{stage.sceneSummary}</p>
				</div>
			) : null}

			{stage !== null && stage.characters.length > 0 ? (
				<div className="stage-cast" aria-label="在场角色">
					{stage.characters.map((char) => {
						const charOutfits = outfitsForStageCharacter(outfits, char.name);
						const outfitLocked = char.lockedFields.includes("outfit");
						const outfitSelection =
							charOutfits.length >= 2
								? resolveStageOutfitSelection(char.outfit, charOutfits)
								: null;
						return (
							<article key={char.name} className="stage-char">
								<div className="stage-char-top">
									{char.portraitUrl ? (
										<button
											type="button"
											className="stage-portrait-btn"
											aria-label={`放大查看${char.name}的立绘`}
											onClick={() =>
												setZoomImage({
													src: char.portraitUrl ?? "",
													alt: `${char.name}的立绘`,
												})
											}
										>
											<img
												className="stage-portrait"
												src={char.portraitUrl}
												alt={`${char.name}的立绘`}
											/>
										</button>
									) : (
										<span className="stage-seal" aria-hidden="true">
											{char.name.slice(0, 1)}
										</span>
									)}
									<TLink
										className="stage-char-link"
										to={stageCharacterMemoryTo(storyId, char.entityId)}
										aria-label={`查看 ${char.name} 的记忆`}
									>
										<strong>{char.name}</strong>
										<span className="muted">记忆 →</span>
									</TLink>
								</div>
								<dl className="stage-char-info">
									{outfitSelection !== null ? (
										<div>
											<dt>衣着</dt>
											<dd>
												<select
													className="v4in"
													aria-label={`切换${char.name}的服装`}
													data-testid={`stage-outfit-select-${char.name}`}
													value={outfitSelection.value}
													disabled={
														outfitLocked || switchingOutfitFor === char.name
													}
													title={
														outfitLocked
															? "该角色在视觉档案中已锁定服装"
															: `切换${char.name}的当前场景服装`
													}
													style={{
														padding: "3px 8px",
														fontSize: "0.85rem",
														minHeight: 28,
														width: "100%",
													}}
													onChange={(event) => {
														const nextOutfit = event.target.value;
														if (nextOutfit === outfitSelection.value) return;
														void switchCharacterOutfit(char.name, nextOutfit);
													}}
												>
													{outfitSelection.customOption !== null ? (
														<option value={outfitSelection.customOption}>
															{outfitSelection.customOption}（当前）
														</option>
													) : null}
													{charOutfits.map((item) => (
														<option key={item.id} value={item.name}>
															{item.name}
														</option>
													))}
												</select>
											</dd>
										</div>
									) : char.outfit ? (
										<div>
											<dt>衣着</dt>
											<dd>{char.outfit}</dd>
										</div>
									) : null}
									{char.mood ? (
										<div>
											<dt>神态</dt>
											<dd>{char.mood}</dd>
										</div>
									) : null}
									{char.status ? (
										<div>
											<dt>状态</dt>
											<dd>{char.status}</dd>
										</div>
									) : null}
									{char.surfaceAttitude ? (
										<div>
											<dt>表面态度</dt>
											<dd>{char.surfaceAttitude}</dd>
										</div>
									) : null}
								</dl>
							</article>
						);
					})}
				</div>
			) : null}
			{zoomImage !== null ? (
				<ImageZoom
					src={zoomImage.src}
					alt={zoomImage.alt}
					onClose={() => setZoomImage(null)}
				/>
			) : null}
		</section>
	);
}
