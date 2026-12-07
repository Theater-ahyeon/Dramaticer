import type {
	BackgroundReplayResult,
	ImportAuditWarning,
	ImportCharacterCard,
	ImportChatResult,
	ImportStoryCounts,
	ImportStoryRequest,
	ImportStoryResult,
	MemoryRecomputeWikiResult,
} from "@dramaticer/protocol";
import {
	type ChangeEvent,
	type FormEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { CARD_FILE_ACCEPT, readCardFile } from "./card-file";
import { useShellActions } from "./shell-actions";
import { TLink, emitStoryMutated, sp } from "./ui";

export const CHAT_JSONL_ACCEPT =
	".jsonl,application/x-ndjson,application/jsonl,text/plain";

export interface ChatBackfillEstimate {
	readonly totalFloors: number;
	readonly assistantFloors: number;
	readonly userFloors: number;
	readonly systemFloors: number;
	readonly callsPerAssistantFloor: number;
	readonly estimatedCalls: number;
	readonly characterName: string | null;
	readonly parseError: string | null;
}

export interface ChatBackfillRunResult {
	readonly status: "committed" | "failed";
	readonly recomputedNodes: number;
	readonly wikiPageCount: number;
	readonly error?: string | null;
}

export interface ChatBackfillClient {
	replayBackground(
		storyId: string,
		request: { readonly startNodeId: string; readonly mode: "llm" },
	): Promise<BackgroundReplayResult>;
	recomputeWiki(storyId: string): Promise<MemoryRecomputeWikiResult>;
}

const DEFAULT_CHAT_BACKFILL_CLIENT: ChatBackfillClient = {
	replayBackground: (storyId, request) =>
		api.replayBackground(storyId, request),
	recomputeWiki: (storyId) =>
		api.call<MemoryRecomputeWikiResult>(
			"POST",
			sp(storyId, "/memory/wiki/recompute"),
			{},
		),
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 解析老存档 `.jsonl`，估算主路径楼层数、回复楼层数与补建记忆/百科所需后台调用次数。 */
export function estimateJsonlChatBackfill(
	content: string,
	callsPerAssistantFloor = 1,
): ChatBackfillEstimate {
	const multiplier = Math.max(1, Math.floor(callsPerAssistantFloor));
	const stripped = content.startsWith("\uFEFF") ? content.slice(1) : content;
	const rawLines = stripped.split(/\r?\n/);
	while (
		rawLines.length > 0 &&
		(rawLines[rawLines.length - 1]?.trim().length ?? 0) === 0
	) {
		rawLines.pop();
	}
	if (rawLines.length === 0) {
		return {
			totalFloors: 0,
			assistantFloors: 0,
			userFloors: 0,
			systemFloors: 0,
			callsPerAssistantFloor: multiplier,
			estimatedCalls: 0,
			characterName: null,
			parseError: "聊天记录文件为空",
		};
	}

	let header: Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(rawLines[0] ?? "");
		if (!isPlainRecord(parsed)) {
			return {
				totalFloors: 0,
				assistantFloors: 0,
				userFloors: 0,
				systemFloors: 0,
				callsPerAssistantFloor: multiplier,
				estimatedCalls: 0,
				characterName: null,
				parseError: "第 1 行不是合法的聊天头 JSON 对象",
			};
		}
		header = parsed;
	} catch {
		return {
			totalFloors: 0,
			assistantFloors: 0,
			userFloors: 0,
			systemFloors: 0,
			callsPerAssistantFloor: multiplier,
			estimatedCalls: 0,
			characterName: null,
			parseError: "第 1 行不是合法 JSON",
		};
	}

	const rawChar =
		typeof header.character_name === "string"
			? header.character_name.trim()
			: "";
	const characterName =
		rawChar.length > 0 && rawChar.toLowerCase() !== "unused" ? rawChar : null;

	let assistantFloors = 0;
	let userFloors = 0;
	let systemFloors = 0;
	for (let index = 1; index < rawLines.length; index += 1) {
		const line = rawLines[index] ?? "";
		let record: unknown;
		try {
			record = JSON.parse(line);
		} catch {
			return {
				totalFloors: 0,
				assistantFloors: 0,
				userFloors: 0,
				systemFloors: 0,
				callsPerAssistantFloor: multiplier,
				estimatedCalls: 0,
				characterName,
				parseError: `第 ${index + 1} 行不是合法 JSON`,
			};
		}
		if (!isPlainRecord(record)) {
			return {
				totalFloors: 0,
				assistantFloors: 0,
				userFloors: 0,
				systemFloors: 0,
				callsPerAssistantFloor: multiplier,
				estimatedCalls: 0,
				characterName,
				parseError: `第 ${index + 1} 行不是 JSON 对象`,
			};
		}
		const extra = isPlainRecord(record.extra) ? record.extra : null;
		const dramaticer =
			extra !== null && isPlainRecord(extra.dramaticer)
				? extra.dramaticer
				: null;
		if (dramaticer?.turnKind === "director_cue") {
			userFloors += 1;
		} else if (record.is_system === true) {
			systemFloors += 1;
		} else if (record.is_user === true) {
			userFloors += 1;
		} else {
			assistantFloors += 1;
		}
	}

	return {
		totalFloors: assistantFloors + userFloors + systemFloors,
		assistantFloors,
		userFloors,
		systemFloors,
		callsPerAssistantFloor: multiplier,
		estimatedCalls: assistantFloors * multiplier,
		characterName,
		parseError: null,
	};
}

/** 玩家点击确认后执行一次性导入记忆与百科回填（走豁免重放配额，不占用常规 2N 间隙预算）。 */
export async function runChatMemoryBackfill(
	storyId: string,
	startNodeId: string,
	client: ChatBackfillClient = DEFAULT_CHAT_BACKFILL_CLIENT,
): Promise<ChatBackfillRunResult> {
	const replay = await client.replayBackground(storyId, {
		startNodeId,
		mode: "llm",
	});
	if (replay.status !== "committed") {
		return {
			status: "failed",
			recomputedNodes: 0,
			wikiPageCount: 0,
			error: replay.error ?? "记忆与百科补建未完成，请稍后重试",
		};
	}
	const wiki = await client.recomputeWiki(storyId);
	return {
		status: "committed",
		recomputedNodes: replay.recomputedNodes,
		wikiPageCount: wiki.pages.length,
	};
}

/** 往已有故事里再导入角色卡/世界书/预设，或导入老存档 `.jsonl` 聊天记录并按需补建记忆与百科。 */
export function ImportInto({
	storyId,
	onDone,
}: {
	readonly storyId: string;
	readonly onDone: () => void;
}) {
	const { openInspector } = useShellActions();
	const [cardFile, setCardFile] = useState<ImportCharacterCard | null>(null);
	const [cardFileName, setCardFileName] = useState<string | null>(null);
	const [worlds, setWorlds] = useState<readonly string[]>([]);
	const [worldFileNames, setWorldFileNames] = useState<readonly string[]>([]);
	const [presetText, setPresetText] = useState<string | null>(null);
	const [presetFileName, setPresetFileName] = useState<string | null>(null);
	const [presetDone, setPresetDone] = useState<string | null>(null);
	const [chatText, setChatText] = useState<string | null>(null);
	const [chatFileName, setChatFileName] = useState<string | null>(null);
	const [chatEstimate, setChatEstimate] = useState<ChatBackfillEstimate | null>(
		null,
	);
	const [chatResult, setChatResult] = useState<{
		readonly imported: ImportChatResult;
		readonly estimate: ChatBackfillEstimate;
	} | null>(null);
	const [backfillBusy, setBackfillBusy] = useState(false);
	const [backfillElapsedSec, setBackfillElapsedSec] = useState(0);
	const [backfillResult, setBackfillResult] =
		useState<ChatBackfillRunResult | null>(null);
	const [backfillError, setBackfillError] = useState<unknown>(null);

	useEffect(() => {
		if (!backfillBusy) {
			setBackfillElapsedSec(0);
			return;
		}
		const startedAt = Date.now();
		setBackfillElapsedSec(0);
		const timer = window.setInterval(() => {
			setBackfillElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
		}, 1000);
		return () => {
			window.clearInterval(timer);
		};
	}, [backfillBusy]);

	const cardInputRef = useRef<HTMLInputElement | null>(null);
	const worldInputRef = useRef<HTMLInputElement | null>(null);
	const presetInputRef = useRef<HTMLInputElement | null>(null);
	const chatInputRef = useRef<HTMLInputElement | null>(null);
	const [reading, setReading] = useState(false);
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState<ImportStoryResult | null>(null);
	const [warnings, setWarnings] = useState<readonly ImportAuditWarning[]>([]);
	const [error, setError] = useState<unknown>(null);

	const onCardChange = async (
		event: ChangeEvent<HTMLInputElement>,
	): Promise<void> => {
		const file = event.target.files?.[0];
		setResult(null);
		setError(null);
		if (file === undefined) {
			setCardFile(null);
			setCardFileName(null);
			return;
		}
		setCardFileName(file.name);
		setReading(true);
		try {
			setCardFile(await readCardFile(file));
		} catch (value) {
			setCardFile(null);
			setError(value);
		} finally {
			setReading(false);
		}
	};

	const onWorldsChange = async (
		event: ChangeEvent<HTMLInputElement>,
	): Promise<void> => {
		const files = [...(event.target.files ?? [])];
		setResult(null);
		setError(null);
		if (files.length === 0) {
			setWorlds([]);
			setWorldFileNames([]);
			return;
		}
		setWorldFileNames(files.map((file) => file.name));
		setReading(true);
		try {
			setWorlds(await Promise.all(files.map((file) => file.text())));
		} catch (value) {
			setWorlds([]);
			setWorldFileNames([]);
			setError(value);
		} finally {
			setReading(false);
		}
	};

	const onPresetChange = async (
		event: ChangeEvent<HTMLInputElement>,
	): Promise<void> => {
		const file = event.target.files?.[0];
		setPresetDone(null);
		setError(null);
		if (file === undefined) {
			setPresetText(null);
			setPresetFileName(null);
			return;
		}
		setPresetFileName(file.name);
		setReading(true);
		try {
			setPresetText(await file.text());
		} catch (value) {
			setPresetText(null);
			setError(value);
		} finally {
			setReading(false);
		}
	};

	const onChatChange = async (
		event: ChangeEvent<HTMLInputElement>,
	): Promise<void> => {
		const file = event.target.files?.[0];
		setChatResult(null);
		setBackfillResult(null);
		setBackfillError(null);
		setError(null);
		if (file === undefined) {
			setChatText(null);
			setChatFileName(null);
			setChatEstimate(null);
			return;
		}
		setChatFileName(file.name);
		setReading(true);
		try {
			const text = await file.text();
			setChatText(text);
			setChatEstimate(estimateJsonlChatBackfill(text));
		} catch (value) {
			setChatText(null);
			setChatEstimate(null);
			setError(value);
		} finally {
			setReading(false);
		}
	};

	const hasSelection =
		cardFile !== null ||
		worlds.length > 0 ||
		presetText !== null ||
		chatText !== null;

	const clearCard = () => {
		setCardFile(null);
		setCardFileName(null);
		setError(null);
		if (cardInputRef.current !== null) cardInputRef.current.value = "";
	};

	const clearWorlds = () => {
		setWorlds([]);
		setWorldFileNames([]);
		setError(null);
		if (worldInputRef.current !== null) worldInputRef.current.value = "";
	};

	const clearPreset = () => {
		setPresetText(null);
		setPresetFileName(null);
		setError(null);
		if (presetInputRef.current !== null) presetInputRef.current.value = "";
	};

	const clearChat = () => {
		setChatText(null);
		setChatFileName(null);
		setChatEstimate(null);
		setChatResult(null);
		setBackfillResult(null);
		setBackfillError(null);
		setError(null);
		if (chatInputRef.current !== null) chatInputRef.current.value = "";
	};

	const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
		event.preventDefault();
		if (!hasSelection) {
			setError(
				new Error(
					"请先选择角色卡（PNG、JSON 或 CharX）、世界书（JSON）、预设（JSON）或聊天记录（JSONL）",
				),
			);
			return;
		}
		if (chatText !== null && worlds.length > 0 && cardFile === null) {
			setError(new Error("导入聊天记录时附带世界书需同时选择角色卡"));
			return;
		}
		setBusy(true);
		setError(null);
		setPresetDone(null);
		setBackfillResult(null);
		setBackfillError(null);
		try {
			if (chatText !== null) {
				const presetName = (presetFileName ?? "")
					.replace(/\.json$/i, "")
					.trim();
				const imported = await api.importChat({
					content: chatText,
					...(cardFile === null ? {} : { card: cardFile }),
					...(worlds.length === 0 ? {} : { worlds }),
					...(presetText === null
						? {}
						: {
								presetJson: presetText,
								...(presetName.length > 0 ? { presetName } : {}),
							}),
				});
				let callsPerFloor = 1;
				try {
					const features = await api.getStoryFeatures(imported.story.id);
					const scribeOn = features.groups.some((group) =>
						group.switches.some(
							(item) => item.id === "scribe" && item.value === true,
						),
					);
					callsPerFloor = scribeOn ? 1 : 2;
				} catch {
					callsPerFloor = 1;
				}
				const estimate = estimateJsonlChatBackfill(chatText, callsPerFloor);
				setResult(null);
				setChatResult({ imported, estimate });
				onDone();
				return;
			}
			if (cardFile !== null || worlds.length > 0) {
				const imported = await api.importCard(storyId, {
					...(cardFile === null ? {} : { card: cardFile }),
					...(worlds.length === 0 ? {} : { worlds }),
				} satisfies ImportStoryRequest);
				setResult(imported);
				try {
					const audit = await api.getImportAudit(storyId);
					setWarnings(audit.warnings ?? []);
				} catch {
					setWarnings([]);
				}
			}
			if (presetText !== null) {
				const name = (presetFileName ?? "预设").replace(/\.json$/i, "");
				await api.call(
					"POST",
					`/api/stories/${encodeURIComponent(storyId)}/writing/preset`,
					{ name, preset: presetText },
				);
				setPresetDone(name);
			}
			onDone();
		} catch (value) {
			setError(value);
		} finally {
			setBusy(false);
		}
	};

	const onStartChatBackfill = async (): Promise<void> => {
		if (chatResult === null || backfillBusy) return;
		const startNodeId = chatResult.imported.mainPathNodeIds[0];
		if (startNodeId === undefined) return;
		setBackfillBusy(true);
		setBackfillError(null);
		setBackfillResult(null);
		try {
			const outcome = await runChatMemoryBackfill(
				chatResult.imported.story.id,
				startNodeId,
			);
			if (outcome.status === "failed") {
				setBackfillError(new Error(outcome.error ?? "补建记忆与百科失败"));
				return;
			}
			setBackfillResult(outcome);
			emitStoryMutated(chatResult.imported.story.id);
			onDone();
		} catch (value) {
			setBackfillError(value);
		} finally {
			setBackfillBusy(false);
		}
	};

	const canBackfill =
		chatResult !== null &&
		chatResult.imported.mainPathNodeIds.length > 0 &&
		chatResult.estimate.assistantFloors > 0;

	return (
		<section className="import-into" aria-label="导入">
			<ErrorNotice error={error} />
			<form className="import-form" onSubmit={onSubmit}>
				<div className="import-field">
					<span>角色卡文件</span>
					<div className="file-pick">
						<input
							ref={cardInputRef}
							type="file"
							aria-label="角色卡文件"
							accept={CARD_FILE_ACCEPT}
							hidden
							onChange={onCardChange}
						/>
						<button
							type="button"
							className="btn sm"
							disabled={busy || reading}
							onClick={() => cardInputRef.current?.click()}
						>
							选择角色卡
						</button>
						<span className="file-pick-name muted">
							{cardFileName ?? "未选择文件"}
						</span>
						{cardFileName !== null ? (
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || reading}
								onClick={clearCard}
							>
								清除
							</button>
						) : null}
					</div>
				</div>
				<div className="import-field">
					<span>世界书文件（可多选）</span>
					<div className="file-pick">
						<input
							ref={worldInputRef}
							type="file"
							aria-label="世界书文件（可多选）"
							accept=".json,application/json"
							multiple
							hidden
							onChange={onWorldsChange}
						/>
						<button
							type="button"
							className="btn sm"
							disabled={busy || reading}
							onClick={() => worldInputRef.current?.click()}
						>
							选择世界书
						</button>
						<span className="file-pick-name muted">
							{worldFileNames.length === 0
								? "未选择文件"
								: worldFileNames.length === 1
									? worldFileNames[0]
									: `已选 ${worldFileNames.length} 个文件`}
						</span>
						{worldFileNames.length > 0 ? (
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || reading}
								onClick={clearWorlds}
							>
								清除
							</button>
						) : null}
					</div>
				</div>
				<div className="import-field">
					<span>预设文件（可选，JSON）</span>
					<div className="file-pick">
						<input
							ref={presetInputRef}
							type="file"
							aria-label="预设文件（可选）"
							accept=".json,application/json"
							hidden
							onChange={onPresetChange}
						/>
						<button
							type="button"
							className="btn sm"
							disabled={busy || reading}
							onClick={() => presetInputRef.current?.click()}
						>
							选择预设
						</button>
						<span className="file-pick-name muted">
							{presetFileName ?? "未选择文件"}
						</span>
						{presetFileName !== null ? (
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || reading}
								onClick={clearPreset}
							>
								清除
							</button>
						) : null}
					</div>
				</div>
				<div className="import-field">
					<span>聊天记录（.jsonl，导入为新故事）</span>
					<div className="file-pick">
						<input
							ref={chatInputRef}
							type="file"
							aria-label="聊天记录文件"
							accept={CHAT_JSONL_ACCEPT}
							hidden
							onChange={onChatChange}
						/>
						<button
							type="button"
							className="btn sm"
							disabled={busy || reading}
							onClick={() => chatInputRef.current?.click()}
						>
							选择聊天记录
						</button>
						<span className="file-pick-name muted">
							{chatFileName ?? "未选择文件"}
						</span>
						{chatFileName !== null ? (
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || reading}
								onClick={clearChat}
							>
								清除
							</button>
						) : null}
					</div>
					{chatEstimate !== null ? (
						chatEstimate.parseError !== null ? (
							<p className="v4err" style={{ marginTop: 6 }}>
								{chatEstimate.parseError}
							</p>
						) : (
							<p className="muted" style={{ marginTop: 6 }}>
								共 {chatEstimate.totalFloors} 楼（含{" "}
								{chatEstimate.assistantFloors}{" "}
								个回复楼层），导入后可按需补建记忆与百科，不会自动发起后台调用。
							</p>
						)
					) : null}
				</div>
				<button
					type="submit"
					className="btn gold sm"
					disabled={
						busy || reading || !hasSelection || chatEstimate?.parseError != null
					}
				>
					{busy ? "导入中…" : chatText !== null ? "导入聊天记录" : "导入"}
				</button>
			</form>
			{presetDone === null ? null : (
				<p className="muted" style={{ marginTop: 8 }}>
					已导入预设「{presetDone}」，可在「设置 › 写作」查看兼容报告。
				</p>
			)}
			{chatResult === null ? null : (
				<div className="import-result" data-testid="chat-import-result">
					<h2>已导入聊天记录：{chatResult.imported.story.title}</h2>
					<dl className="import-counts">
						<div>
							<dt>主路径楼层</dt>
							<dd>
								{chatResult.imported.mainPathNodeIds.length} 楼（共写入{" "}
								{chatResult.imported.nodeCount} 个节点）
							</dd>
						</div>
						<div>
							<dt>待补建楼层</dt>
							<dd>{chatResult.estimate.assistantFloors} 个回复楼层</dd>
						</div>
						<div>
							<dt>预估后台调用</dt>
							<dd>
								约 {chatResult.estimate.estimatedCalls}{" "}
								次模型调用（一次性导入豁免，不占用常规 2N 间隙预算）
							</dd>
						</div>
						<div>
							<dt>状态与注释</dt>
							<dd>
								状态变更 {chatResult.imported.stateDiffCount} 条 · 作者注释
								{chatResult.imported.authorNoteImported ? "已导入" : "无"}
							</dd>
						</div>
					</dl>
					{chatResult.imported.importedCard === undefined ? null : (
						<ImportCounts counts={chatResult.imported.importedCard} />
					)}
					<div
						className="stat"
						style={{ flexWrap: "wrap", gap: 8, marginTop: 10 }}
					>
						{canBackfill ? (
							<button
								type="button"
								className="btn gold sm"
								data-testid="chat-backfill-btn"
								disabled={backfillBusy}
								onClick={() => void onStartChatBackfill()}
							>
								{backfillBusy
									? "正在补建记忆与百科…"
									: backfillResult?.status === "committed"
										? "重新补建记忆与百科"
										: backfillError !== null
											? "重试补建记忆与百科"
											: `补建记忆与百科（约 ${chatResult.estimate.estimatedCalls} 次调用）`}
							</button>
						) : (
							<span className="muted">
								该聊天记录暂无需要提取的回复楼层，可直接打开故事。
							</span>
						)}
						<TLink
							className="btn sm"
							to={`/stories/${encodeURIComponent(chatResult.imported.story.id)}/memory`}
						>
							查看记忆与百科
						</TLink>
						<TLink
							className="btn ghost sm"
							to={`/stories/${encodeURIComponent(chatResult.imported.story.id)}/play`}
						>
							打开故事
						</TLink>
						<button
							type="button"
							className="btn ghost sm"
							onClick={openInspector}
						>
							打开检视器
						</button>
					</div>
					{canBackfill &&
					!backfillBusy &&
					backfillResult === null &&
					backfillError === null ? (
						<p className="muted" style={{ marginTop: 6 }}>
							导入默认不自动调用模型；确认后将逐楼提取事件、状态与百科，并归入一次性导入豁免配额。
						</p>
					) : null}
					{backfillBusy ? (
						<p
							className="muted"
							// biome-ignore lint/a11y/useSemanticElements: 状态提示段落
							role="status"
							data-testid="chat-backfill-progress"
							style={{ marginTop: 6 }}
						>
							正在补建记忆与百科：逐楼提取事件、状态并整理百科条目（预计约{" "}
							{chatResult.estimate.estimatedCalls} 次调用，已用{" "}
							{backfillElapsedSec} 秒）… 可先打开新故事记忆页查看进度。
						</p>
					) : null}
					{backfillResult?.status === "committed" ? (
						<p
							className="muted"
							// biome-ignore lint/a11y/useSemanticElements: 完成状态提示
							role="status"
							data-testid="chat-backfill-done"
							style={{ marginTop: 6 }}
						>
							补建完成：已处理 {backfillResult.recomputedNodes} 楼，共整理出{" "}
							{backfillResult.wikiPageCount} 篇百科条目。
						</p>
					) : null}
					<ErrorNotice error={backfillError} />
				</div>
			)}
			{result === null ? null : (
				<div className="import-result">
					<h2>{result.cardName}</h2>
					<ImportCounts counts={result.imported} />
					{warnings.length > 0 ? (
						<aside
							className="v4err"
							aria-label="导入提示"
							data-testid="import-result-warnings"
						>
							<strong>导入提示：</strong>
							<ul>
								{warnings.map((w) => (
									<li key={w.code}>
										{w.title}：{w.message}
										{w.itemNames && w.itemNames.length > 0
											? `（${w.itemNames.join("、")}）`
											: ""}
									</li>
								))}
							</ul>
						</aside>
					) : null}
				</div>
			)}
		</section>
	);
}

function ImportCounts({ counts }: { readonly counts: ImportStoryCounts }) {
	const rows = [
		[
			"实体",
			`新建 ${counts.entities.created}、合并 ${counts.entities.merged}、别名 ${counts.entities.aliases}`,
		],
		[
			"世界书",
			`新增 ${counts.lore.inserted}、已有 ${counts.lore.existing}、跳过 ${counts.lore.skipped}`,
		],
		["事件", `新增 ${counts.events.inserted}、更新 ${counts.events.updated}`],
		[
			"NPC 议程",
			`新增 ${counts.npcAgendas.inserted}、更新 ${counts.npcAgendas.updated}`,
		],
		["剧情小品", `替换 ${counts.bits.replaced}`],
	];
	return (
		<>
			<dl className="import-counts">
				{rows.map(([label, value]) => (
					<div key={label}>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>
			{counts.dependencies.issues.length === 0 ? null : (
				<div>
					<h3>依赖问题</h3>
					<ul className="import-issues">
						{counts.dependencies.issues.map((issue) => (
							<li key={`${issue.kind}:${issue.name}:${issue.level}`}>
								{issue.level === "required" ? "必需：" : "建议："}
								{issue.message}
							</li>
						))}
					</ul>
				</div>
			)}
		</>
	);
}
