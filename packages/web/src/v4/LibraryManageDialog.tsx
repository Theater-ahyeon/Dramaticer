import type { StoryView } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { errorText, isImeComposing } from "./ui";

const MAX_TAGS = 20;
const MAX_TAG_LEN = 32;

/** 书架故事重命名与标签管理弹窗。 */
export function LibraryManageDialog({
	story,
	initialFocus,
	onClose,
	onSaved,
}: {
	readonly story: StoryView;
	readonly initialFocus: "rename" | "tags";
	readonly onClose: () => void;
	readonly onSaved: (patch: {
		readonly title: string;
		readonly tags: readonly string[];
	}) => void;
}) {
	const [title, setTitle] = useState(story.title);
	const [tags, setTags] = useState<readonly string[]>(() => [
		...(story.tags ?? []),
	]);
	const [tagDraft, setTagDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const titleInputRef = useRef<HTMLInputElement>(null);
	const tagInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (initialFocus === "tags") {
			tagInputRef.current?.focus();
		} else {
			titleInputRef.current?.focus();
		}
	}, [initialFocus]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (isImeComposing(event)) return;
			if (event.key === "Escape" && !busy) {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [busy, onClose]);

	const addTagsFromDraft = (raw: string): readonly string[] => {
		const parts = raw
			.split(/[,，、\n]/)
			.map((s) => s.trim())
			.filter((s) => s.length > 0);
		if (parts.length === 0) return tags;
		const next = [...tags];
		const seen = new Set(next.map((t) => t.toLowerCase()));
		for (const part of parts) {
			if (part.length > MAX_TAG_LEN) {
				setError(`单个标签不能超过 ${MAX_TAG_LEN} 个字符`);
				return tags;
			}
			const key = part.toLowerCase();
			if (seen.has(key)) continue;
			if (next.length >= MAX_TAGS) {
				setError(`每个故事最多设置 ${MAX_TAGS} 个标签`);
				return next;
			}
			seen.add(key);
			next.push(part);
		}
		setTags(next);
		setTagDraft("");
		setError(null);
		return next;
	};

	const removeTag = (target: string) => {
		setTags((prev) => prev.filter((item) => item !== target));
	};

	const submit = async () => {
		const nextTitle = title.trim();
		if (nextTitle.length === 0) {
			setError("标题不能为空");
			return;
		}
		const finalTags =
			tagDraft.trim().length > 0 ? addTagsFromDraft(tagDraft) : tags;
		setBusy(true);
		setError(null);
		try {
			if (nextTitle !== story.title) {
				await api.updateStory(story.id, { title: nextTitle });
			}
			const prevTags = story.tags ?? [];
			const tagsChanged =
				finalTags.length !== prevTags.length ||
				finalTags.some((t, i) => t !== prevTags[i]);
			if (tagsChanged) {
				await api.updateStoryMeta(story.id, { tags: finalTags });
			}
			onSaved({ title: nextTitle, tags: finalTags });
			onClose();
		} catch (value: unknown) {
			setError(errorText(value));
			setBusy(false);
		}
	};

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在 window 上处理
		<div
			className="scrim"
			onClick={(event) => {
				if (event.target === event.currentTarget && !busy) onClose();
			}}
		>
			<dialog
				open
				className="dialog-host"
				aria-label={initialFocus === "tags" ? "管理标签" : "重命名故事"}
			>
				<form
					className="dialog lib-manage-dialog"
					onSubmit={(event) => {
						event.preventDefault();
						void submit();
					}}
				>
					<header>
						<h2>{initialFocus === "tags" ? "管理标签" : "重命名与标签"}</h2>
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
					<div className="lib-manage-body">
						<label className="field">
							<span>标题</span>
							<input
								ref={titleInputRef}
								className="v4in"
								value={title}
								onChange={(event) => setTitle(event.target.value)}
								disabled={busy}
							/>
						</label>
						<div className="field">
							<span>标签（最多 {MAX_TAGS} 个）</span>
							<div className="lib-tag-input-row">
								<input
									ref={tagInputRef}
									className="v4in"
									value={tagDraft}
									placeholder="输入标签后按回车或点击添加（逗号分隔）"
									onChange={(event) => setTagDraft(event.target.value)}
									onKeyDown={(event) => {
										if (isImeComposing(event)) return;
										if (event.key === "Enter" && tagDraft.trim().length > 0) {
											event.preventDefault();
											addTagsFromDraft(tagDraft);
										}
									}}
									disabled={busy}
								/>
								<button
									type="button"
									className="btn sm"
									disabled={busy || tagDraft.trim().length === 0}
									onClick={() => addTagsFromDraft(tagDraft)}
								>
									添加
								</button>
							</div>
							{tags.length > 0 ? (
								<div className="file-chip-list">
									{tags.map((tag) => (
										<span key={tag} className="pill mute">
											{tag}
											<button
												type="button"
												className="chip-x"
												aria-label={`移除标签 ${tag}`}
												disabled={busy}
												onClick={() => removeTag(tag)}
											>
												×
											</button>
										</span>
									))}
								</div>
							) : (
								<span className="muted">暂无标签</span>
							)}
						</div>
						{error !== null ? (
							<p className="v4err" role="alert">
								{error}
							</p>
						) : null}
					</div>
					<footer className="new-story-footer">
						<span />
						<div className="new-story-footer-acts">
							<button
								type="button"
								className="btn"
								onClick={onClose}
								disabled={busy}
							>
								取消
							</button>
							<button type="submit" className="btn gold" disabled={busy}>
								{busy ? "保存中…" : "保存"}
							</button>
						</div>
					</footer>
				</form>
			</dialog>
		</div>
	);
}
