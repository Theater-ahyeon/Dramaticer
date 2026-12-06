import type { AssistantSkillView } from "@dramaticer/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { ErrorNotice } from "../components/ErrorNotice";
import { type ConversationListState, matchFor } from "./conversation-list";
import { conversationStatusLabel } from "./permissions";

function skillName(skills: readonly AssistantSkillView[], id: string): string {
	const skill = skills.find((item) => item.id === id);
	return skill?.name ?? id;
}

export function AssistantConversationList({
	storyId,
	list,
	skills,
	query,
	listLoading,
	listError,
	busy,
	onSearch,
	onClearSearch,
	onCreate,
	onSelect,
	onRename,
	onDelete,
}: {
	readonly storyId: string;
	readonly list: ConversationListState;
	readonly skills: readonly AssistantSkillView[];
	readonly query: string;
	readonly listLoading: boolean;
	readonly listError: unknown;
	readonly busy: boolean;
	readonly onSearch: (searchText: string) => void;
	readonly onClearSearch: () => void;
	readonly onCreate: () => Promise<void>;
	readonly onSelect: (id: string) => void;
	readonly onRename: (id: string, title: string) => Promise<void>;
	readonly onDelete: (id: string) => Promise<boolean>;
}) {
	const [searchInput, setSearchInput] = useState(query);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [renameValue, setRenameValue] = useState("");
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

	useEffect(() => {
		setSearchInput(query);
	}, [query]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: storyId 切换时重置局部编辑状态
	useEffect(() => {
		setRenamingId(null);
		setConfirmDeleteId(null);
	}, [storyId]);

	const submitSearch = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		onSearch(searchInput);
	};

	const clearSearch = (): void => {
		setSearchInput("");
		onClearSearch();
	};

	const submitRename = async (id: string): Promise<void> => {
		const trimmed = renameValue.trim();
		if (trimmed.length === 0) return;
		setRenamingId(null);
		await onRename(id, trimmed);
	};

	return (
		<section className="assistant-conversations" aria-label="会话列表">
			<form className="assistant-search" onSubmit={submitSearch}>
				<input
					type="search"
					aria-label="搜索会话"
					placeholder="搜索标题或消息"
					value={searchInput}
					onChange={(event) => setSearchInput(event.target.value)}
				/>
				<button type="submit">搜索</button>
				{query.length === 0 ? null : (
					<button type="button" onClick={clearSearch}>
						清除
					</button>
				)}
			</form>
			<button
				type="button"
				className="assistant-new"
				disabled={busy}
				onClick={() => {
					setSearchInput("");
					void onCreate();
				}}
			>
				新建会话
			</button>
			{listLoading ? <p className="muted">正在读取会话…</p> : null}
			<ErrorNotice error={listError} />
			{!listLoading &&
			(listError === null || listError === undefined) &&
			query.trim().length > 0 &&
			list.conversations.length === 0 ? (
				<div className="assistant-empty">
					<output className="muted">没有匹配的会话</output>
					<button type="button" className="btn ghost sm" onClick={clearSearch}>
						清除搜索
					</button>
				</div>
			) : (
				<ul className="assistant-conversation-list">
					{list.conversations.map((conversation) => {
						const match = matchFor(list, conversation.id);
						const isActive = conversation.id === list.activeId;
						return (
							<li key={conversation.id} className="assistant-conversation-item">
								<button
									type="button"
									className={
										isActive
											? "assistant-conversation-open active"
											: "assistant-conversation-open"
									}
									aria-current={isActive ? "true" : undefined}
									onClick={() => onSelect(conversation.id)}
								>
									<span className="assistant-conversation-title">
										{conversation.title}
									</span>
									<span className="assistant-conversation-meta">
										{skillName(skills, conversation.skill)} ·{" "}
										{conversationStatusLabel(conversation.status)}
										{match === null ? "" : ` · ${match.snippet}`}
									</span>
								</button>
								<div className="assistant-conversation-actions">
									<button
										type="button"
										onClick={() => {
											setRenamingId(conversation.id);
											setRenameValue(conversation.title);
											setConfirmDeleteId(null);
										}}
									>
										改名
									</button>
									{confirmDeleteId === conversation.id ? (
										<>
											<button
												type="button"
												className="assistant-danger"
												disabled={busy}
												onClick={() => {
													void onDelete(conversation.id).then((ok) => {
														if (ok) setConfirmDeleteId(null);
													});
												}}
											>
												确定删除
											</button>
											<button
												type="button"
												onClick={() => setConfirmDeleteId(null)}
											>
												取消
											</button>
										</>
									) : (
										<button
											type="button"
											onClick={() => setConfirmDeleteId(conversation.id)}
										>
											删除
										</button>
									)}
								</div>
								{renamingId === conversation.id ? (
									<form
										className="assistant-rename"
										onSubmit={(event) => {
											event.preventDefault();
											void submitRename(conversation.id);
										}}
									>
										<input
											type="text"
											aria-label="会话标题"
											value={renameValue}
											onChange={(event) => setRenameValue(event.target.value)}
										/>
										<button type="submit">保存</button>
										<button type="button" onClick={() => setRenamingId(null)}>
											取消
										</button>
									</form>
								) : null}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
