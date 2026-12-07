import type {
	CanonEventRecord,
	CanonStartingPage,
	StoryView,
} from "@dramaticer/protocol";
import { type DragEvent, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { PersonaPicker, type PersonaSelection } from "./PersonaPicker";
import { CARD_FILE_ACCEPT, isCardFileName, readCardFile } from "./card-file";
import "./PresetLibrary.css";
import { PresetPicker, type PresetSelection } from "./PresetPicker";
import { Seg, errorText } from "./ui";

export type NewStoryMode =
	| "card"
	| "blank"
	| "canon"
	| "chat"
	| "pack"
	| "world";
type Identity = "canon" | "custom";

interface CanonBookOption {
	readonly id: string;
	readonly title: string;
}

function timeline(events: readonly CanonEventRecord[]): CanonEventRecord[] {
	return events
		.filter((event) => !event.isInterlude)
		.sort((left, right) => {
			const order =
				(left.timelineOrder ?? Number.MAX_SAFE_INTEGER) -
				(right.timelineOrder ?? Number.MAX_SAFE_INTEGER);
			if (order !== 0) return order;
			return (
				left.chapterOrdinal - right.chapterOrdinal ||
				left.paragraphStart - right.paragraphStart ||
				left.seq - right.seq
			);
		});
}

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
	const autoFrontendId = useId();
	const includeLoreId = useId();
	const [mode, setMode] = useState<NewStoryMode>(initialMode);
	const [title, setTitle] = useState("");
	const [card, setCard] = useState<File | null>(() =>
		initialMode === "card" ? initialFile : null,
	);
	const [worlds, setWorlds] = useState<readonly File[]>([]);
	const [preset, setPreset] = useState<PresetSelection>({ kind: "default" });
	const [autoEnableCardFrontend, setAutoEnableCardFrontend] = useState(false);
	const [persona, setPersona] = useState<PersonaSelection>({
		personaId: null,
		personaText: "",
	});
	const [packFile, setPackFile] = useState<File | null>(() =>
		initialMode === "pack" ? initialFile : null,
	);
	const [packDragging, setPackDragging] = useState(false);
	const packInput = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [dragging, setDragging] = useState(false);
	const cardInput = useRef<HTMLInputElement>(null);
	const worldInput = useRef<HTMLInputElement>(null);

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
	const [identity, setIdentity] = useState<Identity>("canon");
	const [characterName, setCharacterName] = useState("");
	const [customName, setCustomName] = useState("");
	const [customPersona, setCustomPersona] = useState("");
	const [canonCard, setCanonCard] = useState<File | null>(null);
	const [canonDragging, setCanonDragging] = useState(false);
	const canonCardInput = useRef<HTMLInputElement>(null);
	const [chatFile, setChatFile] = useState<File | null>(() =>
		initialMode === "chat" ? initialFile : null,
	);
	const [chatDragging, setChatDragging] = useState(false);
	const [chatCard, setChatCard] = useState<File | null>(null);
	const chatInput = useRef<HTMLInputElement>(null);
	const chatCardInput = useRef<HTMLInputElement>(null);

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
				const events = timeline(view.events);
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

	const onDrop = (event: DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setDragging(false);
		const files = [...event.dataTransfer.files];
		if (files.length === 0) return;
		const first = files.find((file) => isCardFileName(file.name));
		if (first !== undefined) {
			setCard(first);
			setError(null);
		} else {
			setError("角色卡仅支持 PNG、JSON 或 CharX 文件");
		}
	};

	const onCanonDrop = (event: DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setCanonDragging(false);
		const files = [...event.dataTransfer.files];
		if (files.length === 0) return;
		const first = files.find((file) => isCardFileName(file.name));
		if (first !== undefined) {
			setCanonCard(first);
			setError(null);
		} else {
			setError("叠加角色卡仅支持 PNG、JSON 或 CharX 文件");
		}
	};

	const onChatDrop = (event: DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setChatDragging(false);
		const files = [...event.dataTransfer.files];
		if (files.length === 0) return;
		const first = files.find((file) => /\.(jsonl|txt)$/i.test(file.name));
		if (first !== undefined) {
			setChatFile(first);
			setError(null);
		} else {
			setError("聊天记录仅支持 JSONL 或 TXT 文件");
		}
	};

	const onPackDrop = (event: DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setPackDragging(false);
		const files = [...event.dataTransfer.files];
		if (files.length === 0) return;
		const first = files.find((file) => /\.zip$/i.test(file.name));
		if (first !== undefined) {
			setPackFile(first);
			setError(null);
		} else {
			setError("故事包仅支持 .zip 文件");
		}
	};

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
					autoEnableCardFrontend &&
					result.cardFrontend?.hasFrontend === true
				) {
					try {
						await api.trustSandboxPublicAssets(result.story.id, {
							enableSandbox: true,
						});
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

	const selectedPage = canonPages.find((page) => page.name === characterName);
	const book = canonBooks?.find((item) => item.id === canonBookId) ?? null;
	const event = canonEvents.find((item) => item.id === canonEventId) ?? null;
	const sourceWorldStory =
		worldStories?.find((item) => item.id === worldStoryId) ?? null;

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
						<fieldset className="new-story-modes" aria-label="开局方式">
							{(
								[
									["card", "导入角色卡"],
									["blank", "空白开局"],
									["canon", "从原著开局"],
									["world", "同世界开新局"],
									["chat", "导入聊天记录"],
									["pack", "导入故事包"],
								] as const
							).map(([value, label]) => (
								<button
									key={value}
									type="button"
									className="new-story-mode-btn"
									aria-pressed={mode === value}
									onClick={() => {
										setMode(value);
										setError(null);
									}}
								>
									{label}
								</button>
							))}
						</fieldset>
						<div className="new-story-pane">
							{mode === "card" ? (
								<>
									<button
										type="button"
										className="dropzone"
										data-dragging={dragging ? "" : undefined}
										onClick={() => cardInput.current?.click()}
										onDragOver={(event) => {
											event.preventDefault();
											setDragging(true);
										}}
										onDragLeave={() => setDragging(false)}
										onDrop={onDrop}
										disabled={busy}
									>
										{card === null ? (
											<>
												<b>选择角色卡</b>
												<span>PNG、JSON 或 CharX，也可以拖到这里</span>
											</>
										) : (
											<>
												<b>{card.name}</b>
												<span>点击更换</span>
											</>
										)}
									</button>
									<input
										ref={cardInput}
										type="file"
										accept={CARD_FILE_ACCEPT}
										hidden
										aria-label="角色卡文件"
										onChange={(event) => {
											const file = event.target.files?.[0];
											event.target.value = "";
											if (file !== undefined) {
												setCard(file);
												setError(null);
											}
										}}
									/>
									{card !== null ? (
										<div className="new-story-file-row">
											<span className="muted">已选角色卡：{card.name}</span>
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => {
													setCard(null);
													setError(null);
												}}
												disabled={busy}
											>
												清除
											</button>
										</div>
									) : null}
									<div className="world-pick">
										<button
											type="button"
											className="btn sm"
											onClick={() => worldInput.current?.click()}
											disabled={busy}
										>
											添加世界书（可选）
										</button>
										<span className="muted">
											{worlds.length === 0 ? (
												"卡里自带的世界书会一起导入"
											) : (
												<span className="file-chip-list">
													{worlds.map((file, idx) => (
														<span
															key={`${file.name}-${idx}`}
															className="pill mute"
														>
															{file.name}
															<button
																type="button"
																className="chip-x"
																aria-label={`移除世界书 ${file.name}`}
																onClick={() =>
																	setWorlds((prev) =>
																		prev.filter((_, i) => i !== idx),
																	)
																}
															>
																×
															</button>
														</span>
													))}
												</span>
											)}
										</span>
										<input
											ref={worldInput}
											type="file"
											accept=".json,application/json"
											multiple
											hidden
											aria-label="世界书文件"
											onChange={(event) => {
												const added = [...(event.target.files ?? [])];
												if (added.length > 0) {
													setWorlds((prev) => [...prev, ...added]);
													setError(null);
												}
												event.target.value = "";
											}}
										/>
									</div>
									<label className="new-story-optin" htmlFor={autoFrontendId}>
										<input
											id={autoFrontendId}
											type="checkbox"
											checked={autoEnableCardFrontend}
											onChange={(event) =>
												setAutoEnableCardFrontend(event.target.checked)
											}
											disabled={busy}
										/>
										<span>
											卡片含前端界面时，导入后自动启用并放行图片与公共
											CDN（不放行网络请求接口）
										</span>
									</label>
								</>
							) : null}
							{mode === "canon" ? (
								<div className="canon-start">
									{canonBooks === null ? (
										<p className="muted">
											{canonLoading ? "正在读取原著…" : "正在准备原著列表…"}
										</p>
									) : canonBooks.length === 0 ? (
										<div className="welcome-actions">
											<p className="muted">还没有汇编过的原著。</p>
											<button
												type="button"
												className="btn sm"
												onClick={() => {
													onClose();
													navigate("/canon");
												}}
											>
												前往原著书架导入 →
											</button>
										</div>
									) : (
										<>
											<label className="field">
												<span>原著</span>
												<select
													aria-label="原著"
													value={canonBookId}
													onChange={(event) =>
														setCanonBookId(event.target.value)
													}
													disabled={busy}
												>
													{canonBooks.map((item) => (
														<option key={item.id} value={item.id}>
															{item.title}
														</option>
													))}
												</select>
											</label>
											<label className="field">
												<span>开局事件</span>
												<select
													aria-label="开局事件"
													value={
														canonEventId === null ? "" : String(canonEventId)
													}
													onChange={(event) => {
														const value = Number(event.target.value);
														setCanonEventId(
															Number.isInteger(value) && value > 0
																? value
																: null,
														);
													}}
													disabled={busy || canonEvents.length === 0}
												>
													{canonEvents.length === 0 ? (
														<option value="">没有主时间线事件</option>
													) : null}
													{canonEvents.map((item, index) => (
														<option key={item.id} value={String(item.id)}>
															{`${index + 1}. ${item.title}${
																item.isTurningPoint ? "（关键转折）" : ""
															}`}
														</option>
													))}
												</select>
											</label>
											{event === null ? null : (
												<p className="muted">
													第 {event.chapterOrdinal} 章 · {event.summary}
												</p>
											)}
											<Seg<Identity>
												label="扮演身份"
												value={identity}
												options={[
													{ v: "canon", label: "原著人物" },
													{ v: "custom", label: "自创人物" },
												]}
												onChange={setIdentity}
											/>
											{identity === "canon" ? (
												canonPages.length === 0 ? (
													<p className="muted">可以改用自创人物。</p>
												) : (
													<>
														<label className="field">
															<span>扮演人物</span>
															<select
																aria-label="扮演人物"
																value={characterName}
																onChange={(event) =>
																	setCharacterName(event.target.value)
																}
																disabled={busy}
															>
																{canonPages.map((page) => (
																	<option key={page.name} value={page.name}>
																		{page.name}
																	</option>
																))}
															</select>
														</label>
														{selectedPage === undefined ? null : (
															<p className="muted">
																{selectedPage.lead.length === 0
																	? "开局前还没有简介。"
																	: selectedPage.lead}
															</p>
														)}
													</>
												)
											) : (
												<>
													<label className="field">
														<span>扮演名字</span>
														<input
															value={customName}
															placeholder="你在这个故事里的名字"
															onChange={(event) =>
																setCustomName(event.target.value)
															}
															disabled={busy}
														/>
													</label>
													<PersonaPicker
														value={persona}
														allowInline={false}
														label="套用人设库（可选）"
														onChange={(next) => setPersona(next)}
														disabled={busy}
													/>
													{persona.personaId === null ? (
														<label className="field">
															<span>人设（可选）</span>
															<textarea
																value={customPersona}
																placeholder="身份与来历"
																rows={3}
																onChange={(event) =>
																	setCustomPersona(event.target.value)
																}
																disabled={busy}
															/>
														</label>
													) : null}
												</>
											)}
											<button
												type="button"
												className="dropzone"
												data-dragging={canonDragging ? "" : undefined}
												onClick={() => canonCardInput.current?.click()}
												onDragOver={(event) => {
													event.preventDefault();
													setCanonDragging(true);
												}}
												onDragLeave={() => setCanonDragging(false)}
												onDrop={onCanonDrop}
												disabled={busy}
											>
												{canonCard === null ? (
													<>
														<b>叠加角色卡（可选，提供文风与规则）</b>
														<span>PNG、JSON 或 CharX，也可以拖到这里</span>
													</>
												) : (
													<>
														<b>{canonCard.name}</b>
														<span>点击更换</span>
													</>
												)}
											</button>
											<input
												ref={canonCardInput}
												type="file"
												accept={CARD_FILE_ACCEPT}
												hidden
												aria-label="叠加角色卡文件"
												onChange={(event) => {
													const file = event.target.files?.[0];
													event.target.value = "";
													if (file !== undefined) {
														setCanonCard(file);
														setError(null);
													}
												}}
											/>
											{canonCard !== null ? (
												<div className="new-story-file-row">
													<span className="muted">
														已选叠加角色卡：{canonCard.name}
													</span>
													<button
														type="button"
														className="btn ghost sm"
														onClick={() => {
															setCanonCard(null);
															setError(null);
														}}
														disabled={busy}
													>
														清除
													</button>
												</div>
											) : null}
											<p className="muted">卡只提供文风与规则。</p>
										</>
									)}
								</div>
							) : null}
							{mode === "chat" ? (
								<>
									<button
										type="button"
										className="dropzone"
										data-dragging={chatDragging ? "" : undefined}
										onClick={() => chatInput.current?.click()}
										onDragOver={(event) => {
											event.preventDefault();
											setChatDragging(true);
										}}
										onDragLeave={() => setChatDragging(false)}
										onDrop={onChatDrop}
										disabled={busy}
									>
										{chatFile === null ? (
											<>
												<b>选择聊天记录</b>
												<span>JSONL 文件（.jsonl），也可以拖到这里</span>
											</>
										) : (
											<>
												<b>{chatFile.name}</b>
												<span>点击更换</span>
											</>
										)}
									</button>
									<input
										ref={chatInput}
										type="file"
										accept=".jsonl,.txt,application/x-ndjson,application/json"
										hidden
										aria-label="聊天记录文件"
										onChange={(event) => {
											const file = event.target.files?.[0];
											event.target.value = "";
											if (file !== undefined) {
												setChatFile(file);
												setError(null);
											}
										}}
									/>
									{chatFile !== null ? (
										<div className="new-story-file-row">
											<span className="muted">
												已选聊天记录：{chatFile.name}
											</span>
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => {
													setChatFile(null);
													setError(null);
												}}
												disabled={busy}
											>
												清除
											</button>
										</div>
									) : null}
									<div className="world-pick">
										<button
											type="button"
											className="btn sm"
											onClick={() => chatCardInput.current?.click()}
											disabled={busy}
										>
											叠加角色卡（可选）
										</button>
										<span className="muted">
											{chatCard === null
												? "同时导入卡内设定与世界书，保留聊天楼层"
												: chatCard.name}
										</span>
										{chatCard !== null ? (
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => setChatCard(null)}
												disabled={busy}
											>
												移除
											</button>
										) : null}
										<input
											ref={chatCardInput}
											type="file"
											accept={CARD_FILE_ACCEPT}
											hidden
											aria-label="聊天叠加角色卡文件"
											onChange={(event) => {
												const file = event.target.files?.[0];
												event.target.value = "";
												if (file !== undefined) setChatCard(file);
											}}
										/>
									</div>
								</>
							) : null}
							{mode === "pack" ? (
								<>
									<button
										type="button"
										className="dropzone"
										data-dragging={packDragging ? "" : undefined}
										onClick={() => packInput.current?.click()}
										onDragOver={(event) => {
											event.preventDefault();
											setPackDragging(true);
										}}
										onDragLeave={() => setPackDragging(false)}
										onDrop={onPackDrop}
										disabled={busy}
									>
										{packFile === null ? (
											<>
												<b>选择开放故事包</b>
												<span>.dramaticer.zip，也可拖到这里</span>
											</>
										) : (
											<>
												<b>{packFile.name}</b>
												<span>点击更换</span>
											</>
										)}
									</button>
									<input
										ref={packInput}
										type="file"
										accept=".zip,application/zip"
										hidden
										aria-label="故事包文件"
										onChange={(event) => {
											const file = event.target.files?.[0];
											event.target.value = "";
											if (file !== undefined) {
												setPackFile(file);
												setError(null);
											}
										}}
									/>
									{packFile !== null ? (
										<div className="new-story-file-row">
											<span className="muted">已选故事包：{packFile.name}</span>
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => {
													setPackFile(null);
													setError(null);
												}}
												disabled={busy}
											>
												清除
											</button>
										</div>
									) : null}
								</>
							) : null}
							{mode === "world" ? (
								<div className="canon-start">
									{worldStories === null ? (
										<p className="muted">
											{worldLoading ? "正在读取故事列表…" : "正在准备来源世界…"}
										</p>
									) : worldStories.length === 0 ? (
										<p className="muted">
											书架还没有可复用的故事，请先创建或导入一个故事。
										</p>
									) : (
										<>
											<label className="field">
												<span>来源故事世界</span>
												<select
													aria-label="来源故事世界"
													value={worldStoryId}
													onChange={(event) =>
														setWorldStoryId(event.target.value)
													}
													disabled={busy}
												>
													{worldStories.map((item) => (
														<option key={item.id} value={item.id}>
															{item.title}
															{(item.floors ?? 0) > 0
																? `（${item.floors} 楼）`
																: ""}
														</option>
													))}
												</select>
											</label>
											<label
												className="new-story-optin"
												htmlFor={includeLoreId}
											>
												<input
													id={includeLoreId}
													type="checkbox"
													checked={includeWorldLore}
													onChange={(event) =>
														setIncludeWorldLore(event.target.checked)
													}
													disabled={busy}
												/>
												<span>带入世界设定（保留原故事的世界书条目）</span>
											</label>
											<p className="muted">
												将完整复制该故事的世界公理、人物档案、关系图谱、封面立绘与开场包，并清空全部历史楼层与进度，开启同一世界的新故事。
											</p>
										</>
									)}
								</div>
							) : null}
							{mode === "card" || mode === "blank" || mode === "chat" ? (
								<>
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
								</>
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
