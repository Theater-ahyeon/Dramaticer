import type { PlaySearchMode } from "./PlaySearchBar";
import {
	DEFAULT_QUICK_COMMANDS,
	type QuickCommand,
} from "./play-composer-model";
import { PUSH_TURN_TEXT } from "./push";
import { isImeComposing } from "./ui";

export interface SlashMenuItem {
	readonly key: string;
	readonly cmd: string;
	readonly label: string;
	readonly hint: string;
	readonly searchText?: string;
	readonly run: () => void;
}

/** 构造输入台内置斜杠命令列表（/ooc、/note、/ic、/push、/reroll、/scene 等）。 */
export function buildBuiltinSlashItems(input: {
	readonly hasLastAssistant: boolean;
	readonly step: "advance" | "quick" | "jump";
	readonly setSendKind: (kind: "ic" | "ooc" | "note") => void;
	readonly setText: (value: string) => void;
	readonly focusTextarea: () => void;
	readonly sendPush: (text: string, step: "advance" | "quick" | "jump") => void;
	readonly openWhy: () => void;
	readonly sceneControl: (
		body: { readonly kind: "scene-cut" | "end-scene" },
		doneText: string,
	) => Promise<void>;
	readonly toggleQuickOpen: () => void;
	readonly openTree: () => void;
	readonly onOpenSearch?: (mode: PlaySearchMode) => void;
	readonly onToggleZen?: () => void;
	readonly onOpenReadPrefs?: () => void;
}): SlashMenuItem[] {
	const {
		hasLastAssistant,
		step,
		setSendKind,
		setText,
		focusTextarea,
		sendPush,
		openWhy,
		sceneControl,
		toggleQuickOpen,
		openTree,
		onOpenSearch,
		onToggleZen,
		onOpenReadPrefs,
	} = input;

	return [
		{
			key: "builtin:ooc",
			cmd: "/ooc",
			label: "OOC",
			hint: "切到 OOC 模式（不写入剧情历史）",
			run: () => {
				setSendKind("ooc");
				setText("");
				focusTextarea();
			},
		},
		{
			key: "builtin:note",
			cmd: "/note",
			label: "对话 + OOC",
			hint: "发送对话并附带本轮 OOC 说明",
			run: () => {
				setSendKind("note");
				setText("");
				focusTextarea();
			},
		},
		{
			key: "builtin:ic",
			cmd: "/ic",
			label: "对话",
			hint: "切回普通对话模式",
			run: () => {
				setSendKind("ic");
				setText("");
				focusTextarea();
			},
		},
		{
			key: "builtin:push",
			cmd: "/push",
			label: "继续生成",
			hint: "按当前步长生成下一段剧情",
			run: () => {
				setText("");
				sendPush(PUSH_TURN_TEXT, step);
			},
		},
		...(hasLastAssistant
			? [
					{
						key: "builtin:reroll",
						cmd: "/reroll",
						label: "重写末楼",
						hint: "打开重写原因菜单重新生成最后回复",
						run: () => {
							setText("");
							openWhy();
						},
					},
					{
						key: "builtin:scene",
						cmd: "/scene",
						label: "切入新场景",
						hint: "直接切换至新场景，不触发场末整理",
						run: () => {
							setText("");
							void sceneControl({ kind: "scene-cut" }, "已切入新场景");
						},
					},
					{
						key: "builtin:end",
						cmd: "/end",
						label: "结束当前场",
						hint: "结束当前场景并触发场末记忆整理",
						run: () => {
							setText("");
							void sceneControl(
								{ kind: "end-scene" },
								"当前场已结束，正在整理记忆",
							);
						},
					},
				]
			: []),
		{
			key: "builtin:quick",
			cmd: "/quick",
			label: "快捷指令",
			hint: "展开或收起常用快捷指令栏",
			run: () => {
				setText("");
				toggleQuickOpen();
			},
		},
		{
			key: "builtin:tree",
			cmd: "/tree",
			label: "分支树",
			hint: "打开本故事分支树导航",
			run: () => {
				setText("");
				openTree();
			},
		},
		...(onOpenSearch !== undefined
			? [
					{
						key: "builtin:search",
						cmd: "/search",
						label: "搜楼 / 跳楼",
						hint: "打开楼层搜索与跳楼条",
						run: () => {
							setText("");
							onOpenSearch("search");
						},
					},
					{
						key: "builtin:bookmarks",
						cmd: "/bookmarks",
						label: "查看书签",
						hint: "查看本故事收藏的精彩楼层",
						run: () => {
							setText("");
							onOpenSearch("bookmarks");
						},
					},
				]
			: []),
		...(onToggleZen !== undefined
			? [
					{
						key: "builtin:zen",
						cmd: "/zen",
						label: "沉浸阅读",
						hint: "收起或展开右侧停靠栏",
						run: () => {
							setText("");
							onToggleZen();
						},
					},
				]
			: []),
		...(onOpenReadPrefs !== undefined
			? [
					{
						key: "builtin:type",
						cmd: "/type",
						label: "阅读排版",
						hint: "调整字号、行距、栏宽与字体",
						run: () => {
							setText("");
							onOpenReadPrefs();
						},
					},
				]
			: []),
	];
}

/** 斜杠快捷指令浮层菜单。 */
export function PlayComposerSlashMenu({
	items,
	activeIndex,
	onHoverIndex,
}: {
	readonly items: readonly SlashMenuItem[];
	readonly activeIndex: number;
	readonly onHoverIndex: (index: number) => void;
}) {
	if (items.length === 0) return null;
	return (
		<div className="slash-menu" role="menu" aria-label="斜杠快捷指令">
			{items.map((item, idx) => (
				<button
					key={item.key}
					type="button"
					role="menuitem"
					data-active={idx === activeIndex ? "true" : undefined}
					className="slash-item"
					onMouseEnter={() => onHoverIndex(idx)}
					onClick={item.run}
				>
					<span className="slash-cmd">{item.cmd}</span>
					<span className="slash-label">{item.label}</span>
					<small className="slash-hint">{item.hint}</small>
				</button>
			))}
		</div>
	);
}

/** 玩家自定义快捷指令条及管理表单。 */
export function PlayComposerQuickBar({
	quickCommands,
	quickManage,
	editingQcId,
	qcLabel,
	qcText,
	qcMode,
	qcAutoSend,
	onRunCommand,
	onStartEdit,
	onDeleteCommand,
	onToggleManage,
	onQcLabelChange,
	onQcTextChange,
	onQcModeChange,
	onQcAutoSendChange,
	onSaveCommand,
	onResetDraft,
	onCloseManage,
	onRestoreDefaults,
}: {
	readonly quickCommands: readonly QuickCommand[];
	readonly quickManage: boolean;
	readonly editingQcId: string | null;
	readonly qcLabel: string;
	readonly qcText: string;
	readonly qcMode: "ic" | "ooc";
	readonly qcAutoSend: boolean;
	readonly onRunCommand: (cmd: QuickCommand) => void;
	readonly onStartEdit: (cmd: QuickCommand) => void;
	readonly onDeleteCommand: (cmd: QuickCommand) => void;
	readonly onToggleManage: () => void;
	readonly onQcLabelChange: (value: string) => void;
	readonly onQcTextChange: (value: string) => void;
	readonly onQcModeChange: (mode: "ic" | "ooc") => void;
	readonly onQcAutoSendChange: (checked: boolean) => void;
	readonly onSaveCommand: () => void;
	readonly onResetDraft: () => void;
	readonly onCloseManage: () => void;
	readonly onRestoreDefaults: (defaults: readonly QuickCommand[]) => void;
}) {
	return (
		<div id="quick-cmd-bar" className="quick-cmd-bar" aria-label="快捷指令栏">
			<div className="quick-cmd-list">
				{quickCommands.length === 0 ? (
					<span className="muted">暂无快捷指令，点击「管理」添加常用短语</span>
				) : (
					quickCommands.map((cmd) => (
						<span key={cmd.id} className="quick-cmd-item">
							<button
								type="button"
								className="chip quick-cmd-chip"
								title={`${cmd.mode === "ooc" ? "[OOC] " : ""}${cmd.text}${cmd.autoSend ? "（直接发送）" : "（填入输入框）"}`}
								onClick={() => onRunCommand(cmd)}
							>
								{cmd.mode === "ooc" ? (
									<span className="quick-cmd-tag">OOC</span>
								) : null}
								<span>{cmd.label}</span>
							</button>
							{quickManage ? (
								<>
									<button
										type="button"
										className="quick-cmd-del"
										aria-label={`编辑快捷指令：${cmd.label}`}
										aria-pressed={editingQcId === cmd.id}
										title="编辑"
										onClick={() => onStartEdit(cmd)}
									>
										✎
									</button>
									<button
										type="button"
										className="quick-cmd-del"
										aria-label={`删除快捷指令：${cmd.label}`}
										onClick={() => onDeleteCommand(cmd)}
									>
										×
									</button>
								</>
							) : null}
						</span>
					))
				)}
				<button
					type="button"
					className="btn ghost sm quick-cmd-manage"
					aria-pressed={quickManage}
					onClick={onToggleManage}
				>
					{quickManage ? "完成" : "管理"}
				</button>
			</div>
			{quickManage ? (
				<form
					className="quick-cmd-form"
					onSubmit={(event) => {
						event.preventDefault();
						onSaveCommand();
					}}
					onKeyDown={(event) => {
						if (isImeComposing(event)) return;
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							if (editingQcId !== null) {
								onResetDraft();
							} else {
								onCloseManage();
							}
						}
					}}
				>
					<input
						type="text"
						className="v4in quick-cmd-name"
						aria-label="快捷指令名称"
						placeholder="按钮名"
						value={qcLabel}
						onChange={(event) => onQcLabelChange(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && isImeComposing(event)) {
								event.preventDefault();
							}
						}}
					/>
					<input
						type="text"
						className="v4in quick-cmd-text"
						aria-label="快捷指令内容"
						placeholder="点击后填入或发送的指令内容…"
						value={qcText}
						onChange={(event) => onQcTextChange(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && isImeComposing(event)) {
								event.preventDefault();
							}
						}}
					/>
					<select
						className="v4in quick-cmd-mode"
						aria-label="快捷指令模式"
						value={qcMode}
						onChange={(event) =>
							onQcModeChange(event.target.value === "ic" ? "ic" : "ooc")
						}
					>
						<option value="ooc">OOC</option>
						<option value="ic">对话</option>
					</select>
					<label className="quick-cmd-auto">
						<input
							type="checkbox"
							checked={qcAutoSend}
							onChange={(event) => onQcAutoSendChange(event.target.checked)}
						/>
						<span>直接发送</span>
					</label>
					<button
						type="submit"
						className="btn gold sm"
						disabled={qcLabel.trim() === "" || qcText.trim() === ""}
					>
						{editingQcId === null ? "添加" : "保存"}
					</button>
					{editingQcId !== null ? (
						<button
							type="button"
							className="btn ghost sm"
							onClick={onResetDraft}
						>
							取消
						</button>
					) : null}
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => onRestoreDefaults([...DEFAULT_QUICK_COMMANDS])}
					>
						恢复默认
					</button>
				</form>
			) : null}
		</div>
	);
}
