import type {
	WorldsmithDraftView,
	WorldsmithEntityDraft,
	WorldsmithOpenThreadDraft,
	WorldsmithRelationDraft,
} from "@dramaticer/protocol";
import { useRef } from "react";
import { TagListInput } from "./ui";

type EntityKindValue = WorldsmithEntityDraft["kind"];
type RoleValue = WorldsmithEntityDraft["roleInStory"];
type ThreadStatusValue = WorldsmithOpenThreadDraft["status"];

const ENTITY_KIND_LABEL: Readonly<Record<EntityKindValue, string>> = {
	character: "人物",
	location: "地点",
	item: "物品",
	faction: "势力",
	lore: "常识",
	unknown: "未分类",
};

const ROLE_LABEL: Readonly<Record<RoleValue, string>> = {
	protagonist: "主角",
	main: "主要角色",
	supporting: "配角",
	background: "背景人物",
};

const THREAD_STATUS_LABEL: Readonly<Record<ThreadStatusValue, string>> = {
	open: "未解",
	advancing: "推进中",
	resolved: "已兑现",
	abandoned: "已搁置",
};

function splitList(raw: string): string[] {
	return raw
		.split(/[、,，\n]+/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

export function WorldsmithCodexTab({
	draft,
	disabled,
	onChange,
	makeKey,
}: {
	readonly draft: WorldsmithDraftView;
	readonly disabled: boolean;
	readonly onChange: (next: WorldsmithDraftView) => void;
	readonly makeKey: (prefix: string) => string;
}) {
	const patchEntity = (
		index: number,
		patch: Partial<WorldsmithEntityDraft>,
	): void => {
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
	): void => {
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
					className="btn ghost"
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
							className="btn ghost"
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
								onChange={(e) => patchEntity(index, { name: e.target.value })}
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
								onChange={(e) =>
									patchEntity(index, {
										kind: e.target.value as EntityKindValue,
									})
								}
							>
								{Object.entries(ENTITY_KIND_LABEL).map(([val, lbl]) => (
									<option key={val} value={val}>
										{lbl}
									</option>
								))}
							</select>
						</label>
						<label className="ws-field">
							<span>定位</span>
							<select
								value={entity.roleInStory}
								disabled={disabled}
								onChange={(e) =>
									patchEntity(index, {
										roleInStory: e.target.value as RoleValue,
									})
								}
							>
								{Object.entries(ROLE_LABEL).map(([val, lbl]) => (
									<option key={val} value={val}>
										{lbl}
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
							onChange={(e) => patchEntity(index, { summary: e.target.value })}
						/>
					</label>
					<label className="ws-field">
						<span>表层画像</span>
						<textarea
							value={entity.publicProfile}
							disabled={disabled}
							onChange={(e) =>
								patchEntity(index, { publicProfile: e.target.value })
							}
						/>
					</label>
					{entity.name.trim().length === 0 ? (
						<p className="ws-warn-hint">
							角色名称为必填，留空条目将在保存草案时被忽略。
						</p>
					) : null}
				</div>
			))}

			<div className="ws-section-head">
				<h3>人物与势力关系</h3>
				<button
					type="button"
					className="btn ghost"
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
						<label className="ws-field" htmlFor={`ws-rel-source-${rel.key}`}>
							<span>
								{draft.entities.length > 0 ? "起点角色/实体" : "起点键"}
							</span>
							{draft.entities.length > 0 ? (
								<select
									id={`ws-rel-source-${rel.key}`}
									value={rel.sourceKey}
									disabled={disabled}
									onChange={(e) =>
										patchRelation(index, { sourceKey: e.target.value })
									}
								>
									<option value="">请选择起点…</option>
									{rel.sourceKey &&
									!draft.entities.some((ent) => ent.key === rel.sourceKey) ? (
										<option value={rel.sourceKey}>
											{rel.sourceKey}（未在花名册）
										</option>
									) : null}
									{draft.entities.map((ent) => (
										<option key={ent.key} value={ent.key}>
											{ent.name}
										</option>
									))}
								</select>
							) : (
								<input
									id={`ws-rel-source-${rel.key}`}
									value={rel.sourceKey}
									disabled={disabled}
									onChange={(e) =>
										patchRelation(index, { sourceKey: e.target.value })
									}
								/>
							)}
						</label>
						<label className="ws-field">
							<span>关系类型</span>
							<input
								value={rel.relationType}
								disabled={disabled}
								onChange={(e) =>
									patchRelation(index, { relationType: e.target.value })
								}
							/>
						</label>
						<label className="ws-field" htmlFor={`ws-rel-target-${rel.key}`}>
							<span>
								{draft.entities.length > 0 ? "终点角色/实体" : "终点键"}
							</span>
							{draft.entities.length > 0 ? (
								<select
									id={`ws-rel-target-${rel.key}`}
									value={rel.targetKey}
									disabled={disabled}
									onChange={(e) =>
										patchRelation(index, { targetKey: e.target.value })
									}
								>
									<option value="">请选择终点…</option>
									{rel.targetKey &&
									!draft.entities.some((ent) => ent.key === rel.targetKey) ? (
										<option value={rel.targetKey}>
											{rel.targetKey}（未在花名册）
										</option>
									) : null}
									{draft.entities.map((ent) => (
										<option key={ent.key} value={ent.key}>
											{ent.name}
										</option>
									))}
								</select>
							) : (
								<input
									id={`ws-rel-target-${rel.key}`}
									value={rel.targetKey}
									disabled={disabled}
									onChange={(e) =>
										patchRelation(index, { targetKey: e.target.value })
									}
								/>
							)}
						</label>
						<label className="ws-field">
							<span>补充说明</span>
							<input
								value={rel.note}
								disabled={disabled}
								onChange={(e) => patchRelation(index, { note: e.target.value })}
							/>
						</label>
					</div>
					{rel.sourceKey.trim().length === 0 ||
					rel.targetKey.trim().length === 0 ||
					rel.relationType.trim().length === 0 ? (
						<p className="ws-warn-hint">
							起点、终点与关系类型均为必填，留空条目将在保存草案时被忽略。
						</p>
					) : null}
					<div className="ws-card-row">
						<span />
						<button
							type="button"
							className="btn ghost"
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

export function WorldsmithThreadsTab({
	draft,
	disabled,
	onChange,
	makeKey,
}: {
	readonly draft: WorldsmithDraftView;
	readonly disabled: boolean;
	readonly onChange: (next: WorldsmithDraftView) => void;
	readonly makeKey: (prefix: string) => string;
}) {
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
	): void => {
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
					className="btn ghost"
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
								onChange={(e) => patchThread(index, { title: e.target.value })}
							/>
						</label>
						<label className="ws-field">
							<span>状态</span>
							<select
								value={thread.status}
								disabled={disabled}
								onChange={(e) =>
									patchThread(index, {
										status: e.target.value as ThreadStatusValue,
									})
								}
							>
								{Object.entries(THREAD_STATUS_LABEL).map(([val, lbl]) => (
									<option key={val} value={val}>
										{lbl}
									</option>
								))}
							</select>
						</label>
					</div>
					<div className="ws-card-row">
						<span />
						<button
							type="button"
							className="btn ghost"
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
					{thread.title.trim().length === 0 ? (
						<p className="ws-warn-hint">
							伏笔标题为必填，留空条目将在保存草案时被忽略。
						</p>
					) : null}
				</div>
			))}

			<div className="ws-section-head">
				<h3>文风范例</h3>
				<button
					type="button"
					className="btn ghost"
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
				<div key={exemplarKeys[index]} className="ws-card">
					<label className="ws-field">
						<span>文风片段 #{index + 1}</span>
						<textarea
							value={exemplar}
							disabled={disabled}
							onChange={(e) =>
								onChange({
									...draft,
									styleExemplars: draft.styleExemplars.map((item, i) =>
										i === index ? e.target.value : item,
									),
								})
							}
						/>
					</label>
					{exemplar.trim().length === 0 ? (
						<p className="ws-warn-hint">空白文风片段将在保存草案时被忽略。</p>
					) : null}
					<div className="ws-card-row">
						<span />
						<button
							type="button"
							className="btn ghost"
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
