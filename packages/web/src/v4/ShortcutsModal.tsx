import { useEffect, useRef } from "react";

interface ShortcutItem {
	readonly keys: readonly string[];
	readonly desc: string;
}

const SHORTCUT_GROUPS: readonly {
	readonly title: string;
	readonly items: readonly ShortcutItem[];
}[] = [
	{
		title: "全局导航",
		items: [
			{ keys: ["Ctrl", "K"], desc: "打开命令面板（跳页 / 切故事 / 执行动作）" },
			{ keys: ["Ctrl", "."], desc: "开关检视器" },
			{ keys: ["Ctrl", "Shift", "A"], desc: "开关助手" },
			{ keys: ["?"], desc: "打开或关闭快捷键一览（也可按 Ctrl+/）" },
		],
	},
	{
		title: "故事阅读与检索",
		items: [
			{
				keys: ["Ctrl", "Shift", "F"],
				desc: "打开本故事楼层搜索 / 跳楼 / 书签",
			},
			{ keys: ["Alt", "B"], desc: "切换右侧边栏" },
			{ keys: ["←", "→"], desc: "在同楼多候选间切换（聚焦楼层时）" },
			{ keys: ["Esc"], desc: "逐层收起当前浮层；无浮层时中止当前生成" },
		],
	},
	{
		title: "输入台与快捷指令",
		items: [
			{ keys: ["Enter"], desc: "发送当前输入（桌面端）" },
			{ keys: ["Shift", "Enter"], desc: "输入换行" },
			{ keys: ["↑"], desc: "空框回填上一句" },
			{ keys: ["Ctrl", "B"], desc: "加粗选中文本（**粗体**）" },
			{ keys: ["Ctrl", "I"], desc: "斜体选中文本（*斜体*）" },
			{
				keys: ["/"],
				desc: "句首键入斜杠唤出指令（/ooc、/note、/push、/scene、/search、/zen、/type）",
			},
		],
	},
];

/** 原生 <dialog> 快捷键一览（遵循 showModal + closedby="any" + Safari 点击外部降级）。 */
export function ShortcutsModal({
	open,
	onClose,
}: {
	readonly open: boolean;
	readonly onClose: () => void;
}) {
	const dialogRef = useRef<HTMLDialogElement | null>(null);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog === null) return;
		if (open && !dialog.open) {
			dialog.showModal();
		} else if (!open && dialog.open) {
			dialog.close();
		}
	}, [open]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog === null) return;
		const handleClose = () => {
			dialog.returnValue = "";
			onClose();
		};
		dialog.addEventListener("close", handleClose);
		// Safari 尚不支持 closedby="any" 时的点击遮罩外部降级关闭。
		const supportsClosedBy = "closedBy" in HTMLDialogElement.prototype;
		const handleClick = (event: MouseEvent) => {
			if (supportsClosedBy || event.target !== dialog) return;
			const rect = dialog.getBoundingClientRect();
			const inside =
				rect.top <= event.clientY &&
				event.clientY <= rect.top + rect.height &&
				rect.left <= event.clientX &&
				event.clientX <= rect.left + rect.width;
			if (!inside) dialog.close();
		};
		dialog.addEventListener("click", handleClick);
		return () => {
			dialog.removeEventListener("close", handleClose);
			dialog.removeEventListener("click", handleClick);
		};
	}, [onClose]);

	return (
		<dialog
			ref={dialogRef}
			className="shortcuts-dialog"
			aria-labelledby="shortcuts-dialog-title"
			{...({ closedby: "any" } as Record<string, string>)}
		>
			<header className="shortcuts-head">
				<h2 id="shortcuts-dialog-title">键盘快捷键一览</h2>
				<form method="dialog">
					<button
						type="submit"
						className="btn ghost sm"
						// biome-ignore lint/a11y/noAutofocus: 原生 dialog 默认聚焦安全关闭按钮
						autoFocus
					>
						关闭
					</button>
				</form>
			</header>
			<div className="shortcuts-body">
				{SHORTCUT_GROUPS.map((group) => (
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
