import type { PushDirection } from "@dramaticer/core";
import type { StoryCanonBindingView } from "@dramaticer/protocol";
import { api } from "../api";
import { STEP_HINT, STEP_LABEL } from "./play-session-types";
import { PUSH_TURN_TEXT, pushDirectionText } from "./push";

export interface MergedComposerSuggestion {
	readonly key: string;
	readonly kind: "direction" | "action";
	readonly text: string;
	readonly detail: string | null;
}

/**
 * 合并剧情方向与行动建议：优先剧情方向、按文本去重，上限默认 3 条，
 * 让输入台上方只保留一行轻盈克制的下一步灵感。
 */
export function mergeComposerSuggestions(
	directions: readonly PushDirection[],
	actions: readonly string[],
	max = 3,
): readonly MergedComposerSuggestion[] {
	const limit = Math.max(0, max);
	if (limit === 0) return [];
	const out: MergedComposerSuggestion[] = [];
	const seen = new Set<string>();
	for (const direction of directions) {
		const trimmed = direction.text.trim();
		if (trimmed === "" || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push({
			key: `dir:${direction.id}`,
			kind: "direction",
			text: trimmed,
			detail: direction.detail,
		});
		if (out.length >= limit) return out;
	}
	for (const rawAction of actions) {
		const trimmed = rawAction.trim();
		if (trimmed === "" || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push({
			key: `act:${trimmed}`,
			kind: "action",
			text: trimmed,
			detail: null,
		});
		if (out.length >= limit) return out;
	}
	return out;
}

/** 输入台上方的合并建议条（最多 3 条；单击直接发送，旁配 ✎ 填入输入框微调）。 */
export function PlayComposerSuggestions({
	text,
	actions,
	directions,
	lastId,
	step,
	collapsed,
	onToggleCollapsed,
	onSendDirection,
	onSendAction,
	onEditText,
}: {
	readonly text: string;
	readonly actions: readonly string[];
	readonly directions: readonly PushDirection[];
	readonly lastId: string | null;
	readonly step: "advance" | "quick" | "jump";
	readonly collapsed: boolean;
	readonly onToggleCollapsed: () => void;
	readonly onSendDirection: (
		content: string,
		step: "advance" | "quick" | "jump",
	) => void;
	readonly onSendAction: (action: string) => void;
	readonly onEditText: (value: string) => void;
}) {
	const items = mergeComposerSuggestions(
		text.trim() === "" ? directions : [],
		actions,
		3,
	);
	if (items.length === 0) return null;

	return (
		<div className="opts-wrap">
			{collapsed ? null : (
				<div className="opts" aria-label="下一步建议">
					{items.map((item) => (
						<span key={item.key} className="suggest-item">
							<button
								type="button"
								className="chip suggest-pill"
								title={item.detail ?? item.text}
								onClick={() => {
									if (item.kind === "direction") {
										onSendDirection(pushDirectionText(item.text), step);
										return;
									}
									if (lastId !== null) {
										api
											.recordChoice(lastId, { text: item.text })
											.catch(() => {});
									}
									onSendAction(item.text);
								}}
							>
								<span className="suggest-dot" aria-hidden="true" />
								<span className="suggest-text">{item.text}</span>
							</button>
							<button
								type="button"
								className="suggest-edit"
								aria-label={`改一改再发：${item.text}`}
								title="填入输入框改一改再发"
								onClick={() => onEditText(item.text)}
							>
								✎
							</button>
						</span>
					))}
				</div>
			)}
			<button
				type="button"
				className="btn ghost sm opts-toggle"
				aria-expanded={!collapsed}
				onClick={onToggleCollapsed}
			>
				{collapsed ? "展开建议" : "收起"}
			</button>
		</div>
	);
}

/** 输入台「继续生成」拆分按钮及步长/原著推进/按需方向菜单。 */
export function PlayComposerPushSplit({
	step,
	pushMenu,
	directions,
	showDirectionsInMenu = true,
	canonBound,
	onTogglePushMenu,
	onClosePushMenu,
	onSendPush,
	onAdvanceCanon,
	onSelectStep,
}: {
	readonly step: "advance" | "quick" | "jump";
	readonly pushMenu: boolean;
	readonly directions: readonly PushDirection[];
	readonly showDirectionsInMenu?: boolean;
	readonly canonBound: StoryCanonBindingView | null | undefined;
	readonly onTogglePushMenu: () => void;
	readonly onClosePushMenu: () => void;
	readonly onSendPush: (
		content: string,
		step: "advance" | "quick" | "jump",
	) => void;
	readonly onAdvanceCanon: (count: number) => void;
	readonly onSelectStep: (value: "advance" | "quick" | "jump") => void;
}) {
	return (
		<div className="pushsplit">
			<button
				type="button"
				className="btn gold sm"
				title={`按「${STEP_LABEL[step]}」继续生成剧情`}
				onClick={() => {
					onClosePushMenu();
					onSendPush(PUSH_TURN_TEXT, step);
				}}
			>
				继续生成<span className="steplbl"> · {STEP_LABEL[step]}</span>
			</button>
			<button
				type="button"
				className="btn gold caret sm"
				aria-label="选择生成步长与选项"
				title="切换生成步长"
				aria-haspopup="menu"
				aria-expanded={pushMenu}
				onClick={onTogglePushMenu}
			>
				▾
			</button>
			{pushMenu ? (
				<div className="pushmenu" role="menu" aria-label="继续生成选项">
					{showDirectionsInMenu && directions.length > 0 ? (
						<>
							<small className="menuhead">剧情方向（点击直接生成）</small>
							{directions.map((direction) => (
								<button
									type="button"
									role="menuitem"
									key={direction.id}
									data-direction={direction.id}
									onClick={() => {
										onClosePushMenu();
										onSendPush(pushDirectionText(direction.text), step);
									}}
								>
									<span>{direction.text}</span>
									{direction.detail === null ? null : (
										<small>{direction.detail}</small>
									)}
								</button>
							))}
						</>
					) : null}
					{canonBound === null || canonBound === undefined ? null : (
						<>
							<small className="menuhead">原著进度</small>
							<button
								type="button"
								role="menuitem"
								data-canon-advance="1"
								onClick={() => {
									onClosePushMenu();
									onAdvanceCanon(1);
								}}
							>
								推进到下一件
							</button>
							{([2, 3] as const).map((count) => (
								<button
									type="button"
									role="menuitem"
									key={count}
									data-canon-advance={count}
									onClick={() => {
										onClosePushMenu();
										onAdvanceCanon(count);
									}}
								>
									推进 {count} 件
								</button>
							))}
						</>
					)}
					<small className="menuhead">生成步长（仅切换档位）</small>
					{(["advance", "quick", "jump"] as const).map((value) => (
						<button
							type="button"
							role="menuitemradio"
							key={value}
							aria-checked={step === value}
							onClick={() => onSelectStep(value)}
						>
							<span>
								{STEP_LABEL[value]}
								{step === value ? (
									<span className="stepmark" aria-hidden="true">
										{" "}
										✓
									</span>
								) : null}
							</span>
							<small>{STEP_HINT[value]}</small>
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}
