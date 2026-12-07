import type { StoryView } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { CanonExemplarItem } from "./canon-book-search";
import { useLoad } from "./ui";

export interface CanonExemplarDraftBodyProps {
	readonly bookId: string;
	readonly pickedExemplars: readonly CanonExemplarItem[];
	readonly writingExemplars: boolean;
	readonly onRemoveExemplar: (key: string) => void;
	readonly onApplyToStory: (storyId: string, storyTitle: string) => void;
	readonly toast: (message: string) => void;
}

/** 已摘录的原著文风示范清单、目标故事选择与写入/复制操作区。 */
export function CanonExemplarDraftBody({
	bookId,
	pickedExemplars,
	writingExemplars,
	onRemoveExemplar,
	onApplyToStory,
	toast,
}: CanonExemplarDraftBodyProps) {
	const stories = useLoad<readonly StoryView[]>(
		() => api.listStories({ archived: "active" }).catch(() => []),
		[bookId],
	);
	const [targetStoryId, setTargetStoryId] = useState("");

	useEffect(() => {
		const list = stories.data ?? [];
		if (list.length === 0) return;
		if (
			targetStoryId !== "" &&
			list.some((item) => item.id === targetStoryId)
		) {
			return;
		}
		setTargetStoryId(list[0]?.id ?? "");
	}, [stories.data, targetStoryId]);

	const copyPickedExemplars = async () => {
		if (pickedExemplars.length === 0) return;
		const text = pickedExemplars.map((item) => item.text).join("\n\n");
		try {
			await navigator.clipboard.writeText(text);
			toast(`已复制 ${pickedExemplars.length} 段文风示范到剪贴板`);
		} catch {
			toast("浏览器不允许自动复制，请手动复制上方摘录内容");
		}
	};

	const storyList = stories.data ?? [];
	const selectedStoryTitle =
		storyList.find((item) => item.id === targetStoryId)?.title ?? "目标故事";

	return (
		<>
			<ol
				style={{
					margin: 0,
					padding: 0,
					listStyle: "none",
					display: "grid",
					gap: 6,
				}}
			>
				{pickedExemplars.map((item) => (
					<li
						key={item.key}
						style={{
							display: "flex",
							alignItems: "flex-start",
							justifyContent: "space-between",
							gap: 8,
							padding: "6px 8px",
							border: "1px solid var(--line)",
							borderRadius: "var(--r-sm)",
							background: "var(--raise)",
						}}
					>
						<div style={{ minWidth: 0, flex: 1 }}>
							<span className="label">
								第 {item.chapterOrdinal} 章《{item.chapterTitle}》第{" "}
								{item.paragraphIndex} 段
							</span>
							<p style={{ margin: "2px 0 0" }}>{item.text}</p>
						</div>
						<button
							type="button"
							className="btn ghost sm"
							aria-label={`移除第 ${item.chapterOrdinal} 章第 ${item.paragraphIndex} 段文风示范`}
							disabled={writingExemplars}
							onClick={() => onRemoveExemplar(item.key)}
						>
							移除
						</button>
					</li>
				))}
			</ol>
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					gap: 8,
				}}
			>
				{storyList.length > 0 ? (
					<>
						<select
							className="v4in"
							aria-label="写入目标故事"
							value={targetStoryId}
							disabled={writingExemplars}
							onChange={(event) => setTargetStoryId(event.target.value)}
						>
							{storyList.map((item) => (
								<option key={item.id} value={item.id}>
									{item.title}
								</option>
							))}
						</select>
						<button
							type="button"
							className="btn gold sm"
							disabled={writingExemplars || targetStoryId === ""}
							onClick={() => onApplyToStory(targetStoryId, selectedStoryTitle)}
						>
							{writingExemplars ? "写入中…" : "写入故事文风示范"}
						</button>
					</>
				) : (
					<span className="muted">
						暂无可用故事，可先复制示范文本或前往书架创建故事。
					</span>
				)}
				<button
					type="button"
					className="btn sm"
					disabled={writingExemplars}
					onClick={() => void copyPickedExemplars()}
				>
					复制到剪贴板
				</button>
			</div>
		</>
	);
}
