import type {
	NodeCorrectRequest,
	NodeCorrectResult,
} from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { api, isAbortError, isCasConflictApiError } from "../api";
import { errorText, isImeComposing, useToast } from "./ui";

export type InlineRewriteMode = NonNullable<NodeCorrectRequest["mode"]>;

export const REPLACE_INTENT_PRESETS: readonly string[] = [
	"更有戏剧张力",
	"更克制细腻",
	"减少套话与浮夸",
	"放慢节奏增加细节",
	"更贴合角色口吻",
];

export const TRUNCATE_INTENT_PRESETS: readonly string[] = [
	"自然顺畅续写",
	"加深冲突转折",
	"切入角色对话",
	"留白收束本段",
];

export interface InlineRewritePanelProps {
	readonly storyId: string;
	readonly nodeId: string;
	readonly quote: string;
	readonly range?: { readonly start: number; readonly end: number };
	readonly mode: InlineRewriteMode;
	readonly casGuard: () => {
		readonly expectedHeadId?: string;
		readonly expectedRevision?: number;
	};
	readonly onBack: () => void;
	readonly onAccepted: () => void;
	readonly onReverted: () => void;
}

/**
 * Cursor 式原地浮窗精修面板（直接挂载于划选正文旁）：
 * - 快捷意图芯片一键填入或发送；
 * - 走 `api.streamCorrectNode` 实时展示阶段进度并支持随时中止；
 * - 完成后在原地渲染红/绿 Diff，支持一键「保留此版 / 再换一版 / 撤销改写」（严格 I4 兄弟节点）。
 */
export function InlineRewritePanel({
	storyId,
	nodeId,
	quote,
	range,
	mode,
	casGuard,
	onBack,
	onAccepted,
	onReverted,
}: InlineRewritePanelProps) {
	const toast = useToast();
	const [instruction, setInstruction] = useState("");
	const [persistWill, setPersistWill] = useState(false);
	const [running, setRunning] = useState(false);
	const [progressText, setProgressText] = useState("");
	const [result, setResult] = useState<NodeCorrectResult | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [reverting, setReverting] = useState(false);
	const abortRef = useRef<AbortController | null>(null);
	const activeNodeIdRef = useRef(nodeId);

	useEffect(() => {
		activeNodeIdRef.current = nodeId;
		return () => {
			abortRef.current?.abort();
		};
	}, [nodeId]);

	const presets =
		mode === "truncate_continue"
			? TRUNCATE_INTENT_PRESETS
			: REPLACE_INTENT_PRESETS;

	const runRewrite = async (overrideInstruction?: string) => {
		if (running || reverting) return;
		const text = (overrideInstruction ?? instruction).trim();
		if (mode === "replace" && text === "") return;
		const effectiveInstruction =
			text || (mode === "truncate_continue" ? "从此处继续重写后续发展" : "");

		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		setRunning(true);
		setError(null);
		setProgressText(
			mode === "truncate_continue" ? "正在从选段续写…" : "正在生成局部改写…",
		);

		try {
			let completed: NodeCorrectResult | null = null;
			const req: NodeCorrectRequest = {
				quote: quote.trim(),
				instruction: effectiveInstruction,
				mode,
				...(range === undefined ? {} : { range }),
				persistWill,
				...casGuard(),
			};
			if (typeof api.streamCorrectNode === "function") {
				for await (const ev of api.streamCorrectNode(
					activeNodeIdRef.current,
					req,
					controller.signal,
				)) {
					if (ev.event === "correct.progress") {
						setProgressText(ev.data.detail || ev.data.phase || "正在改写…");
					} else if (ev.event === "correct.completed") {
						completed = ev.data;
					} else if (ev.event === "correct.error") {
						throw new Error(ev.data.message || "改写失败");
					}
				}
			}
			if (completed === null) {
				completed = await api.correctNode(activeNodeIdRef.current, req);
			}
			setResult(completed);
			setProgressText("");
		} catch (err) {
			if (isAbortError(err)) {
				setProgressText("");
				toast("已中止改写");
				return;
			}
			if (isCasConflictApiError(err)) {
				setError("分支版本已变化，请刷新后重试");
				return;
			}
			setError(errorText(err));
		} finally {
			setRunning(false);
			if (abortRef.current === controller) abortRef.current = null;
		}
	};

	const revertToBefore = async (keepOpenForRetry: boolean) => {
		if (result === null || reverting) return;
		setReverting(true);
		setError(null);
		try {
			await api.setHead(storyId, result.beforeNodeId);
			activeNodeIdRef.current = result.beforeNodeId;
			setResult(null);
			if (keepOpenForRetry) {
				toast("已回退到原版本，可调整要求再换一版");
			} else {
				toast("已撤销本次改写");
				onReverted();
			}
		} catch (err) {
			setError(errorText(err));
		} finally {
			setReverting(false);
		}
	};

	if (result !== null) {
		return (
			<div
				className="sel-inline-rewrite"
				data-testid="inline-rewrite-diff"
				aria-label="改写差异预览"
			>
				<div className="sel-direct-head">
					<span className="muted">
						{mode === "truncate_continue"
							? "续写已生成新版本，确认是否保留"
							: "改写已生成新版本，确认差异"}
					</span>
				</div>
				<div className="sel-inline-diff">
					<del className="sel-inline-diff-del">{quote}</del>
					<ins className="sel-inline-diff-ins">{result.replacement}</ins>
				</div>
				{error !== null ? (
					<div className="v4err" role="alert">
						{error}
					</div>
				) : null}
				<div className="sel-direct-acts">
					<button
						type="button"
						className="btn ghost sm"
						disabled={reverting}
						onClick={() => void revertToBefore(false)}
					>
						{reverting ? "撤销中…" : "撤销改写"}
					</button>
					<button
						type="button"
						className="btn sm"
						disabled={reverting}
						onClick={() =>
							void revertToBefore(true).then(() => {
								if (instruction.trim() !== "" || mode === "truncate_continue") {
									void runRewrite();
								}
							})
						}
					>
						再换一版
					</button>
					<button
						type="button"
						className="btn gold sm"
						disabled={reverting}
						onClick={() => {
							toast(
								mode === "truncate_continue"
									? "已保留续写版本"
									: "已保留改写版本",
							);
							onAccepted();
						}}
					>
						保留此版
					</button>
				</div>
			</div>
		);
	}

	return (
		<form
			className="sel-inline-rewrite"
			data-testid="inline-rewrite-form"
			onSubmit={(event) => {
				event.preventDefault();
				void runRewrite();
			}}
		>
			<div className="sel-direct-head">
				<span className="muted">
					{mode === "truncate_continue"
						? "从此处截断续写（原地生成兄弟版本）"
						: "原地精修选段（生成新版本，原文不动）"}
				</span>
			</div>
			<p className="sel-inline-quote" title={quote}>
				“{quote}”
			</p>
			<div className="sel-inline-chips" aria-label="快捷改写意图">
				{presets.map((preset) => (
					<button
						key={preset}
						type="button"
						className="sel-inline-chip"
						disabled={running}
						onClick={() => {
							setInstruction(preset);
							void runRewrite(preset);
						}}
					>
						{preset}
					</button>
				))}
			</div>
			<textarea
				// biome-ignore lint/a11y/noAutofocus: 原地打开精修条后即刻聚焦输入要求
				autoFocus
				className="v4in sel-direct-input"
				rows={2}
				aria-label={
					mode === "truncate_continue" ? "续写要求（可选）" : "改写要求"
				}
				placeholder={
					mode === "truncate_continue"
						? "Enter 直接自然续写，或写下希望如何展开（Shift+Enter 换行）"
						: "输入改写要求，Enter 发送（Shift+Enter 换行）"
				}
				value={instruction}
				disabled={running}
				onChange={(event) => setInstruction(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Escape" && !running) {
						event.preventDefault();
						event.stopPropagation();
						onBack();
						return;
					}
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						if (isImeComposing(event) || event.keyCode === 229) return;
						void runRewrite();
					}
				}}
			/>
			<label className="sel-fact-check">
				<input
					type="checkbox"
					checked={persistWill}
					disabled={running}
					onChange={(event) => setPersistWill(event.target.checked)}
				/>
				<span>把这次要求记为长期偏好</span>
			</label>
			{running ? (
				<output className="sel-inline-progress" aria-live="polite">
					<span>{progressText || "正在改写…"}</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => abortRef.current?.abort()}
					>
						中止
					</button>
				</output>
			) : null}
			{error !== null ? (
				<div className="v4err" role="alert">
					{error}
				</div>
			) : null}
			<div className="sel-direct-acts">
				<button
					type="button"
					className="btn ghost sm"
					disabled={running}
					onClick={onBack}
				>
					返回
				</button>
				<button
					type="submit"
					className="btn gold sm"
					disabled={
						running || (mode === "replace" && instruction.trim() === "")
					}
				>
					{running
						? "生成中…"
						: mode === "truncate_continue"
							? "截断并续写"
							: "原地改写"}
				</button>
			</div>
		</form>
	);
}
