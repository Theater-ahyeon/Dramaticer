import type {
	CanonEventRecord,
	CanonStartingPage,
	StoryView,
} from "@dramaticer/protocol";
import { type DragEvent, useId, useRef, useState } from "react";
import { PersonaPicker, type PersonaSelection } from "./PersonaPicker";
import { CARD_FILE_ACCEPT, isCardFileName } from "./card-file";
import { Seg } from "./ui";

export type CanonIdentity = "canon" | "custom";

export interface CanonBookOption {
	readonly id: string;
	readonly title: string;
}

export function sortCanonTimeline(
	events: readonly CanonEventRecord[],
): CanonEventRecord[] {
	return events
		.filter((event) => !event.isInterlude)
		.sort((left, right) => {
			const order =
				(left.timelineOrder ?? Number.MAX_SAFE_INTEGER) -
				(right.timelineOrder ?? Number.MAX_SAFE_INTEGER);
			if (order !== 0) return order;
			return (
				left.chapterOrdinal - right.chapterOrdinal ||
				left.paragraphStart - right.paragraphStart ||
				left.seq - right.seq
			);
		});
}

export interface NewStoryCanonStepProps {
	readonly canonBooks: readonly CanonBookOption[] | null;
	readonly canonBookId: string;
	readonly onChangeCanonBookId: (bookId: string) => void;
	readonly canonEvents: readonly CanonEventRecord[];
	readonly canonEventId: number | null;
	readonly onChangeCanonEventId: (eventId: number | null) => void;
	readonly canonPages: readonly CanonStartingPage[];
	readonly canonLoading: boolean;
	readonly identity: CanonIdentity;
	readonly onChangeIdentity: (identity: CanonIdentity) => void;
	readonly characterName: string;
	readonly onChangeCharacterName: (name: string) => void;
	readonly customName: string;
	readonly onChangeCustomName: (name: string) => void;
	readonly customPersona: string;
	readonly onChangeCustomPersona: (text: string) => void;
	readonly persona: PersonaSelection;
	readonly onChangePersona: (next: PersonaSelection) => void;
	readonly canonCard: File | null;
	readonly onChangeCanonCard: (file: File | null) => void;
	readonly busy: boolean;
	readonly onError: (message: string | null) => void;
	readonly onOpenCanonLibrary: () => void;
}

/** 新建故事：从已汇编原著的指定事件与人物身份开局，可选叠加角色卡。 */
export function NewStoryCanonStep({
	canonBooks,
	canonBookId,
	onChangeCanonBookId,
	canonEvents,
	canonEventId,
	onChangeCanonEventId,
	canonPages,
	canonLoading,
	identity,
	onChangeIdentity,
	characterName,
	onChangeCharacterName,
	customName,
	onChangeCustomName,
	customPersona,
	onChangeCustomPersona,
	persona,
	onChangePersona,
	canonCard,
	onChangeCanonCard,
	busy,
	onError,
	onOpenCanonLibrary,
}: NewStoryCanonStepProps) {
	const [canonDragging, setCanonDragging] = useState(false);
	const canonCardInput = useRef<HTMLInputElement>(null);

	const selectedPage = canonPages.find((page) => page.name === characterName);
	const event = canonEvents.find((item) => item.id === canonEventId) ?? null;

	const onCanonDrop = (dropEvent: DragEvent<HTMLButtonElement>) => {
		dropEvent.preventDefault();
		setCanonDragging(false);
		const files = [...dropEvent.dataTransfer.files];
		if (files.length === 0) return;
		const first = files.find((file) => isCardFileName(file.name));
		if (first !== undefined) {
			onChangeCanonCard(first);
			onError(null);
		} else {
			onError("叠加角色卡仅支持 PNG、JSON 或 CharX 文件");
		}
	};

	return (
		<div className="canon-start">
			{canonBooks === null ? (
				<p className="muted">
					{canonLoading ? "正在读取原著…" : "正在准备原著列表…"}
				</p>
			) : canonBooks.length === 0 ? (
				<div className="welcome-actions">
					<p className="muted">还没有汇编过的原著。</p>
					<button type="button" className="btn sm" onClick={onOpenCanonLibrary}>
						前往原著书架导入 →
					</button>
				</div>
			) : (
				<>
					<label className="field">
						<span>原著</span>
						<select
							aria-label="原著"
							value={canonBookId}
							onChange={(changeEvent) =>
								onChangeCanonBookId(changeEvent.target.value)
							}
							disabled={busy}
						>
							{canonBooks.map((item) => (
								<option key={item.id} value={item.id}>
									{item.title}
								</option>
							))}
						</select>
					</label>
					<label className="field">
						<span>开局事件</span>
						<select
							aria-label="开局事件"
							value={canonEventId === null ? "" : String(canonEventId)}
							onChange={(changeEvent) => {
								const value = Number(changeEvent.target.value);
								onChangeCanonEventId(
									Number.isInteger(value) && value > 0 ? value : null,
								);
							}}
							disabled={busy || canonEvents.length === 0}
						>
							{canonEvents.length === 0 ? (
								<option value="">没有主时间线事件</option>
							) : null}
							{canonEvents.map((item, index) => (
								<option key={item.id} value={String(item.id)}>
									{`${index + 1}. ${item.title}${
										item.isTurningPoint ? "（关键转折）" : ""
									}`}
								</option>
							))}
						</select>
					</label>
					{event === null ? null : (
						<p className="muted">
							第 {event.chapterOrdinal} 章 · {event.summary}
						</p>
					)}
					<Seg<CanonIdentity>
						label="扮演身份"
						value={identity}
						options={[
							{ v: "canon", label: "原著人物" },
							{ v: "custom", label: "自创人物" },
						]}
						onChange={onChangeIdentity}
					/>
					{identity === "canon" ? (
						canonPages.length === 0 ? (
							<p className="muted">可以改用自创人物。</p>
						) : (
							<>
								<label className="field">
									<span>扮演人物</span>
									<select
										aria-label="扮演人物"
										value={characterName}
										onChange={(changeEvent) =>
											onChangeCharacterName(changeEvent.target.value)
										}
										disabled={busy}
									>
										{canonPages.map((page) => (
											<option key={page.name} value={page.name}>
												{page.name}
											</option>
										))}
									</select>
								</label>
								{selectedPage === undefined ? null : (
									<p className="muted">
										{selectedPage.lead.length === 0
											? "开局前还没有简介。"
											: selectedPage.lead}
									</p>
								)}
							</>
						)
					) : (
						<>
							<label className="field">
								<span>扮演名字</span>
								<input
									value={customName}
									placeholder="你在这个故事里的名字"
									onChange={(changeEvent) =>
										onChangeCustomName(changeEvent.target.value)
									}
									disabled={busy}
								/>
							</label>
							<PersonaPicker
								value={persona}
								allowInline={false}
								label="套用人设库（可选）"
								onChange={onChangePersona}
								disabled={busy}
							/>
							{persona.personaId === null ? (
								<label className="field">
									<span>人设（可选）</span>
									<textarea
										value={customPersona}
										placeholder="身份与来历"
										rows={3}
										onChange={(changeEvent) =>
											onChangeCustomPersona(changeEvent.target.value)
										}
										disabled={busy}
									/>
								</label>
							) : null}
						</>
					)}
					<button
						type="button"
						className="dropzone"
						data-dragging={canonDragging ? "" : undefined}
						onClick={() => canonCardInput.current?.click()}
						onDragOver={(dragEvent) => {
							dragEvent.preventDefault();
							setCanonDragging(true);
						}}
						onDragLeave={() => setCanonDragging(false)}
						onDrop={onCanonDrop}
						disabled={busy}
					>
						{canonCard === null ? (
							<>
								<b>叠加角色卡（可选，提供文风与规则）</b>
								<span>PNG、JSON 或 CharX，也可以拖到这里</span>
							</>
						) : (
							<>
								<b>{canonCard.name}</b>
								<span>点击更换</span>
							</>
						)}
					</button>
					<input
						ref={canonCardInput}
						type="file"
						accept={CARD_FILE_ACCEPT}
						hidden
						aria-label="叠加角色卡文件"
						onChange={(changeEvent) => {
							const file = changeEvent.target.files?.[0];
							changeEvent.target.value = "";
							if (file !== undefined) {
								onChangeCanonCard(file);
								onError(null);
							}
						}}
					/>
					{canonCard !== null ? (
						<div className="new-story-file-row">
							<span className="muted">已选叠加角色卡：{canonCard.name}</span>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									onChangeCanonCard(null);
									onError(null);
								}}
								disabled={busy}
							>
								清除
							</button>
						</div>
					) : null}
					<p className="muted">卡只提供文风与规则。</p>
				</>
			)}
		</div>
	);
}

export interface NewStoryWorldStepProps {
	readonly worldStories: readonly StoryView[] | null;
	readonly worldLoading: boolean;
	readonly worldStoryId: string;
	readonly onChangeWorldStoryId: (storyId: string) => void;
	readonly includeWorldLore: boolean;
	readonly onChangeIncludeWorldLore: (include: boolean) => void;
	readonly busy: boolean;
}

/** 新建故事：复用已有故事世界设定开启新局。 */
export function NewStoryWorldStep({
	worldStories,
	worldLoading,
	worldStoryId,
	onChangeWorldStoryId,
	includeWorldLore,
	onChangeIncludeWorldLore,
	busy,
}: NewStoryWorldStepProps) {
	const includeLoreId = useId();

	return (
		<div className="canon-start">
			{worldStories === null ? (
				<p className="muted">
					{worldLoading ? "正在读取故事列表…" : "正在准备来源世界…"}
				</p>
			) : worldStories.length === 0 ? (
				<p className="muted">
					书架还没有可复用的故事，请先创建或导入一个故事。
				</p>
			) : (
				<>
					<label className="field">
						<span>来源故事世界</span>
						<select
							aria-label="来源故事世界"
							value={worldStoryId}
							onChange={(event) => onChangeWorldStoryId(event.target.value)}
							disabled={busy}
						>
							{worldStories.map((item) => (
								<option key={item.id} value={item.id}>
									{item.title}
									{(item.floors ?? 0) > 0 ? `（${item.floors} 楼）` : ""}
								</option>
							))}
						</select>
					</label>
					<label className="new-story-optin" htmlFor={includeLoreId}>
						<input
							id={includeLoreId}
							type="checkbox"
							checked={includeWorldLore}
							onChange={(event) =>
								onChangeIncludeWorldLore(event.target.checked)
							}
							disabled={busy}
						/>
						<span>带入世界设定（保留原故事的世界书条目）</span>
					</label>
					<p className="muted">
						将完整复制该故事的世界公理、人物档案、关系图谱、封面立绘与开场包，并清空全部历史楼层与进度，开启同一世界的新故事。
					</p>
				</>
			)}
		</div>
	);
}
