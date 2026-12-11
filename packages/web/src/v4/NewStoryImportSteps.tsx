import { type DragEvent, useId, useRef, useState } from "react";
import { CARD_FILE_ACCEPT, isCardFileName } from "./card-file";

import type { NewStoryMode } from "./NewStoryDialog";

export type NewStoryIntentCard = "import" | "original" | "canon";

/** 将 6 种底层开局方式收敛至 3 张意图卡片（导入文件 / 原创故事 / 从原著开局）。 */
export function resolveNewStoryCard(mode: NewStoryMode): NewStoryIntentCard {
	if (mode === "canon") return "canon";
	if (mode === "blank" || mode === "world") return "original";
	return "import";
}

/** 3 卡片意图选择器（导入文件 / 原创故事 / 从原著开局）。 */
export function NewStoryModeSelector({
	mode,
	onChangeMode,
}: {
	readonly mode: NewStoryMode;
	readonly onChangeMode: (next: NewStoryMode) => void;
}) {
	const intentCard = resolveNewStoryCard(mode);
	return (
		<fieldset className="new-story-modes" aria-label="开局方式">
			{(
				[
					["import", "card", "导入文件"],
					["original", "blank", "原创故事"],
					["canon", "canon", "从原著开局"],
				] as const
			).map(([cardId, defaultMode, label]) => (
				<button
					key={cardId}
					type="button"
					className="new-story-mode-btn"
					aria-pressed={intentCard === cardId}
					onClick={() => {
						if (intentCard !== cardId) onChangeMode(defaultMode);
					}}
				>
					{label}
				</button>
			))}
		</fieldset>
	);
}

/** 置于右侧表单顶部的上下文子模式切换。 */
export function NewStorySubTabs({
	mode,
	onChangeMode,
}: {
	readonly mode: NewStoryMode;
	readonly onChangeMode: (next: NewStoryMode) => void;
}) {
	const intentCard = resolveNewStoryCard(mode);
	if (intentCard === "import") {
		return (
			<div className="mem-subswitch" role="tablist" aria-label="导入格式">
				{(
					[
						["card", "导入角色卡"],
						["chat", "导入聊天记录"],
						["pack", "导入故事包"],
					] as const
				).map(([sub, label]) => (
					<button
						key={sub}
						type="button"
						role="tab"
						aria-selected={mode === sub}
						aria-pressed={mode === sub}
						onClick={() => onChangeMode(sub)}
					>
						{label}
					</button>
				))}
			</div>
		);
	}
	if (intentCard === "original") {
		return (
			<div className="mem-subswitch" role="tablist" aria-label="原创方式">
				{(
					[
						["blank", "空白开局"],
						["world", "同世界开新局"],
					] as const
				).map(([sub, label]) => (
					<button
						key={sub}
						type="button"
						role="tab"
						aria-selected={mode === sub}
						aria-pressed={mode === sub}
						onClick={() => onChangeMode(sub)}
					>
						{label}
					</button>
				))}
			</div>
		);
	}
	return null;
}

export interface NewStoryCardStepProps {
	readonly card: File | null;
	readonly onChangeCard: (file: File | null) => void;
	readonly worlds: readonly File[];
	readonly onAddWorlds: (files: readonly File[]) => void;
	readonly onRemoveWorld: (index: number) => void;
	readonly autoEnableCardFrontend: boolean;
	readonly onChangeAutoEnableCardFrontend: (enabled: boolean) => void;
	readonly autoEnableFullCardGameplay?: boolean;
	readonly onChangeAutoEnableFullCardGameplay?: (enabled: boolean) => void;
	readonly busy: boolean;
	readonly onError: (message: string | null) => void;
}

/** 新建故事：导入角色卡、可选附加世界书与前端放行选项。 */
export function NewStoryCardStep({
	card,
	onChangeCard,
	worlds,
	onAddWorlds,
	onRemoveWorld,
	autoEnableCardFrontend,
	onChangeAutoEnableCardFrontend,
	autoEnableFullCardGameplay = false,
	onChangeAutoEnableFullCardGameplay,
	busy,
	onError,
}: NewStoryCardStepProps) {
	const autoFrontendId = useId();
	const [dragging, setDragging] = useState(false);
	const cardInput = useRef<HTMLInputElement>(null);
	const worldInput = useRef<HTMLInputElement>(null);

	const onDrop = (event: DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setDragging(false);
		const files = [...event.dataTransfer.files];
		if (files.length === 0) return;
		const first = files.find((file) => isCardFileName(file.name));
		if (first !== undefined) {
			onChangeCard(first);
			onError(null);
		} else {
			onError("角色卡仅支持 PNG、JSON 或 CharX 文件");
		}
	};

	return (
		<>
			<button
				type="button"
				className="dropzone"
				data-dragging={dragging ? "" : undefined}
				onClick={() => cardInput.current?.click()}
				onDragOver={(event) => {
					event.preventDefault();
					setDragging(true);
				}}
				onDragLeave={() => setDragging(false)}
				onDrop={onDrop}
				disabled={busy}
			>
				{card === null ? (
					<>
						<b>选择角色卡</b>
						<span>PNG、JSON 或 CharX，也可以拖到这里</span>
					</>
				) : (
					<>
						<b>{card.name}</b>
						<span>点击更换</span>
					</>
				)}
			</button>
			<input
				ref={cardInput}
				type="file"
				accept={CARD_FILE_ACCEPT}
				hidden
				aria-label="角色卡文件"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file !== undefined) {
						onChangeCard(file);
						onError(null);
					}
				}}
			/>
			{card !== null ? (
				<div className="new-story-file-row">
					<span className="muted">已选角色卡：{card.name}</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							onChangeCard(null);
							onError(null);
						}}
						disabled={busy}
					>
						清除
					</button>
				</div>
			) : null}
			<div className="world-pick">
				<button
					type="button"
					className="btn sm"
					onClick={() => worldInput.current?.click()}
					disabled={busy}
				>
					添加世界书（可选）
				</button>
				<span className="muted">
					{worlds.length === 0 ? (
						"卡里自带的世界书会一起导入"
					) : (
						<span className="file-chip-list">
							{worlds.map((file, idx) => (
								<span key={`${file.name}-${idx}`} className="pill mute">
									{file.name}
									<button
										type="button"
										className="chip-x"
										aria-label={`移除世界书 ${file.name}`}
										onClick={() => onRemoveWorld(idx)}
									>
										×
									</button>
								</span>
							))}
						</span>
					)}
				</span>
				<input
					ref={worldInput}
					type="file"
					accept=".json,application/json"
					multiple
					hidden
					aria-label="世界书文件"
					onChange={(event) => {
						const added = [...(event.target.files ?? [])];
						if (added.length > 0) {
							onAddWorlds(added);
							onError(null);
						}
						event.target.value = "";
					}}
				/>
			</div>
			<label className="new-story-optin" htmlFor={autoFrontendId}>
				<input
					id={autoFrontendId}
					type="checkbox"
					checked={autoEnableCardFrontend}
					onChange={(event) =>
						onChangeAutoEnableCardFrontend(event.target.checked)
					}
					disabled={busy}
				/>
				<span>
					卡片含前端界面时，导入后自动启用并放行图片与公共
					CDN（不放行网络请求接口）
				</span>
			</label>
			{onChangeAutoEnableFullCardGameplay !== undefined ? (
				<label className="new-story-optin" htmlFor={`${autoFrontendId}-full`}>
					<input
						id={`${autoFrontendId}-full`}
						type="checkbox"
						checked={autoEnableFullCardGameplay}
						onChange={(event) =>
							onChangeAutoEnableFullCardGameplay(event.target.checked)
						}
						disabled={busy}
					/>
					<span>
						重前端酒馆卡完整模式（仅本故事：联动启用
						MVU、酒馆世界书、变量写入、开场切换与动态脚本）
					</span>
				</label>
			) : null}
		</>
	);
}

export interface NewStoryChatStepProps {
	readonly chatFile: File | null;
	readonly onChangeChatFile: (file: File | null) => void;
	readonly chatCard: File | null;
	readonly onChangeChatCard: (file: File | null) => void;
	readonly busy: boolean;
	readonly onError: (message: string | null) => void;
}

/** 新建故事：导入聊天记录与可选叠加角色卡。 */
export function NewStoryChatStep({
	chatFile,
	onChangeChatFile,
	chatCard,
	onChangeChatCard,
	busy,
	onError,
}: NewStoryChatStepProps) {
	const [chatDragging, setChatDragging] = useState(false);
	const chatInput = useRef<HTMLInputElement>(null);
	const chatCardInput = useRef<HTMLInputElement>(null);

	const onChatDrop = (event: DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setChatDragging(false);
		const files = [...event.dataTransfer.files];
		if (files.length === 0) return;
		const first = files.find((file) => /\.(jsonl|txt)$/i.test(file.name));
		if (first !== undefined) {
			onChangeChatFile(first);
			onError(null);
		} else {
			onError("聊天记录仅支持 JSONL 或 TXT 文件");
		}
	};

	return (
		<>
			<button
				type="button"
				className="dropzone"
				data-dragging={chatDragging ? "" : undefined}
				onClick={() => chatInput.current?.click()}
				onDragOver={(event) => {
					event.preventDefault();
					setChatDragging(true);
				}}
				onDragLeave={() => setChatDragging(false)}
				onDrop={onChatDrop}
				disabled={busy}
			>
				{chatFile === null ? (
					<>
						<b>选择聊天记录</b>
						<span>JSONL 文件（.jsonl），也可以拖到这里</span>
					</>
				) : (
					<>
						<b>{chatFile.name}</b>
						<span>点击更换</span>
					</>
				)}
			</button>
			<input
				ref={chatInput}
				type="file"
				accept=".jsonl,.txt,application/x-ndjson,application/json"
				hidden
				aria-label="聊天记录文件"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file !== undefined) {
						onChangeChatFile(file);
						onError(null);
					}
				}}
			/>
			{chatFile !== null ? (
				<div className="new-story-file-row">
					<span className="muted">已选聊天记录：{chatFile.name}</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							onChangeChatFile(null);
							onError(null);
						}}
						disabled={busy}
					>
						清除
					</button>
				</div>
			) : null}
			<div className="world-pick">
				<button
					type="button"
					className="btn sm"
					onClick={() => chatCardInput.current?.click()}
					disabled={busy}
				>
					叠加角色卡（可选）
				</button>
				<span className="muted">
					{chatCard === null
						? "同时导入卡内设定与世界书，保留聊天楼层"
						: chatCard.name}
				</span>
				{chatCard !== null ? (
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => onChangeChatCard(null)}
						disabled={busy}
					>
						移除
					</button>
				) : null}
				<input
					ref={chatCardInput}
					type="file"
					accept={CARD_FILE_ACCEPT}
					hidden
					aria-label="聊天叠加角色卡文件"
					onChange={(event) => {
						const file = event.target.files?.[0];
						event.target.value = "";
						if (file !== undefined) onChangeChatCard(file);
					}}
				/>
			</div>
		</>
	);
}

export interface NewStoryPackStepProps {
	readonly packFile: File | null;
	readonly onChangePackFile: (file: File | null) => void;
	readonly busy: boolean;
	readonly onError: (message: string | null) => void;
}

/** 新建故事：导入开放故事包（.dramaticer.zip）。 */
export function NewStoryPackStep({
	packFile,
	onChangePackFile,
	busy,
	onError,
}: NewStoryPackStepProps) {
	const [packDragging, setPackDragging] = useState(false);
	const packInput = useRef<HTMLInputElement>(null);

	const onPackDrop = (event: DragEvent<HTMLButtonElement>) => {
		event.preventDefault();
		setPackDragging(false);
		const files = [...event.dataTransfer.files];
		if (files.length === 0) return;
		const first = files.find((file) => /\.zip$/i.test(file.name));
		if (first !== undefined) {
			onChangePackFile(first);
			onError(null);
		} else {
			onError("故事包仅支持 .zip 文件");
		}
	};

	return (
		<>
			<button
				type="button"
				className="dropzone"
				data-dragging={packDragging ? "" : undefined}
				onClick={() => packInput.current?.click()}
				onDragOver={(event) => {
					event.preventDefault();
					setPackDragging(true);
				}}
				onDragLeave={() => setPackDragging(false)}
				onDrop={onPackDrop}
				disabled={busy}
			>
				{packFile === null ? (
					<>
						<b>选择开放故事包</b>
						<span>.dramaticer.zip，也可拖到这里</span>
					</>
				) : (
					<>
						<b>{packFile.name}</b>
						<span>点击更换</span>
					</>
				)}
			</button>
			<input
				ref={packInput}
				type="file"
				accept=".zip,application/zip"
				hidden
				aria-label="故事包文件"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file !== undefined) {
						onChangePackFile(file);
						onError(null);
					}
				}}
			/>
			{packFile !== null ? (
				<div className="new-story-file-row">
					<span className="muted">已选故事包：{packFile.name}</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							onChangePackFile(null);
							onError(null);
						}}
						disabled={busy}
					>
						清除
					</button>
				</div>
			) : null}
		</>
	);
}
