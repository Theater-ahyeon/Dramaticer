import type { FeatureTier, StoryFeatureSwitchView } from "@dramaticer/core";
import {
	MAX_STYLE_EXEMPLARS,
	MAX_STYLE_EXEMPLAR_CHARS,
	WRITING_DIAL_CATALOG,
	WRITING_DIAL_SWITCH_META,
} from "@dramaticer/core/writing";
import type {
	StoryCardDiffResult,
	StoryCardView,
	StoryFeatureStatsView,
	WritingView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { AdvancedSettings } from "./AdvancedSettings";
import { PluginConsole } from "./PluginConsole";
import { RecommendedWritingSettings } from "./RecommendedWritingSettings";
import { usePaletteCommands } from "./Shell";
import { StorySkillsSection } from "./StorySkillsSection";
import { TtsSettingsSection } from "./TtsSettingsSection";
import { WritingEntries } from "./WritingEntries";
import {
	Seg,
	Sw,
	sp,
	useAct,
	useHorizontalScrollAffordance,
	useLoad,
	useToast,
} from "./ui";

const VISIBLE_TABS = [
	["write", "常用配置"],
	["feat", "高级与兼容"],
] as const;

export function resolvePrefsTab(raw: string | null): "write" | "feat" | "adv" {
	if (raw === "create") return "write";
	if (raw === "compat") return "feat";
	if (raw === "write" || raw === "feat" || raw === "adv") return raw;
	return "write";
}

const DIAL_TITLE_OVERRIDE: Readonly<Record<string, string>> = {
	length: "篇幅",
};

const DIAL_SWITCH_OVERRIDE: Readonly<
	Record<string, { readonly title: string; readonly hint: string }>
> = {
	antiSycophancy: {
		title: "保持立场",
		hint: "角色保持独立立场与因果逻辑，不无条件顺从或迎合",
	},
	antiGrease: {
		title: "减少套话",
		hint: "以动作与细节表达情绪，减少套话与浮夸修辞",
	},
};

const SUB_PERSON_DIAL_IDS = new Set(["protagonistPerson", "characterPerson"]);

/** 设置页：写作选项、功能开关与档位、高级设置。 */
export function Prefs() {
	const { storyId = "" } = useParams();
	const [search, setSearch] = useSearchParams();
	const act = useAct();
	const toast = useToast();
	const tab = resolvePrefsTab(search.get("tab"));
	const plugins = useLoad(
		() => api.getStoryPlugins(storyId).catch(() => null),
		[storyId],
	);
	const isPureNativeProfile =
		plugins.data?.profileId === "next-gen-native" ||
		plugins.data?.profileId === "minimalist-pure-write";
	const writing = useLoad<WritingView>(
		() => api.get(sp(storyId, "/writing")),
		[storyId],
	);
	const features = useLoad(() => api.getStoryFeatures(storyId), [storyId]);
	const canon = useLoad(() => api.getStoryCanon(storyId), [storyId]);
	const stats = useLoad<StoryFeatureStatsView>(
		() => api.get(sp(storyId, "/features/stats")),
		[storyId],
	);
	const card = useLoad<StoryCardView>(
		() => api.get(sp(storyId, "/card")),
		[storyId],
	);
	const presetReport = useLoad(
		() => api.getPresetCompatReport(storyId).catch(() => null),
		[storyId],
	);
	const calibration = useLoad(
		() => api.getSessionZero(storyId).catch(() => null),
		[storyId],
	);
	const [exemplarDraft, setExemplarDraft] = useState<
		readonly { readonly key: number; readonly text: string }[]
	>([{ key: 1, text: "" }]);
	const exemplarKeyRef = useRef(2);
	const [entryPoint, setEntryPoint] = useState("");
	const [initialTension, setInitialTension] = useState("");
	const [boundaries, setBoundaries] = useState("");
	const [pendingCardUpgrade, setPendingCardUpgrade] = useState<{
		readonly payload: {
			readonly format: "png" | "json";
			readonly data: string;
		};
		readonly diff: StoryCardDiffResult;
	} | null>(null);
	const [applyingCardUpgrade, setApplyingCardUpgrade] = useState(false);
	const exemplarDirtyRef = useRef(false);
	const szDirtyRef = useRef(false);
	useEffect(() => {
		const data = calibration.data;
		if (data === null || data === undefined) return;
		if (!exemplarDirtyRef.current) {
			setExemplarDraft(
				data.exemplars.length > 0
					? data.exemplars.map((text) => ({
							key: exemplarKeyRef.current++,
							text,
						}))
					: [{ key: exemplarKeyRef.current++, text: "" }],
			);
		}
		if (!szDirtyRef.current) {
			setEntryPoint(data.sessionZero?.entryPoint ?? "");
			setInitialTension(data.sessionZero?.initialTension ?? "");
			setBoundaries(data.sessionZero?.boundaries ?? "");
		}
	}, [calibration.data]);
	const presetFile = useRef<HTMLInputElement | null>(null);
	const cardFile = useRef<HTMLInputElement | null>(null);
	const subtabsRef = useHorizontalScrollAffordance<HTMLDivElement>(tab);

	const setDial = (patch: Record<string, string | boolean>) =>
		act(
			() => api.call("PUT", sp(storyId, "/writing"), patch),
			() => {
				writing.reload();
				toast("已保存，下一楼生效");
			},
		);
	const setSwitch = (item: StoryFeatureSwitchView, value: unknown) =>
		act(
			() =>
				api.updateSettings(storyId, {
					featureSwitches: { [item.id]: value } as never,
				}),
			() => features.reload(),
		);
	const setTier = useCallback(
		(tier: FeatureTier) =>
			act(
				() =>
					api.updateSettings(storyId, {
						featureTier: tier,
						featureSwitches: null,
					}),
				() => {
					features.reload();
					toast(
						`已切换为「${
							{
								lite: "轻量",
								standard: "标准",
								immersive: "完整",
							}[tier]
						}」档位`,
					);
				},
			),
		[act, features.reload, storyId, toast],
	);

	usePaletteCommands(
		useCallback(
			() => [
				{ label: "档位 · 轻量", run: () => setTier("lite") },
				{ label: "档位 · 标准", run: () => setTier("standard") },
				{ label: "档位 · 完整", run: () => setTier("immersive") },
			],
			[setTier],
		),
	);

	let enabled = 0;
	for (const group of features.data?.groups ?? []) {
		for (const item of group.switches) {
			if (!item.wired) continue;
			const on = item.value !== false && item.value !== "off";
			if (!on) continue;
			enabled += 1;
		}
	}
	const visibleFeatureGroups = (features.data?.groups ?? [])
		.map((group) => ({
			...group,
			switches: group.switches.filter((item) => item.wired),
		}))
		.filter((group) => group.switches.length > 0);
	const isAdvancedLayer = tab === "feat" || tab === "adv";
	const visibleWritingEntriesCount = (writing.data?.entries ?? []).filter(
		(entry) => entry.scope !== "image_organizer",
	).length;
	const primaryDials = WRITING_DIAL_CATALOG.filter(
		(dial) => !SUB_PERSON_DIAL_IDS.has(dial.id),
	);
	const subPersonDials = WRITING_DIAL_CATALOG.filter((dial) =>
		SUB_PERSON_DIAL_IDS.has(dial.id),
	);
	const hasCustomSubPerson =
		writing.data !== null &&
		(writing.data.dials.protagonistPerson !== "inherit" ||
			writing.data.dials.characterPerson !== "third");

	return (
		<section data-view="prefs">
			<div className="vh">
				<div>
					<h1>故事设置</h1>
					<p>
						收敛为「常用配置」与「高级与兼容」两层，仅作用于本故事；模型连接与全局外观请在「全局设置」调整。
					</p>
				</div>
			</div>
			<div
				className="subtabs"
				role="tablist"
				aria-label="故事设置分页"
				ref={subtabsRef}
			>
				{VISIBLE_TABS.map(([id, label]) => (
					<button
						type="button"
						role="tab"
						key={id}
						aria-selected={id === "write" ? tab === "write" : isAdvancedLayer}
						onClick={() => setSearch({ tab: id })}
					>
						{label}
					</button>
				))}
			</div>

			{tab === "write" && writing.error !== null ? (
				<div className="v4err">
					<span>{writing.error}</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={writing.reload}
					>
						重试
					</button>
				</div>
			) : tab === "write" && writing.data === null ? (
				<p className="v4empty">正在读取写作设置…</p>
			) : null}

			{tab === "write" && writing.data !== null ? (
				<div id="dials" data-testid="prefs-zone-create">
					<PluginConsole storyId={storyId} modeOnly />
					<section
						id="prefs-anchor-audio"
						className="w0-story-audio"
						aria-labelledby="w0-story-audio-title"
						data-testid="story-audio-settings"
					>
						<div className="mem-between">
							<div>
								<h2 id="w0-story-audio-title">音频与朗读</h2>
								<p className="muted">
									独立设置本故事的朗读渠道、旁白与角色音色，无需开启视觉舞台。
								</p>
							</div>
						</div>
						<TtsSettingsSection storyId={storyId} />
					</section>
					<div className="grp feat-tier-bar">
						<div className="dial">
							<div>
								<h3>后台智能强度</h3>
								<p>
									控制每轮自动记忆整理、剧情推演与检索力度；切换后立即生效。
								</p>
							</div>
							<Seg<FeatureTier>
								label="后台智能强度"
								value={features.data?.tier ?? null}
								options={[
									{ v: "lite", label: "轻量" },
									{ v: "standard", label: "标准" },
									{ v: "immersive", label: "完整" },
								]}
								onChange={setTier}
							/>
						</div>
					</div>
					<div className="mem-between" style={{ marginBottom: 10 }}>
						<div>
							<h2 style={{ margin: 0, fontSize: "1em" }}>创作设置</h2>
							<p
								className="muted"
								style={{ margin: "2px 0 0", fontSize: "0.88em" }}
							>
								调节文风拨盘、示范段落、开局约定与预设风格。
							</p>
						</div>
					</div>
					{canon.data?.bound === null ||
					canon.data?.bound === undefined ? null : (
						<div className="dial" data-canon-settings="">
							<div>
								<h3>原著窗口</h3>
								<p>
									《{canon.data.bound.bookTitle}》当前演到「
									{canon.data.bound.currentEvent?.title ?? "—"}」。
									关掉「知道全书」时，人物页与世界索引只取游标之前的内容。
								</p>
							</div>
							<div className="stat" style={{ flexWrap: "wrap", gap: 8 }}>
								<span>允许模型知道全书</span>
								<Sw
									label="允许模型知道全书"
									checked={canon.data.bound.allowFullBookSpoilers}
									onChange={(value) =>
										act(
											() =>
												api.updateStoryCanonSettings(storyId, {
													allowFullBookSpoilers: value,
												}),
											() => canon.reload(),
										)
									}
								/>
								<Seg<string>
									small
									label="原著窗口内容"
									value={canon.data.bound.windowMode}
									options={[
										{ v: "summary_only", label: "概要" },
										{ v: "summary_voice", label: "概要+话术" },
										{ v: "full_text", label: "原文" },
									]}
									onChange={(value) =>
										act(
											() =>
												api.updateStoryCanonSettings(storyId, {
													windowMode: value as
														| "summary_only"
														| "summary_voice"
														| "full_text",
												}),
											() => canon.reload(),
										)
									}
								/>
							</div>
						</div>
					)}
					{primaryDials.map((dial) => {
						const title = DIAL_TITLE_OVERRIDE[dial.id] ?? dial.title;
						return (
							<div className="dial-wrap" key={dial.id}>
								<div className="dial">
									<div>
										<h3>
											{title}{" "}
											{writing.data?.overrides[dial.id] !== undefined &&
											writing.data.recommended !== null ? (
												<span className="pill gold">你调过</span>
											) : null}
										</h3>
										<p>{dial.hint}</p>
									</div>
									<Seg<string>
										label={title}
										value={String(writing.data?.dials[dial.id] ?? "")}
										options={dial.choices.map((choice) => ({
											v: choice.value,
											label: choice.label,
										}))}
										onChange={(value) => setDial({ [dial.id]: value })}
									/>
								</div>
								{dial.id === "person" ? (
									<details className="dial-more">
										<summary>
											更多称呼设置
											{hasCustomSubPerson ? (
												<span className="pill mute" style={{ marginLeft: 6 }}>
													已自定义
												</span>
											) : null}
										</summary>
										<div className="dial-more-body">
											{subPersonDials.map((sub) => (
												<div className="dial" key={sub.id}>
													<div>
														<h3>
															{sub.title}{" "}
															{writing.data?.overrides[sub.id] !== undefined &&
															writing.data.recommended !== null ? (
																<span className="pill gold">你调过</span>
															) : null}
														</h3>
														<p>{sub.hint}</p>
													</div>
													<Seg<string>
														label={sub.title}
														value={String(writing.data?.dials[sub.id] ?? "")}
														options={sub.choices.map((choice) => ({
															v: choice.value,
															label: choice.label,
														}))}
														onChange={(value) => setDial({ [sub.id]: value })}
													/>
												</div>
											))}
										</div>
									</details>
								) : null}
							</div>
						);
					})}
					<div className="dial">
						<div>
							<h3>替我行动</h3>
							<p>关掉后，角色不会替你说话或做决定</p>
						</div>
						<Sw
							label="替我行动"
							checked={writing.data.dials.actForMe === true}
							onChange={(value) => setDial({ actForMe: value })}
						/>
					</div>
					{WRITING_DIAL_SWITCH_META.map((item) => {
						const mapped = DIAL_SWITCH_OVERRIDE[item.id];
						const title = mapped?.title ?? item.title;
						const hint = mapped?.hint ?? item.hint;
						return (
							<div className="dial" key={item.id}>
								<div>
									<h3>{title}</h3>
									<p>{hint}</p>
								</div>
								<Sw
									label={title}
									checked={writing.data?.dials[item.id] === true}
									onChange={(value) => setDial({ [item.id]: value })}
								/>
							</div>
						);
					})}
					<div className="dial">
						<div>
							<h3>文风示范片段</h3>
							<p>
								最多 {MAX_STYLE_EXEMPLARS} 段、每段不超过{" "}
								{MAX_STYLE_EXEMPLAR_CHARS} 字，作为当前写作基调参考。
							</p>
							<div className="rows" style={{ marginTop: 8 }}>
								{exemplarDraft.map((snippet, index) => (
									<div key={snippet.key} style={{ display: "flex", gap: 6 }}>
										<textarea
											className="v4in"
											rows={2}
											style={{ flex: 1 }}
											maxLength={MAX_STYLE_EXEMPLAR_CHARS}
											value={snippet.text}
											placeholder={`示范片段 ${index + 1}`}
											onChange={(event) => {
												exemplarDirtyRef.current = true;
												const text = event.target.value;
												setExemplarDraft((prev) =>
													prev.map((item) =>
														item.key === snippet.key ? { ...item, text } : item,
													),
												);
											}}
										/>
										{exemplarDraft.length > 1 ? (
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => {
													exemplarDirtyRef.current = true;
													setExemplarDraft((prev) =>
														prev.filter((item) => item.key !== snippet.key),
													);
												}}
											>
												删
											</button>
										) : null}
									</div>
								))}
							</div>
							<div className="stat" style={{ marginTop: 6 }}>
								{exemplarDraft.length < MAX_STYLE_EXEMPLARS ? (
									<button
										type="button"
										className="btn sm"
										onClick={() => {
											exemplarDirtyRef.current = true;
											setExemplarDraft((prev) => [
												...prev,
												{ key: exemplarKeyRef.current++, text: "" },
											]);
										}}
									>
										新增片段
									</button>
								) : null}
								<button
									type="button"
									className="btn gold sm"
									onClick={() =>
										act(
											() =>
												api.updateWritingExemplars(
													storyId,
													exemplarDraft
														.map((item) => item.text.trim())
														.filter((item) => item.length > 0),
												),
											() => {
												exemplarDirtyRef.current = false;
												calibration.reload();
												toast("文风示范已保存");
											},
										)
									}
								>
									保存示范
								</button>
							</div>
						</div>
					</div>
					<div className="dial">
						<div>
							<h3>开局设定</h3>
							<p>可选：约定主角切入点、初始关系张力与创作边界。</p>
							<div className="rows" style={{ marginTop: 8, gap: 6 }}>
								<input
									className="v4in"
									aria-label="主角切入点"
									placeholder="主角切入点（例：以失忆调查员身份赴约）"
									value={entryPoint}
									onChange={(event) => {
										szDirtyRef.current = true;
										setEntryPoint(event.target.value);
									}}
								/>
								<input
									className="v4in"
									aria-label="初始关系张力"
									placeholder="初始关系张力（例：彼此试探但必须合作）"
									value={initialTension}
									onChange={(event) => {
										szDirtyRef.current = true;
										setInitialTension(event.target.value);
									}}
								/>
								<input
									className="v4in"
									aria-label="创作边界"
									placeholder="创作边界 / 避雷（可选）"
									value={boundaries}
									onChange={(event) => {
										szDirtyRef.current = true;
										setBoundaries(event.target.value);
									}}
								/>
							</div>
							<div className="stat" style={{ marginTop: 6 }}>
								<button
									type="button"
									className="btn gold sm"
									onClick={() =>
										act(
											() =>
												api.updateSessionZero(storyId, {
													entryPoint,
													initialTension,
													boundaries,
												}),
											() => {
												szDirtyRef.current = false;
												calibration.reload();
												toast("开局设定已保存");
											},
										)
									}
								>
									保存设定
								</button>
							</div>
						</div>
					</div>
					<div className="dial">
						<div>
							<h3>导入的预设</h3>
							<p>
								{writing.data.preset === null
									? "还没有导入预设。"
									: `「${writing.data.preset.name}」共 ${writing.data.preset.total} 条：${writing.data.preset.mapped} 条变成上面的选项，${writing.data.preset.packCount} 条成为写作条目。`}
							</p>
							<div className="stat">
								<button
									type="button"
									className="btn sm"
									onClick={() => presetFile.current?.click()}
								>
									导入预设文件
								</button>
								<input
									ref={presetFile}
									type="file"
									accept=".json,application/json"
									hidden
									onChange={async (event) => {
										const file = event.target.files?.[0];
										event.target.value = "";
										if (file === undefined) return;
										const text = await file.text();
										await act(
											() =>
												api.call("POST", sp(storyId, "/writing/preset"), {
													name: file.name.replace(/\.json$/i, ""),
													preset: text,
												}),
											() => {
												writing.reload();
												presetReport.reload();
												toast("预设已导入");
											},
										);
									}}
								/>
							</div>
							{presetReport.data !== null ? (
								<details
									className="compat-preset-report"
									data-testid="preset-compat-report"
									style={{ marginTop: 10 }}
								>
									<summary style={{ cursor: "pointer" }}>
										查看预设兼容报告（已映射{" "}
										{presetReport.data.nativeMappedEntries}、历史内嵌{" "}
										{presetReport.data.keptInHistoryEntries}、动态宏回退{" "}
										{presetReport.data.macroFallbackCount}、正则{" "}
										{presetReport.data.regexRulesCount}）
									</summary>
									<div
										className="muted"
										style={{ marginTop: 6, fontSize: "0.9em" }}
									>
										{presetReport.data.spresetDetected ? (
											<p>
												检测到 SPreset 扩展指令：
												{presetReport.data.directives.chatSquash
													? " 合并同角色消息"
													: ""}
												{presetReport.data.directives.macroNest
													? " 嵌套宏展开"
													: ""}
												{presetReport.data.directives.messageInjections > 0
													? ` 消息注入 ${presetReport.data.directives.messageInjections} 条`
													: ""}
												{presetReport.data.directives.regexBindings > 0
													? ` 正则绑定 ${presetReport.data.directives.regexBindings} 条`
													: ""}
											</p>
										) : null}
										{presetReport.data.conflicts.length > 0 ? (
											<ul>
												{presetReport.data.conflicts.map((c) => (
													<li key={c}>{c}</li>
												))}
											</ul>
										) : null}
										{presetReport.data.unresolvedMacros.length > 0 ? (
											<p>
												未识别宏：
												{presetReport.data.unresolvedMacros.join("、")}
											</p>
										) : null}
									</div>
								</details>
							) : null}
						</div>
						<div className="sw-row">
							<span className="num">文风包</span>
							<Sw
								label="文风包"
								checked={writing.data.dials.stylePack === true}
								disabled={
									writing.data.preset === null &&
									visibleWritingEntriesCount === 0
								}
								onChange={(value) => setDial({ stylePack: value })}
							/>
							{writing.data.preset === null &&
							visibleWritingEntriesCount === 0 ? (
								<span className="muted">导入预设或新建条目后可用</span>
							) : null}
						</div>
					</div>
					<WritingEntries
						storyId={storyId}
						entries={writing.data.entries ?? []}
						hasPreset={writing.data.preset !== null}
						onSaved={writing.reload}
					/>
					{card.data?.card !== null || !isPureNativeProfile ? (
						<div className="dial">
							<div>
								<h3>角色卡配置</h3>
								<p>
									{writing.data.recommended === null
										? "这张卡没有附带推荐写作选项。"
										: `这张卡带有推荐配置（你调整过 ${Object.keys(writing.data.overrides).length} 项）。`}
									{card.data?.card
										? ` 导入于 ${new Date(card.data.card.importedAt).toLocaleDateString()}。`
										: ""}
								</p>
								<div className="stat">
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => cardFile.current?.click()}
									>
										对比并升级卡
									</button>
									<input
										ref={cardFile}
										type="file"
										accept=".json,.png,application/json,image/png"
										hidden
										onChange={async (event) => {
											const file = event.target.files?.[0];
											event.target.value = "";
											if (file === undefined) return;
											const isPng = file.name.toLowerCase().endsWith(".png");
											let data: string;
											if (isPng) {
												const bytes = new Uint8Array(await file.arrayBuffer());
												let binary = "";
												for (const byte of bytes)
													binary += String.fromCharCode(byte);
												data = btoa(binary);
											} else {
												data = await file.text();
											}
											const payload = {
												format: (isPng ? "png" : "json") as "png" | "json",
												data,
											};
											try {
												const diff = await api.call<StoryCardDiffResult>(
													"POST",
													sp(storyId, "/card/diff"),
													{ card: payload },
												);
												if (diff.same) {
													setPendingCardUpgrade(null);
													toast("这张卡和故事正在用的是同一版");
													return;
												}
												setPendingCardUpgrade({ payload, diff });
											} catch (error) {
												toast(
													error instanceof Error
														? error.message
														: String(error),
												);
											}
										}}
									/>
								</div>
								{pendingCardUpgrade !== null ? (
									<section
										className="inline-warn-bar"
										aria-label="确认升级角色卡"
									>
										<div>
											<strong>检测到新版角色卡差异：</strong>
											<p className="muted">
												新增 {pendingCardUpgrade.diff.added.length} 条
												{pendingCardUpgrade.diff.added.length > 0
													? `（${pendingCardUpgrade.diff.added.slice(0, 5).join("、")}）`
													: ""}
												；改动 {pendingCardUpgrade.diff.changed.length} 条
												{pendingCardUpgrade.diff.changed.length > 0
													? `（${pendingCardUpgrade.diff.changed.slice(0, 5).join("、")}）`
													: ""}
												；移除 {pendingCardUpgrade.diff.removed.length}{" "}
												条。你手动改过的条目会保持不变。
											</p>
										</div>
										<span className="inline-confirm">
											<button
												type="button"
												className="btn ghost sm"
												disabled={applyingCardUpgrade}
												onClick={() => setPendingCardUpgrade(null)}
											>
												取消
											</button>
											<button
												type="button"
												className="btn gold sm"
												disabled={applyingCardUpgrade}
												onClick={() => {
													setApplyingCardUpgrade(true);
													void api
														.call("POST", sp(storyId, "/card/diff"), {
															card: pendingCardUpgrade.payload,
															apply: true,
														})
														.then(() => {
															setPendingCardUpgrade(null);
															writing.reload();
															card.reload();
															features.reload();
															toast("已升级到新版");
														})
														.catch((error: unknown) => {
															toast(
																error instanceof Error
																	? error.message
																	: String(error),
															);
														})
														.finally(() => setApplyingCardUpgrade(false));
												}}
											>
												{applyingCardUpgrade ? "升级中…" : "确认升级"}
											</button>
										</span>
									</section>
								) : null}
							</div>
							<RecommendedWritingSettings
								storyId={storyId}
								view={writing.data}
								dials={WRITING_DIAL_CATALOG}
								switches={WRITING_DIAL_SWITCH_META}
								onRestored={writing.reload}
							/>
							<button
								type="button"
								className="btn"
								disabled={Object.keys(writing.data.overrides).length === 0}
								onClick={() =>
									act(
										() => api.call("DELETE", sp(storyId, "/writing")),
										() => {
											writing.reload();
											features.reload();
											toast("已回到卡的推荐");
										},
									)
								}
							>
								回到推荐
							</button>
						</div>
					) : null}
					<StorySkillsSection key={storyId} storyId={storyId} />
				</div>
			) : null}

			{isAdvancedLayer ? (
				<div data-testid="prefs-zone-compat">
					<div className="mem-between" style={{ marginBottom: 10 }}>
						<div>
							<h2 style={{ margin: 0, fontSize: "1em" }}>兼容与扩展</h2>
							<p
								className="muted"
								style={{ margin: "2px 0 0", fontSize: "0.88em" }}
							>
								管理运行时方案、插件开关与 ST 兼容扩展能力。
							</p>
						</div>
						<div className="mem-row">
							<Link
								className="btn sm"
								to={`/stories/${storyId}/lore?codex=axioms`}
							>
								世界法则与设定
							</Link>
							<Link
								className="btn sm"
								to={`/stories/${storyId}/lore?tab=sandbox`}
							>
								脚本与权限
							</Link>
						</div>
					</div>
					{isPureNativeProfile ? (
						<details
							className="card"
							data-testid="prefs-compat-folded"
							style={{ padding: "10px 14px", marginBottom: 12 }}
						>
							<summary style={{ cursor: "pointer" }}>
								ST 兼容扩展区（当前为纯原生方案，已默认折叠）
							</summary>
							<p className="muted" style={{ margin: "8px 0" }}>
								纯原生方案默认关闭 ST
								兼容世界书与正则管线；如需查看导入条目、正则测试或沙箱权限，可前往设定页的兼容与扩展分页。
							</p>
							<div className="mem-row">
								<Link
									className="btn sm"
									to={`/stories/${storyId}/lore?tab=entries`}
								>
									查看兼容世界书条目
								</Link>
								<Link
									className="btn sm"
									to={`/stories/${storyId}/lore?tab=sandbox`}
								>
									打开脚本与权限
								</Link>
							</div>
						</details>
					) : null}
					<PluginConsole storyId={storyId} />
					{features.error !== null ? (
						<div className="v4err">
							<span>{features.error}</span>
							<button
								type="button"
								className="btn ghost sm"
								onClick={features.reload}
							>
								重试
							</button>
						</div>
					) : features.data === null ? (
						<p className="v4empty">正在读取功能开关…</p>
					) : (
						<div id="groups">
							{visibleFeatureGroups.map((group) => (
								<div className="grp" key={group.group}>
									<h2>{group.label}</h2>
									{group.switches.map((item) => {
										return (
											<div className="dial" key={item.id}>
												<div>
													<h3>{item.label}</h3>
													{item.description ? <p>{item.description}</p> : null}
													{stats.data?.uses[item.id] === undefined ? null : (
														<div className="stat">
															<span>{stats.data.uses[item.id]}</span>
														</div>
													)}
												</div>
												{item.kind === "toggle" ? (
													<Sw
														label={item.label}
														checked={item.value === true}
														onChange={(value) => setSwitch(item, value)}
													/>
												) : item.kind === "choice" ? (
													<Seg<string>
														small
														label={item.label}
														value={String(item.value)}
														options={item.choices.map((choice) => ({
															v: String(choice.value),
															label: choice.label,
														}))}
														onChange={(value) => setSwitch(item, value)}
													/>
												) : (
													<FeatureNumberInput
														item={item}
														onCommit={(value) => setSwitch(item, value)}
													/>
												)}
											</div>
										);
									})}
								</div>
							))}
						</div>
					)}
					<div className="total">
						<span className="num">已启用 {enabled} 项功能开关</span>
					</div>
					<details
						className="advanced"
						open={tab === "adv"}
						data-testid="prefs-advanced-fold"
					>
						<summary>底层生成参数（温度、长度、推理预算与上下文）</summary>
						<AdvancedSettings storyId={storyId} />
					</details>
				</div>
			) : null}
		</section>
	);
}

function FeatureNumberInput({
	item,
	onCommit,
}: {
	readonly item: StoryFeatureSwitchView;
	readonly onCommit: (value: number) => void;
}) {
	const [raw, setRaw] = useState(() => String(item.value));
	useEffect(() => setRaw(String(item.value)), [item.value]);
	return (
		<input
			className="v4in"
			style={{ width: 80 }}
			type="number"
			aria-label={item.label}
			min={item.minimum ?? undefined}
			max={item.maximum ?? undefined}
			value={raw}
			onChange={(ev) => setRaw(ev.target.value)}
			onBlur={() => {
				const v = Number(raw);
				if (!Number.isFinite(v)) setRaw(String(item.value));
				else if (v !== item.value) onCommit(v);
			}}
		/>
	);
}
