import { useEffect, useId, useRef, useState } from "react";
import { bindModalDialogDismiss } from "./branch-tree-layout";
import { errorText, useToast } from "./ui";

export type StoryExportKind =
	| "book"
	| "txt"
	| "md-zip"
	| "wiki-zip"
	| "epub"
	| "chat"
	| "pack"
	| "card-png"
	| "card-charx";

interface ExportOption {
	readonly kind: StoryExportKind;
	readonly label: string;
	readonly ext: string;
	readonly desc: string;
	readonly toastText: string;
}

const EXPORT_GROUPS: readonly {
	readonly title: string;
	readonly items: readonly ExportOption[];
}[] = [
	{
		title: "阅读与电子书",
		items: [
			{
				kind: "book",
				label: "Markdown 正文",
				ext: ".md",
				desc: "纯净排版正文，适合笔记与二次编辑",
				toastText: "已导出正文",
			},
			{
				kind: "txt",
				label: "纯文本",
				ext: ".txt",
				desc: "轻量无格式文本，任意阅读器直开",
				toastText: "已导出 TXT",
			},
			{
				kind: "wiki-zip",
				label: "Obsidian 百科",
				ext: ".zip",
				desc: "带双链的 Markdown 记忆百科，可直接放入 Obsidian 库",
				toastText: "已导出 Obsidian 百科 ZIP",
			},
			{
				kind: "epub",
				label: "电子书",
				ext: ".epub",
				desc: "含章节目录的标准电子书文件",
				toastText: "已导出 EPUB",
			},
			{
				kind: "md-zip",
				label: "图文归档",
				ext: ".zip",
				desc: "打包正文与全部故事插图",
				toastText: "已导出图文 ZIP",
			},
		],
	},
	{
		title: "存档与迁移",
		items: [
			{
				kind: "pack",
				label: "Dramaticer 故事包",
				ext: ".dramaticer.zip",
				desc: "完整保留楼层、分支、世界与记忆，可无损导回",
				toastText: "已导出故事包",
			},
			{
				kind: "chat",
				label: "聊天记录",
				ext: ".jsonl",
				desc: "通用酒馆对话记录格式，方便跨工具互通",
				toastText: "已导出聊天记录",
			},
		],
	},
	{
		title: "角色卡导出",
		items: [
			{
				kind: "card-png",
				label: "角色卡图",
				ext: ".png",
				desc: "将当前角色设定与封面打包为 PNG 角色卡",
				toastText: "已导出角色卡 PNG",
			},
			{
				kind: "card-charx",
				label: "角色卡包",
				ext: ".charx",
				desc: "含设定与资源附件的扩展角色卡格式",
				toastText: "已导出角色卡 .charx",
			},
		],
	},
];

/** 原生 <dialog> 卡片式故事导出弹窗，取代顶栏菜单里的 8 项嵌套折叠列表。 */
export function StoryExportModal({
	open,
	storyId,
	title,
	onClose,
}: {
	readonly open: boolean;
	readonly storyId: string;
	readonly title: string;
	readonly onClose: () => void;
}) {
	const toast = useToast();
	const titleId = useId();
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const [busyKind, setBusyKind] = useState<StoryExportKind | null>(null);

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

	const runExport = async (option: ExportOption) => {
		if (busyKind !== null) return;
		setBusyKind(option.kind);
		try {
			const exporter = await import("./story-export");
			if (option.kind === "book") await exporter.exportStoryBookFile(storyId);
			else if (option.kind === "txt")
				await exporter.exportStoryTxtFile(storyId, { fallbackTitle: title });
			else if (option.kind === "md-zip")
				await exporter.exportStoryMdZipFile(storyId, { fallbackTitle: title });
			else if (option.kind === "wiki-zip")
				await exporter.exportStoryWikiZipFile(storyId, {
					fallbackTitle: title,
				});
			else if (option.kind === "epub")
				await exporter.exportStoryEpubFile(storyId, { fallbackTitle: title });
			else if (option.kind === "chat")
				await exporter.exportStoryChatFile(storyId);
			else if (option.kind === "card-png")
				await exporter.exportStoryCardFile(storyId, "png", {
					fallbackTitle: title,
				});
			else if (option.kind === "card-charx")
				await exporter.exportStoryCardFile(storyId, "charx", {
					fallbackTitle: title,
				});
			else await exporter.exportStoryPackFile(storyId, title);
			toast(option.toastText);
			onClose();
		} catch (error) {
			toast(errorText(error));
		} finally {
			setBusyKind(null);
		}
	};

	return (
		<dialog
			ref={dialogRef}
			className="shortcuts-dialog export-dialog"
			data-testid="story-export-dialog"
			aria-labelledby={titleId}
			{...({ closedby: "any" } as Record<string, string>)}
		>
			<header className="shortcuts-head">
				<h2 id={titleId}>导出故事</h2>
				<form method="dialog">
					<button
						type="submit"
						className="btn ghost sm"
						aria-label="关闭导出弹窗"
						disabled={busyKind !== null}
						// biome-ignore lint/a11y/noAutofocus: 原生 dialog 默认聚焦安全关闭按钮
						autoFocus
						onClick={(event) => {
							if (typeof dialogRef.current?.close !== "function") {
								event.preventDefault();
								onClose();
							}
						}}
					>
						✕
					</button>
				</form>
			</header>
			<div className="shortcuts-body">
				<p className="muted export-sub">选择导出格式，立即下载《{title}》。</p>
				<div className="export-groups">
					{EXPORT_GROUPS.map((group) => (
						<section key={group.title} className="export-group">
							<h3>{group.title}</h3>
							<div className="export-grid">
								{group.items.map((item) => {
									const working = busyKind === item.kind;
									return (
										<button
											key={item.kind}
											type="button"
											className="export-card"
											data-export-kind={item.kind}
											disabled={busyKind !== null}
											onClick={() => void runExport(item)}
										>
											<div className="export-card-head">
												<strong>{working ? "导出中…" : item.label}</strong>
												<span className="pill mute">{item.ext}</span>
											</div>
											<span className="muted">{item.desc}</span>
										</button>
									);
								})}
							</div>
						</section>
					))}
				</div>
			</div>
		</dialog>
	);
}
