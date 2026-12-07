import type { PushDirection } from "@dramaticer/core";
import type { StoryCanonBindingView } from "@dramaticer/protocol";
import { api } from "../api";
import { STEP_HINT, STEP_LABEL } from "./play-session-types";
import { PUSH_TURN_TEXT, pushDirectionText } from "./push";

/** 输入台上方的建议方向与行动条。 */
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
	return (
		<div className="opts-wrap">
			{collapsed ? null : (
				<div className="opts" aria-label="建议方向与行动">
					{text.trim() === ""
						? directions.slice(0, 3).map((direction) => (
								<span key={`dir:${direction.id}`} className="suggest-item">
									<button
										type="button"
										className="chip suggest-pill"
										title={direction.detail ?? direction.text}
										onClick={() =>
											onSendDirection(pushDirectionText(direction.text), step)
										}
									>
										<span className="suggest-dot dir" aria-hidden="true" />
										<span className="suggest-text">{direction.text}</span>
									</button>
									<button
										type="button"
										className="suggest-edit"
										aria-label={`改一改再发：${direction.text}`}
										title="填入输入框改一改再发"
										onClick={() => onEditText(direction.text)}
									>
										✎
									</button>
								</span>
							))
						: null}
					{actions.slice(0, 4).map((action) => (
						<span key={action} className="suggest-item">
							<button
								type="button"
								className="chip suggest-pill"
								onClick={() => {
									if (lastId !== null) {
										api.recordChoice(lastId, { text: action }).catch(() => {});
									}
									onSendAction(action);
								}}
							>
								<span className="suggest-dot act" aria-hidden="true" />
								<span className="suggest-text">{action}</span>
							</button>
							<button
								type="button"
								className="suggest-edit"
								aria-label={`改一改再发：${action}`}
								title="填入输入框改一改再发"
								onClick={() => onEditText(action)}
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

/** 输入台「继续生成」拆分按钮及步长/剧情方向/原著推进菜单。 */
export function PlayComposerPushSplit({
	step,
	pushMenu,
	directions,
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
				aria-label="选择生成步长与方向"
				title="切换生成步长或选择剧情方向"
				aria-haspopup="menu"
				aria-expanded={pushMenu}
				onClick={onTogglePushMenu}
			>
				▾
			</button>
			{pushMenu ? (
				<div className="pushmenu" role="menu" aria-label="继续生成选项">
					{directions.length === 0 ? null : (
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
					)}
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
