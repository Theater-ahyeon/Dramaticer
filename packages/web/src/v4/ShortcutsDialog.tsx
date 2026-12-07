import { useEffect, useId, useRef } from "react";
import { bindModalDialogDismiss } from "./branch-tree-layout";

export interface ShortcutEntry {
	readonly keys: readonly string[];
	readonly desc: string;
}

export interface ShortcutGroup {
	readonly title: string;
	readonly items: readonly ShortcutEntry[];
}

export const PLAY_SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
	{
		title: "全局导航",
		items: [
			{
				keys: ["Ctrl", "K"],
				desc: "打开命令面板（切故事 / 跳页面 / 执行动作）",
			},
			{ keys: ["Ctrl", "."], desc: "开关检视器" },
			{ keys: ["Ctrl", "Shift", "A"], desc: "开关助手" },
			{ keys: ["?"], desc: "打开或关闭快捷键速查" },
		],
	},
	{
		title: "故事阅读与沉浸",
		items: [
			{
				keys: ["Ctrl", "F"],
				desc: "搜楼 / 书签 / 目录（故事内检索按 Ctrl+Shift+F）",
			},
			{ keys: ["←", "→"], desc: "切换同楼候选版本（聚焦楼层时）" },
			{ keys: ["Alt", "B"], desc: "展开或收起右侧停靠栏" },
			{
				keys: ["Escape"],
				desc: "关闭弹窗或退出沉浸阅读；无弹层时中止生成",
			},
		],
	},
	{
		title: "输入与创作",
		items: [
			{
				keys: ["Ctrl", "Enter"],
				desc: "发送当前输入（桌面端回车也可直接发送）",
			},
			{ keys: ["Shift", "Enter"], desc: "输入框内换行" },
			{ keys: ["↑"], desc: "空框回填上一句" },
			{ keys: ["Ctrl", "B"], desc: "加粗选中文本（**粗体**）" },
			{ keys: ["Ctrl", "I"], desc: "斜体选中文本（*斜体*）" },
			{
				keys: ["/"],
				desc: "句首键入斜杠唤出指令（/ooc、/note、/push、/scene、/search）",
			},
		],
	},
];

/** 判断目标节点是否处于可编辑输入态（input / textarea / select / contenteditable），避免按 ? 误触。 */
export function isShortcutInputTarget(target: unknown): boolean {
	if (target === null || target === undefined || typeof target !== "object") {
		return false;
	}
	const el = target as {
		readonly tagName?: unknown;
		readonly isContentEditable?: unknown;
		readonly getAttribute?: (name: string) => string | null;
		readonly closest?: (selector: string) => unknown;
	};
	if (typeof el.tagName === "string") {
		const tag = el.tagName.toUpperCase();
		if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
			return true;
		}
	}
	if (el.isContentEditable === true) return true;
	if (typeof el.getAttribute === "function") {
		const ce = el.getAttribute("contenteditable");
		if (ce !== null && ce.toLowerCase() !== "false") return true;
	}
	if (typeof el.closest === "function") {
		if (
			el.closest(
				'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
			) !== null
		) {
			return true;
		}
	}
	return false;
}

/** 原生 <dialog> 快捷键速查弹窗（showModal + closedby="any" + Escape 关闭 + Safari 外部点击降级）。 */
export function ShortcutsDialog({
	open,
	onClose,
}: {
	readonly open: boolean;
	readonly onClose: () => void;
}) {
	const titleId = useId();
	const dialogRef = useRef<HTMLDialogElement | null>(null);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog === null) return;
		if (open && !dialog.open) {
			if (typeof dialog.showModal === "function") dialog.showModal();
			else dialog.setAttribute("open", "");
		} else if (!open && dialog.open) {
			if (typeof dialog.close === "function") dialog.close();
			else dialog.removeAttribute("open");
		}
	}, [open]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog === null || !open) return;
		return bindModalDialogDismiss(dialog, onClose);
	}, [open, onClose]);

	if (!open) return null;

	return (
		<dialog
			ref={dialogRef}
			className="shortcuts-dialog"
			data-testid="shortcuts-dialog"
			aria-labelledby={titleId}
			{...({ closedby: "any" } as Record<string, string>)}
		>
			<header className="shortcuts-head">
				<h1
					id={titleId}
					style={{ font: "600 16px / 1.3 var(--f-ui)", margin: 0 }}
				>
					快捷键速查
				</h1>
				<form method="dialog">
					<button
						type="submit"
						className="btn ghost sm"
						aria-label="关闭快捷键速查"
						// biome-ignore lint/a11y/noAutofocus: 原生 dialog 默认聚焦安全关闭按钮
						autoFocus
					>
						关闭
					</button>
				</form>
			</header>
			<div className="shortcuts-body">
				{PLAY_SHORTCUT_GROUPS.map((group) => (
					<section key={group.title} className="shortcuts-group">
						<h3>{group.title}</h3>
						<ul>
							{group.items.map((item) => (
								<li key={item.desc}>
									<span>{item.desc}</span>
									<span className="shortcuts-keys">
										{item.keys.map((key) => (
											<kbd key={key} className="kbd">
												{key}
											</kbd>
										))}
									</span>
								</li>
							))}
						</ul>
					</section>
				))}
			</div>
		</dialog>
	);
}
