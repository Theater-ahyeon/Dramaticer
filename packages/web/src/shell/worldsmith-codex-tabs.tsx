import type {
	CodexSecretDto,
	WorldsmithDraftView,
	WorldsmithEntityDraft,
	WorldsmithOpenThreadDraft,
	WorldsmithRelationDraft,
} from "@dramaticer/protocol";
import { useRef } from "react";
import { TagListInput } from "./worldsmith-tag-input";

const ENTITY_KIND_LABEL: Readonly<
	Record<WorldsmithEntityDraft["kind"], string>
> = {
	character: "人物",
	location: "地点",
	item: "物品",
	faction: "势力",
	lore: "常识",
	unknown: "未分类",
};

const ROLE_LABEL: Readonly<
	Record<WorldsmithEntityDraft["roleInStory"], string>
> = {
	protagonist: "主角",
	main: "主要角色",
	supporting: "配角",
	background: "背景人物",
};

const THREAD_STATUS_LABEL: Readonly<
	Record<WorldsmithOpenThreadDraft["status"], string>
> = {
	open: "未解",
	advancing: "推进中",
	resolved: "已兑现",
	abandoned: "已搁置",
};

export interface DraftTabProps {
	readonly draft: WorldsmithDraftView;
	readonly disabled: boolean;
	readonly makeKey: (prefix: string) => string;
	readonly onChange: (next: WorldsmithDraftView) => void;
}

export function CodexTab({
	draft,
	disabled,
	makeKey,
	onChange,
}: DraftTabProps) {
	const patchEntity = (
		index: number,
		patch: Partial<WorldsmithEntityDraft>,
	) => {
		onChange({
			...draft,
			entities: draft.entities.map((item, i) =>
				i === index ? { ...item, ...patch } : item,
			),
		});
	};
	const patchRelation = (
		index: number,
		patch: Partial<WorldsmithRelationDraft>,
	) => {
		onChange({
			...draft,
			relations: draft.relations.map((item, i) =>
				i === index ? { ...item, ...patch } : item,
			),
		});
	};

	return (
		<>
			<div className="ws-section-head">
				<h3>角色与实体花名册</h3>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					disabled={disabled}
					onClick={() => {
						const next: WorldsmithEntityDraft = {
							key: makeKey("entity"),
							kind: "character",
							name: "新角色",
							aliases: [],
							roleInStory: "supporting",
							summary: "",
							publicProfile: "",
							deepProfile: "",
							secrets: [],
							habits: [],
						};
						onChange({ ...draft, entities: [...draft.entities, next] });
					}}
				>
					＋ 添加角色
				</button>
			</div>
			{draft.entities.map((entity, index) => (
				<div key={entity.key} className="ws-card">
					<div className="ws-card-row">
						<strong>{entity.name || entity.key}</strong>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={disabled}
							onClick={() =>
								onChange({
									...draft,
									entities: draft.entities.filter((_, i) => i !== index),
								})
							}
						>
							删除
						</button>
					</div>
					<div className="ws-two-col">
						<label className="ws-field">
							<span>名称</span>
							<input
								value={entity.name}
								disabled={disabled}
								onChange={(event) =>
									patchEntity(index, { name: event.target.value })
								}
							/>
						</label>
						{/* biome-ignore lint/a11y/noLabelWithoutControl: TagListInput 内部渲染 input 控件 */}
						<label className="ws-field">
							<span>别名（逗号或顿号分隔）</span>
							<TagListInput
								value={entity.aliases}
								disabled={disabled}
								placeholder="例如：小夏, 守夜人"
								onCommit={(aliases) => patchEntity(index, { aliases })}
							/>
						</label>
						<label className="ws-field">
							<span>类别</span>
							<select
								value={entity.kind}
								disabled={disabled}
								onChange={(event) =>
									patchEntity(index, {
										kind: event.target.value as WorldsmithEntityDraft["kind"],
									})
								}
							>
								{Object.entries(ENTITY_KIND_LABEL).map(([value, label]) => (
									<option key={value} value={value}>
										{label}
									</option>
								))}
							</select>
						</label>
						<label className="ws-field">
							<span>定位</span>
							<select
								value={entity.roleInStory}
								disabled={disabled}
								onChange={(event) =>
									patchEntity(index, {
										roleInStory: event.target
											.value as WorldsmithEntityDraft["roleInStory"],
									})
								}
							>
								{Object.entries(ROLE_LABEL).map(([value, label]) => (
									<option key={value} value={value}>
										{label}
									</option>
								))}
							</select>
						</label>
					</div>
					<label className="ws-field">
						<span>一句话简介</span>
						<input
							value={entity.summary}
							disabled={disabled}
							onChange={(event) =>
								patchEntity(index, { summary: event.target.value })
							}
						/>
					</label>
					<label className="ws-field">
						<span>表层画像</span>
						<textarea
							value={entity.publicProfile}
							disabled={disabled}
							onChange={(event) =>
								patchEntity(index, { publicProfile: event.target.value })
							}
						/>
					</label>
					<details className="ws-deep-details">
						<summary>深层档案、习惯与秘密</summary>
						<div className="ws-deep-body">
							<label className="ws-field">
								<span>深层档案</span>
								<textarea
									value={entity.deepProfile}
									disabled={disabled}
									placeholder="提及或按需查阅时带入"
									onChange={(event) =>
										patchEntity(index, { deepProfile: event.target.value })
									}
								/>
							</label>
							{/* biome-ignore lint/a11y/noLabelWithoutControl: TagListInput 内部渲染 input 控件 */}
							<label className="ws-field">
								<span>日常习惯或口癖（逗号或顿号分隔）</span>
								<TagListInput
									value={entity.habits}
									disabled={disabled}
									placeholder="例如：习惯擦镜片, 紧张时轻敲桌面"
									onCommit={(habits) => patchEntity(index, { habits })}
								/>
							</label>
							<div className="ws-section-head">
								<span>秘密（{entity.secrets.length}）</span>
								<button
									type="button"
									className="next-btn next-btn-ghost"
									disabled={disabled}
									onClick={() => {
										const secret: CodexSecretDto = {
											id: makeKey("sec"),
											fact: "",
											knownBy: [],
											mistakenBeliefs: {},
										};
										patchEntity(index, {
											secrets: [...entity.secrets, secret],
										});
									}}
								>
									＋ 添加秘密
								</button>
							</div>
							{entity.secrets.map((secret, sIdx) => (
								<div key={secret.id} className="ws-secret-card">
									<div className="ws-card-row">
										<span className="next-muted">秘密 #{sIdx + 1}</span>
										<button
											type="button"
											className="next-btn next-btn-ghost"
											disabled={disabled}
											onClick={() =>
												patchEntity(index, {
													secrets: entity.secrets.filter((_, i) => i !== sIdx),
												})
											}
										>
											删除
										</button>
									</div>
									<label className="ws-field">
										<span>秘密事实</span>
										<input
											value={secret.fact}
											disabled={disabled}
											placeholder="真实发生的隐秘事实"
											onChange={(event) =>
												patchEntity(index, {
													secrets: entity.secrets.map((item, i) =>
														i === sIdx
															? { ...item, fact: event.target.value }
															: item,
													),
												})
											}
										/>
									</label>
									{/* biome-ignore lint/a11y/noLabelWithoutControl: TagListInput 内部渲染 input 控件 */}
									<label className="ws-field">
										<span>知情者（逗号或顿号分隔）</span>
										<TagListInput
											value={secret.knownBy}
											disabled={disabled}
											placeholder="留空表示仅作者掌握"
											onCommit={(knownBy) =>
												patchEntity(index, {
													secrets: entity.secrets.map((item, i) =>
														i === sIdx ? { ...item, knownBy } : item,
													),
												})
											}
										/>
									</label>
								</div>
							))}
						</div>
					</details>
				</div>
			))}

			<div className="ws-section-head">
				<h3>人物与势力关系</h3>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					disabled={disabled}
					onClick={() => {
						const next: WorldsmithRelationDraft = {
							key: makeKey("rel"),
							sourceKey: draft.entities[0]?.key ?? "",
							relationType: "关联",
							targetKey: draft.entities[1]?.key ?? "",
							note: "",
						};
						onChange({ ...draft, relations: [...draft.relations, next] });
					}}
				>
					＋ 添加关系
				</button>
			</div>
			{draft.relations.map((rel, index) => (
				<div key={rel.key} className="ws-card">
					<div className="ws-two-col">
						<label className="ws-field">
							<span>起点角色/实体</span>
							<select
								value={rel.sourceKey}
								disabled={disabled}
								onChange={(event) =>
									patchRelation(index, { sourceKey: event.target.value })
								}
							>
								<option value="">请选择起点…</option>
								{draft.entities.map((entity) => (
									<option key={entity.key} value={entity.key}>
										{entity.name}
									</option>
								))}
							</select>
						</label>
						<label className="ws-field">
							<span>关系类型</span>
							<input
								value={rel.relationType}
								disabled={disabled}
								onChange={(event) =>
									patchRelation(index, { relationType: event.target.value })
								}
							/>
						</label>
						<label className="ws-field">
							<span>终点角色/实体</span>
							<select
								value={rel.targetKey}
								disabled={disabled}
								onChange={(event) =>
									patchRelation(index, { targetKey: event.target.value })
								}
							>
								<option value="">请选择终点…</option>
								{draft.entities.map((entity) => (
									<option key={entity.key} value={entity.key}>
										{entity.name}
									</option>
								))}
							</select>
						</label>
						<label className="ws-field">
							<span>补充说明</span>
							<input
								value={rel.note}
								disabled={disabled}
								onChange={(event) =>
									patchRelation(index, { note: event.target.value })
								}
							/>
						</label>
					</div>
					<div className="ws-card-row">
						<span />
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={disabled}
							onClick={() =>
								onChange({
									...draft,
									relations: draft.relations.filter((_, i) => i !== index),
								})
							}
						>
							删除
						</button>
					</div>
				</div>
			))}
		</>
	);
}

export function ThreadsTab({
	draft,
	disabled,
	makeKey,
	onChange,
}: DraftTabProps) {
	const exemplarKeysRef = useRef<string[]>([]);
	while (exemplarKeysRef.current.length < draft.styleExemplars.length) {
		exemplarKeysRef.current.push(makeKey("exemplar"));
	}
	if (exemplarKeysRef.current.length > draft.styleExemplars.length) {
		exemplarKeysRef.current.length = draft.styleExemplars.length;
	}
	const exemplarKeys = exemplarKeysRef.current;

	const patchThread = (
		index: number,
		patch: Partial<WorldsmithOpenThreadDraft>,
	) => {
		onChange({
			...draft,
			openThreads: draft.openThreads.map((item, i) =>
				i === index ? { ...item, ...patch } : item,
			),
		});
	};

	return (
		<>
			<div className="ws-section-head">
				<h3>开放伏笔</h3>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					disabled={disabled}
					onClick={() => {
						const next: WorldsmithOpenThreadDraft = {
							key: makeKey("thread"),
							title: "新伏笔",
							status: "open",
							entityKeys: [],
							locationKey: null,
						};
						onChange({ ...draft, openThreads: [...draft.openThreads, next] });
					}}
				>
					＋ 添加伏笔
				</button>
			</div>
			{draft.openThreads.map((thread, index) => (
				<div key={thread.key} className="ws-card">
					<div className="ws-two-col">
						<label className="ws-field">
							<span>伏笔标题</span>
							<input
								value={thread.title}
								disabled={disabled}
								onChange={(event) =>
									patchThread(index, { title: event.target.value })
								}
							/>
						</label>
						<label className="ws-field">
							<span>状态</span>
							<select
								value={thread.status}
								disabled={disabled}
								onChange={(event) =>
									patchThread(index, {
										status: event.target
											.value as WorldsmithOpenThreadDraft["status"],
									})
								}
							>
								{Object.entries(THREAD_STATUS_LABEL).map(([value, label]) => (
									<option key={value} value={value}>
										{label}
									</option>
								))}
							</select>
						</label>
					</div>
					<div className="ws-card-row">
						<span />
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={disabled}
							onClick={() =>
								onChange({
									...draft,
									openThreads: draft.openThreads.filter((_, i) => i !== index),
								})
							}
						>
							删除
						</button>
					</div>
				</div>
			))}

			<div className="ws-section-head">
				<h3>文风范例</h3>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					disabled={disabled}
					onClick={() => {
						exemplarKeysRef.current.push(makeKey("exemplar"));
						onChange({
							...draft,
							styleExemplars: [...draft.styleExemplars, ""],
						});
					}}
				>
					＋ 添加范例
				</button>
			</div>
			{draft.styleExemplars.map((exemplar, index) => (
				<div key={exemplarKeys[index] ?? index} className="ws-card">
					<label className="ws-field">
						<span>文风片段 #{index + 1}</span>
						<textarea
							value={exemplar}
							disabled={disabled}
							onChange={(event) =>
								onChange({
									...draft,
									styleExemplars: draft.styleExemplars.map((item, i) =>
										i === index ? event.target.value : item,
									),
								})
							}
						/>
					</label>
					<div className="ws-card-row">
						<span />
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={disabled}
							onClick={() => {
								exemplarKeysRef.current.splice(index, 1);
								onChange({
									...draft,
									styleExemplars: draft.styleExemplars.filter(
										(_, i) => i !== index,
									),
								});
							}}
						>
							删除
						</button>
					</div>
				</div>
			))}
		</>
	);
}
