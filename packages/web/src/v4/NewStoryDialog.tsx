import type {
	CanonEventRecord,
	CanonStartingPage,
	StoryView,
} from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import {
	NewStoryCardStep,
	NewStoryChatStep,
	type NewStoryIntentCard,
	NewStoryModeSelector,
	NewStoryPackStep,
	NewStorySubTabs,
	resolveNewStoryCard,
} from "./NewStoryImportSteps";

export { resolveNewStoryCard, type NewStoryIntentCard };
import { buildFullStCompatPluginSwitches } from "../sandbox/CardFrontendBanner";
import {
	type CanonBookOption,
	type CanonIdentity,
	NewStoryCanonStep,
	NewStoryWorldStep,
	sortCanonTimeline,
} from "./NewStoryWorldSteps";
import { PersonaPicker, type PersonaSelection } from "./PersonaPicker";
import { readCardFile } from "./card-file";
import "./PresetLibrary.css";
import { PresetPicker, type PresetSelection } from "./PresetPicker";
import { errorText } from "./ui";

export type NewStoryMode =
	| "card"
	| "blank"
	| "canon"
	| "chat"
	| "pack"
	| "world";

/** 新建故事：导入角色卡、空白开局、原著开局、聊天记录、开放故事包或同世界开新局。 */
export function NewStoryDialog({
	onClose,
	initialMode = "card",
	initialFile = null,
	initialCanonBookId = null,
	initialWorldStoryId = null,
}: {
	readonly onClose: () => void;
	readonly initialMode?: NewStoryMode;
	readonly initialFile?: File | null;
	readonly initialCanonBookId?: string | null;
	readonly initialWorldStoryId?: string | null;
}) {
	const navigate = useNavigate();
	const [mode, setMode] = useState<NewStoryMode>(initialMode);
	const [title, setTitle] = useState("");
	const [card, setCard] = useState<File | null>(() =>
		initialMode === "card" ? initialFile : null,
	);
	const [worlds, setWorlds] = useState<readonly File[]>([]);
	const [preset, setPreset] = useState<PresetSelection>({ kind: "default" });
	const [autoEnableCardFrontend, setAutoEnableCardFrontend] = useState(false);
	const [autoEnableFullCardGameplay, setAutoEnableFullCardGameplay] =
		useState(false);
	const [persona, setPersona] = useState<PersonaSelection>({
		personaId: null,
		personaText: "",
	});
	const [packFile, setPackFile] = useState<File | null>(() =>
		initialMode === "pack" ? initialFile : null,
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const [canonBooks, setCanonBooks] = useState<
		readonly CanonBookOption[] | null
	>(null);
	const [canonBookId, setCanonBookId] = useState("");
	const [canonEvents, setCanonEvents] = useState<readonly CanonEventRecord[]>(
		[],
	);
	const [canonEventId, setCanonEventId] = useState<number | null>(null);
	const [canonPages, setCanonPages] = useState<readonly CanonStartingPage[]>(
		[],
	);
	const [canonLoading, setCanonLoading] = useState(false);
	const [identity, setIdentity] = useState<CanonIdentity>("canon");
	const [characterName, setCharacterName] = useState("");
	const [customName, setCustomName] = useState("");
	const [customPersona, setCustomPersona] = useState("");
	const [canonCard, setCanonCard] = useState<File | null>(null);
	const [chatFile, setChatFile] = useState<File | null>(() =>
		initialMode === "chat" ? initialFile : null,
	);
	const [chatCard, setChatCard] = useState<File | null>(null);

	const [worldStories, setWorldStories] = useState<readonly StoryView[] | null>(
		null,
	);
	const [worldLoading, setWorldLoading] = useState(false);
	const [worldStoryId, setWorldStoryId] = useState(initialWorldStoryId ?? "");
	const [includeWorldLore, setIncludeWorldLore] = useState(true);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape" && !busy) {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [busy, onClose]);

	// 只列出已经汇编过的原著；导入或汇编完成后重新打开弹窗会看到它们。
	useEffect(() => {
		if (mode !== "canon" || canonBooks !== null) return;
		let alive = true;
		setCanonLoading(true);
		void api
			.getCanonExtractionOverview()
			.then((view) => {
				if (!alive) return;
				const options = view.books
					.filter((item) => item.compilation?.status === "done")
					.map((item) => ({ id: item.book.id, title: item.book.title }));
				setCanonBooks(options);
				setCanonBookId((current) => {
					if (
						initialCanonBookId !== null &&
						options.some((item) => item.id === initialCanonBookId)
					) {
						return initialCanonBookId;
					}
					return current || (options[0]?.id ?? "");
				});
			})
			.catch((value: unknown) => {
				if (alive) setError(errorText(value));
			})
			.finally(() => {
				if (alive) setCanonLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [mode, canonBooks, initialCanonBookId]);

	// 同世界开新局：按需加载书架故事列表供选择来源世界。
	useEffect(() => {
		if (mode !== "world" || worldStories !== null) return;
		let alive = true;
		setWorldLoading(true);
		void api
			.listStories()
			.then((list) => {
				if (!alive) return;
				setWorldStories(list);
				setWorldStoryId((current) => {
					if (
						initialWorldStoryId !== null &&
						list.some((item) => item.id === initialWorldStoryId)
					) {
						return initialWorldStoryId;
					}
					if (current.length > 0 && list.some((item) => item.id === current)) {
						return current;
					}
					return list[0]?.id ?? "";
				});
			})
			.catch((value: unknown) => {
				if (alive) setError(errorText(value));
			})
			.finally(() => {
				if (alive) setWorldLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [mode, worldStories, initialWorldStoryId]);

	useEffect(() => {
		if (canonBookId === "") return;
		let alive = true;
		setCanonLoading(true);
		setCanonEvents([]);
		setCanonEventId(null);
		setCanonPages([]);
		void api
			.getCanonCompiled(canonBookId)
			.then((view) => {
				if (!alive) return;
				const events = sortCanonTimeline(view.events);
				setCanonEvents(events);
				setCanonEventId(events[0]?.id ?? null);
			})
			.catch((value: unknown) => {
				if (alive) setError(errorText(value));
			})
			.finally(() => {
				if (alive) setCanonLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [canonBookId]);

	useEffect(() => {
		const event = canonEvents.find((item) => item.id === canonEventId);
		if (canonBookId === "" || event === undefined) return;
		let alive = true;
		setCanonLoading(true);
		void api
			.getCanonCompiled(canonBookId, event.chapterOrdinal)
			.then((view) => {
				if (!alive) return;
				const pages = (view.pages ?? []).filter((page) => page.kind === "人物");
				setCanonPages(pages);
				setCharacterName((current) =>
					pages.some((page) => page.name === current)
						? current
						: (pages[0]?.name ?? ""),
				);
				if (pages.length === 0) setIdentity("custom");
			})
			.catch((value: unknown) => {
				if (alive) setError(errorText(value));
			})
			.finally(() => {
				if (alive) setCanonLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [canonBookId, canonEventId, canonEvents]);

	const presetFields = async (): Promise<{
		readonly presetJson?: string;
		readonly presetName?: string;
		readonly presetLibraryId?: string;
		readonly applyDefaultPreset?: boolean;
	}> => {
		if (preset.kind === "none") {
			return { applyDefaultPreset: false };
		}
		if (preset.kind === "library") {
			return { presetLibraryId: preset.presetId };
		}
		if (preset.kind === "file") {
			const presetJson = await preset.file.text();
			const presetName = preset.file.name.replace(/\.json$/i, "").trim();
			return {
				presetJson,
				...(presetName.length > 0 ? { presetName } : {}),
			};
		}
		return {};
	};

	const personaFields = (): {
		readonly personaId?: string;
		readonly persona?: string;
	} => {
		if (persona.personaId !== null) {
			return { personaId: persona.personaId };
		}
		const trimmed = persona.personaText.trim();
		return trimmed.length > 0 ? { persona: trimmed } : {};
	};

	const submitCanon = async () => {
		if (canonBookId === "") {
			setError("先选一本已汇编的原著");
			return;
		}
		if (canonEventId === null) {
			setError("先选开局事件");
			return;
		}
		if (identity === "canon" && characterName === "") {
			setError("先选一个扮演的原著人物");
			return;
		}
		if (identity === "custom" && customName.trim() === "") {
			setError("自创人物要填名字");
			return;
		}
		setBusy(true);
		try {
			const name = title.trim();
			const result = await api.startCanonStory({
				...(name.length === 0 ? {} : { title: name }),
				bookId: canonBookId,
				startEventId: canonEventId,
				identityKind: identity,
				playerName: identity === "canon" ? characterName : customName.trim(),
				...(identity === "custom"
					? persona.personaId !== null
						? { personaId: persona.personaId }
						: customPersona.trim().length > 0
							? { persona: customPersona }
							: {}
					: {}),
				...(canonCard === null ? {} : { card: await readCardFile(canonCard) }),
			});
			onClose();
			navigate(`/stories/${encodeURIComponent(result.story.id)}/play`, {
				state: { sessionZeroPrompt: true },
			});
		} catch (value) {
			setError(errorText(value));
			setBusy(false);
		}
	};

	const canSubmit =
		!busy &&
		!(
			mode === "canon" &&
			(canonLoading || canonBooks === null || canonBooks.length === 0)
		) &&
		!(
			mode === "world" &&
			(worldLoading ||
				worldStories === null ||
				worldStories.length === 0 ||
				worldStoryId === "")
		) &&
		!(mode === "card" && card === null) &&
		!(mode === "chat" && chatFile === null) &&
		!(mode === "pack" && packFile === null);

	const submit = async () => {
		if (!canSubmit) return;
		setError(null);
		if (mode === "canon") {
			await submitCanon();
			return;
		}
		if (mode === "card" && card === null) {
			setError("先选一张角色卡");
			return;
		}
		if (mode === "chat" && chatFile === null) {
			setError("先选一份聊天记录");
			return;
		}
		if (mode === "pack" && packFile === null) {
			setError("先选一个故事包文件（.dramaticer.zip）");
			return;
		}
		if (mode === "world" && worldStoryId === "") {
			setError("先选一个来源故事世界");
			return;
		}
		setBusy(true);
		try {
			const name = title.trim();
			if (mode === "world") {
				const result = await api.cloneStoryWorld(worldStoryId, {
					...(name.length > 0 ? { title: name } : {}),
					includeLore: includeWorldLore,
				});
				onClose();
				navigate(`/stories/${encodeURIComponent(result.story.id)}/play`, {
					state: { sessionZeroPrompt: true },
				});
				return;
			}
			const extraPersona = personaFields();
			if (mode === "pack" && packFile !== null) {
				const bytes = new Uint8Array(await packFile.arrayBuffer());
				const result = await api.importStoryPack(
					bytes,
					name.length > 0 ? name : undefined,
				);
				onClose();
				navigate(`/stories/${encodeURIComponent(result.story.id)}/play`);
				return;
			}
			const extraPreset = await presetFields();
			if (mode === "chat" && chatFile !== null) {
				const content = await chatFile.text();
				const parsedCard =
					chatCard === null ? undefined : await readCardFile(chatCard);
				const result = await api.importChat({
					...(name.length > 0 ? { title: name } : {}),
					content,
					...(parsedCard === undefined ? {} : { card: parsedCard }),
					...extraPersona,
					...extraPreset,
				});
				onClose();
				navigate(`/stories/${encodeURIComponent(result.story.id)}/play`);
				return;
			}
			if (mode === "card" && card !== null) {
				const parsedCard = await readCardFile(card);
				const parsedWorlds =
					worlds.length === 0
						? undefined
						: await Promise.all(worlds.map((file) => file.text()));
				const result = await api.createStoryFromCard({
					...(name.length > 0 ? { title: name } : {}),
					card: parsedCard,
					...(parsedWorlds === undefined ? {} : { worlds: parsedWorlds }),
					...extraPersona,
					...extraPreset,
				});
				if (
					(autoEnableCardFrontend || autoEnableFullCardGameplay) &&
					result.cardFrontend?.hasFrontend === true
				) {
					try {
						if (autoEnableFullCardGameplay) {
							const pluginsView = await api
								.getStoryPlugins(result.story.id)
								.catch(() => null);
							const switches = buildFullStCompatPluginSwitches(pluginsView);
							if (Object.keys(switches).length > 0) {
								await api.updateStoryPlugins(result.story.id, { switches });
							}
						}
						await api.trustSandboxPublicAssets(result.story.id, {
							enableSandbox: true,
						});
						if (autoEnableFullCardGameplay) {
							for (const cap of [
								"writeState",
								"mutateFloors",
								"sendMessage",
								"writeLore",
							] as const) {
								await api.updateSandboxCapability(result.story.id, cap, true);
							}
							await api.updateSandboxDynamicEval(result.story.id, true);
						}
					} catch {
						// 故事已创建，自动授权失败时不阻断进入故事页，可在设定页手动调整。
					}
				}
				onClose();
				navigate(`/stories/${encodeURIComponent(result.story.id)}/play`, {
					state: { sessionZeroPrompt: true },
				});
				return;
			}
			const story = await api.createStory({
				title: name.length > 0 ? name : "空白故事",
				...extraPersona,
				...extraPreset,
			});
			onClose();
			navigate(`/stories/${encodeURIComponent(story.id)}/play`, {
				state: { sessionZeroPrompt: true },
			});
		} catch (value) {
			setError(errorText(value));
			setBusy(false);
		}
	};

	const book = canonBooks?.find((item) => item.id === canonBookId) ?? null;
	const sourceWorldStory =
		worldStories?.find((item) => item.id === worldStoryId) ?? null;

	const presetSummary =
		preset.kind === "none"
			? "不使用预设"
			: preset.kind === "file"
				? preset.file.name
				: preset.kind === "library"
					? "预设库已选"
					: "默认预设";
	const personaSummary =
		persona.personaId !== null
			? "已选主角人设"
			: persona.personaText.trim().length > 0
				? "自定义人设"
				: "默认人设";

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在 window 上处理
		<div
			className="scrim"
			onClick={(event) => {
				if (event.target === event.currentTarget && !busy) onClose();
			}}
		>
			<dialog open className="dialog-host" aria-label="新建故事">
				<form
					className="dialog new-story"
					aria-label="新建故事"
					onSubmit={(event) => {
						event.preventDefault();
						void submit();
					}}
				>
					<header>
						<h2>新建故事</h2>
						<button
							type="button"
							className="btn ghost sm"
							aria-label="关闭"
							onClick={onClose}
							disabled={busy}
						>
							✕
						</button>
					</header>
					<div className="new-story-body">
						<NewStoryModeSelector
							mode={mode}
							onChangeMode={(next) => {
								setMode(next);
								setError(null);
							}}
						/>
						<div className="new-story-pane">
							<NewStorySubTabs
								mode={mode}
								onChangeMode={(next) => {
									setMode(next);
									setError(null);
								}}
							/>
							{mode === "card" ? (
								<NewStoryCardStep
									card={card}
									onChangeCard={setCard}
									worlds={worlds}
									onAddWorlds={(added) =>
										setWorlds((prev) => [...prev, ...added])
									}
									onRemoveWorld={(idx) =>
										setWorlds((prev) => prev.filter((_, i) => i !== idx))
									}
									autoEnableCardFrontend={autoEnableCardFrontend}
									onChangeAutoEnableCardFrontend={setAutoEnableCardFrontend}
									autoEnableFullCardGameplay={autoEnableFullCardGameplay}
									onChangeAutoEnableFullCardGameplay={
										setAutoEnableFullCardGameplay
									}
									busy={busy}
									onError={setError}
								/>
							) : null}
							{mode === "canon" ? (
								<NewStoryCanonStep
									canonBooks={canonBooks}
									canonBookId={canonBookId}
									onChangeCanonBookId={setCanonBookId}
									canonEvents={canonEvents}
									canonEventId={canonEventId}
									onChangeCanonEventId={setCanonEventId}
									canonPages={canonPages}
									canonLoading={canonLoading}
									identity={identity}
									onChangeIdentity={setIdentity}
									characterName={characterName}
									onChangeCharacterName={setCharacterName}
									customName={customName}
									onChangeCustomName={setCustomName}
									customPersona={customPersona}
									onChangeCustomPersona={setCustomPersona}
									persona={persona}
									onChangePersona={setPersona}
									canonCard={canonCard}
									onChangeCanonCard={setCanonCard}
									busy={busy}
									onError={setError}
									onOpenCanonLibrary={() => {
										onClose();
										navigate("/canon");
									}}
								/>
							) : null}
							{mode === "chat" ? (
								<NewStoryChatStep
									chatFile={chatFile}
									onChangeChatFile={setChatFile}
									chatCard={chatCard}
									onChangeChatCard={setChatCard}
									busy={busy}
									onError={setError}
								/>
							) : null}
							{mode === "pack" ? (
								<NewStoryPackStep
									packFile={packFile}
									onChangePackFile={setPackFile}
									busy={busy}
									onError={setError}
								/>
							) : null}
							{mode === "world" ? (
								<NewStoryWorldStep
									worldStories={worldStories}
									worldLoading={worldLoading}
									worldStoryId={worldStoryId}
									onChangeWorldStoryId={setWorldStoryId}
									includeWorldLore={includeWorldLore}
									onChangeIncludeWorldLore={setIncludeWorldLore}
									busy={busy}
								/>
							) : null}
							{mode === "card" || mode === "blank" || mode === "chat" ? (
								<details
									className="advanced"
									data-testid="new-story-optional-fold"
								>
									<summary>
										人设与预设（可选 · {presetSummary} · {personaSummary}）
									</summary>
									<PresetPicker
										value={preset}
										onChange={setPreset}
										disabled={busy}
									/>
									<PersonaPicker
										value={persona}
										onChange={setPersona}
										disabled={busy}
									/>
								</details>
							) : null}
							<label className="field">
								<span>标题</span>
								<input
									value={title}
									placeholder={
										mode === "card"
											? "留空则用卡的名字"
											: mode === "chat"
												? "留空则用记录里的角色名"
												: mode === "pack"
													? "留空则用故事包内标题"
													: mode === "world"
														? sourceWorldStory === null
															? "留空则自动命名"
															: `留空则用《${sourceWorldStory.title}（新局）》`
														: mode === "canon"
															? book === null
																? "留空则用书名"
																: `留空则用《${book.title}》`
															: "空白故事"
									}
									onChange={(event) => setTitle(event.target.value)}
									disabled={busy}
								/>
							</label>
							{error === null ? null : (
								<p className="v4err" role="alert">
									{error}
								</p>
							)}
						</div>
					</div>
					<footer className="new-story-footer">
						<button
							type="button"
							className="btn ghost sm new-story-studio-link"
							onClick={() => {
								onClose();
								navigate("/worldsmith");
							}}
							disabled={busy}
						>
							前往创世工坊 →
						</button>
						<div className="new-story-footer-acts">
							<button
								type="button"
								className="btn"
								onClick={onClose}
								disabled={busy}
							>
								取消
							</button>
							<button type="submit" className="btn gold" disabled={!canSubmit}>
								{busy ? "正在创建…" : "开始"}
							</button>
						</div>
					</footer>
				</form>
			</dialog>
		</div>
	);
}
