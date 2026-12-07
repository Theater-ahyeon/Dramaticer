import {
	type CSSProperties,
	type ReactNode,
	useId,
	useMemo,
	useState,
} from "react";
import {
	type ProblemRenderer,
	type StateItem,
	type WriteMemoryFn,
	playFloorPath,
} from "./memory-types";
import {
	type MvuNestedEntry,
	type MvuTreeBranch,
	type MvuTreeLeaf,
	type MvuTreeNode,
	type MvuValueKind,
	buildMvuTree,
	expandNestedValue,
	filterMvuTree,
	formatMvuCompactValue,
	summarizeSubtreeLock,
	validateMvuEditValue,
} from "./mvu-tree-model";
import { Sw, TLink, isImeComposing } from "./ui";

const KIND_LABELS: Record<MvuValueKind, string> = {
	boolean: "布尔",
	number: "数值",
	string: "文本",
	null: "空",
	array: "数组",
	object: "对象",
};

export interface MvuTreePanelProps {
	readonly storyId?: string;
	readonly items: readonly StateItem[];
	readonly headNodeId?: string | null;
	readonly currentFloorNo?: number | null;
	readonly focus: string | null;
	readonly fieldErrorKey: string | null;
	readonly onWrite: WriteMemoryFn;
	readonly problem: ProblemRenderer;
	readonly initialQuery?: string;
	readonly initialExpandedIds?: readonly string[];
	readonly initialNestedIds?: readonly string[];
}

const dStyle = (d: number) => ({ "--mvu-d": d }) as CSSProperties;
const lockBody = (it: StateItem, locked: boolean) =>
	locked
		? { path: it.path, value: it.value, locked: true }
		: { path: it.path, locked: false };

export async function commitMvuLeafValue(
	leaf: MvuTreeLeaf,
	raw: unknown,
	onWrite: WriteMemoryFn,
) {
	const res = validateMvuEditValue(leaf.valueKind, raw);
	if (!res.ok) return res;
	const { target, path, value } = leaf.item;
	const undo = { path: "/memory/rollback", body: { target, value } };
	const ok = await onWrite(
		target,
		"/memory/state",
		{ path, value: res.value },
		undo,
	);
	return { ok: true as const, written: ok !== false };
}

export async function toggleMvuLeafLock(
	leaf: MvuTreeLeaf,
	onWrite: WriteMemoryFn,
) {
	const next = !leaf.item.locked;
	const b = lockBody(leaf.item, next);
	const undo = { path: "/memory/state", body: lockBody(leaf.item, !next) };
	return (await onWrite(leaf.item.target, "/memory/state", b, undo)) !== false;
}

export async function applyMvuSubtreeLock(
	branch: MvuTreeBranch,
	onWrite: WriteMemoryFn,
) {
	const { nextAction, targetLeaves } = summarizeSubtreeLock(branch);
	let count = 0;
	let failed = 0;
	for (const leaf of targetLeaves) {
		const body = lockBody(leaf.item, nextAction === "lock");
		if ((await onWrite(leaf.item.target, "/memory/state", body)) === false)
			failed += 1;
		else count += 1;
	}
	return { action: nextAction, count, failed } as const;
}

function findAncestors(nodes: readonly MvuTreeNode[], tgt: string): string[] {
	for (const n of nodes) {
		if (n.kind === "leaf") continue;
		if (n.children.some((c) => c.kind === "leaf" && c.item.target === tgt))
			return [n.id];
		const sub = findAncestors(n.children, tgt);
		if (sub.length) return [n.id, ...sub];
	}
	return [];
}

const seedOf = ({ valueKind, item: { value: v } }: MvuTreeLeaf) =>
	valueKind === "string" || valueKind === "number"
		? String(v ?? "")
		: (JSON.stringify(v ?? null) ?? "null");

const renderNested = (entries: readonly MvuNestedEntry[]): ReactNode =>
	entries.length ? (
		<ul className="mvu-tree mem-col mvu-nested">
			{entries.map((e) => (
				<li key={e.key} className="mvu-node">
					<span className="mvu-key">{e.key}</span>{" "}
					<span className="muted mem-xs">
						{formatMvuCompactValue(e.value, 96)}
					</span>
					{e.children.length > 0 && renderNested(e.children)}
				</li>
			))}
		</ul>
	) : (
		<p className="muted mem-xs">（空容器）</p>
	);

type LeafCtx = MvuTreePanelProps & { readonly busy: boolean };

function MvuLeafRow(p: { leaf: MvuTreeLeaf; depth: number; ctx: LeafCtx }) {
	const { leaf, depth, ctx } = p;
	const errId = useId();
	const seed = seedOf(leaf);
	const [draft, setDraft] = useState(seed);
	const [tracked, setTracked] = useState(seed);
	if (tracked !== seed) {
		setTracked(seed);
		setDraft(seed);
	}
	const [jsonOpen, setJsonOpen] = useState(false);
	const initNested = Boolean(ctx.initialNestedIds?.includes(leaf.fullPath));
	const [nestedOpen, setNestedOpen] = useState(initNested);
	const [saving, setSaving] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	const scalar = leaf.valueKind === "number" || leaf.valueKind === "string";
	const container = leaf.valueKind === "array" || leaf.valueKind === "object";
	const dirty = draft !== tracked;
	const disabled = ctx.busy || saving;
	const lockText = leaf.item.locked ? "解锁" : "锁定";
	const prevHint = leaf.diff?.isNew
		? "无（本楼新增）"
		: formatMvuCompactValue(leaf.diff?.previousValue, 40);
	const run = async (fn: () => Promise<unknown>) => {
		setSaving(true);
		setErr(null);
		try {
			await fn();
		} finally {
			setSaving(false);
		}
	};
	const saveVal = (val: unknown) =>
		run(async () => {
			const res = await commitMvuLeafValue(leaf, val, ctx.onWrite);
			if (!res.ok) setErr(res.error);
			else if (res.written) setJsonOpen(false);
		});
	const reset = (open = false) => {
		setDraft(tracked);
		setErr(null);
		setJsonOpen(open);
	};
	const nested =
		nestedOpen && container ? expandNestedValue(leaf.item.value) : [];
	const cls = `mem-box mvu-row mem-row${leaf.diff ? " is-updated" : ""}${ctx.focus === leaf.item.target ? " is-focus" : ""}`;
	const editInput = (
		<input
			type="text"
			className="v4in mem-grow"
			style={{ padding: "4px 8px" }}
			inputMode={leaf.valueKind === "number" ? "decimal" : undefined}
			aria-label={`编辑 ${leaf.fullPath}${jsonOpen ? " JSON" : ""}`}
			aria-invalid={err ? "true" : "false"}
			aria-describedby={err ? errId : undefined}
			data-mvu-input={leaf.valueKind}
			disabled={disabled}
			value={draft}
			onChange={(e) => {
				setDraft(e.target.value);
				if (err) setErr(null);
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.preventDefault();
					reset();
				} else if (e.key === "Enter") {
					e.preventDefault();
					if (!isImeComposing(e) && (dirty || jsonOpen)) void saveVal(draft);
				}
			}}
		/>
	);

	return (
		<li
			className="mvu-node"
			style={dStyle(depth)}
			data-focus={leaf.item.target}
			data-mvu-path={leaf.fullPath}
		>
			<div className={cls}>
				<span className="mvu-key" title={leaf.fullPath}>
					{leaf.key}
				</span>
				<span className="pill mute">{KIND_LABELS[leaf.valueKind]}</span>
				{leaf.diff && (
					<>
						<span className="pill gold" data-testid="mvu-floor-updated">
							本楼更新
						</span>
						<span className="muted mem-xs">前值：{prevHint}</span>
					</>
				)}
				<div className="mem-row mem-grow">
					{leaf.valueKind === "boolean" ? (
						<>
							<Sw
								checked={leaf.item.value === true}
								disabled={disabled}
								label={`切换 ${leaf.fullPath}`}
								onChange={(next) => void saveVal(next)}
							/>
							<span className="muted mem-xs num">
								{String(leaf.item.value === true)}
							</span>
						</>
					) : scalar || jsonOpen ? (
						<>
							{editInput}
							{(dirty || jsonOpen) && (
								<button
									type="button"
									className="btn gold sm"
									disabled={disabled}
									onClick={() => void saveVal(draft)}
								>
									{saving ? "保存中…" : "保存"}
								</button>
							)}
							{jsonOpen && (
								<button
									type="button"
									className="btn ghost sm"
									disabled={disabled}
									onClick={() => reset()}
								>
									取消
								</button>
							)}
						</>
					) : (
						<>
							<span className="muted mem-xs num">
								{formatMvuCompactValue(leaf.item.value, 64)}
							</span>
							{container && (
								<button
									type="button"
									className="btn ghost sm"
									aria-expanded={nestedOpen}
									onClick={() => setNestedOpen((v) => !v)}
								>
									{nestedOpen ? "收起结构" : "展开结构"}
								</button>
							)}
							<button
								type="button"
								className="btn ghost sm"
								disabled={disabled}
								onClick={() => reset(true)}
							>
								编辑 JSON
							</button>
						</>
					)}
				</div>
				<div className="mem-row" style={{ marginInlineStart: "auto" }}>
					{ctx.storyId && leaf.item.floorNo > 0 && (
						<TLink
							className="mem-floor-link mem-xs num"
							to={playFloorPath(ctx.storyId, leaf.item.floorNo)}
							title={`跳转到正文第 ${leaf.item.floorNo} 楼`}
						>
							第 {leaf.item.floorNo} 楼
						</TLink>
					)}
					{leaf.item.locked && <span className="pill gold">已锁定</span>}
					<button
						type="button"
						className="btn ghost sm"
						aria-pressed={leaf.item.locked}
						aria-label={`${lockText} ${leaf.fullPath}`}
						disabled={disabled}
						onClick={() => void run(() => toggleMvuLeafLock(leaf, ctx.onWrite))}
					>
						{lockText}
					</button>
				</div>
			</div>
			{err && (
				<div id={errId} className="v4err" role="alert">
					{err}
				</div>
			)}
			{ctx.fieldErrorKey === leaf.item.target && ctx.problem(leaf.item.target)}
			{nestedOpen && container && renderNested(nested)}
		</li>
	);
}

/** DevTools 级 MVU 变量树面板（按需懒加载，编辑与锁定全走 `/memory/state` 网关）。 */
export function MvuTreePanel(props: MvuTreePanelProps) {
	const { items, headNodeId = null, currentFloorNo } = props;
	const tree = useMemo(
		() => buildMvuTree(items, { headNodeId, currentFloorNo }),
		[items, headNodeId, currentFloorNo],
	);
	const [query, setQuery] = useState(props.initialQuery ?? "");
	const [busyBranch, setBusyBranch] = useState<string | null>(null);
	const initOpen =
		props.initialExpandedIds ??
		tree.nodes.filter((n) => n.kind === "branch").map((n) => n.id);
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(
		() => new Set(initOpen),
	);
	const focusAnc = useMemo(
		() =>
			props.focus ? new Set(findAncestors(tree.nodes, props.focus)) : null,
		[props.focus, tree.nodes],
	);
	const filtered = useMemo(() => filterMvuTree(tree, query), [tree, query]);
	const activeQuery = query.trim() !== "";
	const isOpen = (id: string) =>
		expanded.has(id) ||
		Boolean(focusAnc?.has(id)) ||
		(activeQuery && filtered.autoExpandedIds.has(id));
	const toggleBranch = (id: string) =>
		setExpanded((p) => {
			const n = new Set(p);
			if (n.has(id)) n.delete(id);
			else n.add(id);
			return n;
		});
	const onSubtreeLock = async (b: MvuTreeBranch) => {
		setBusyBranch(b.id);
		try {
			await applyMvuSubtreeLock(b, props.onWrite);
		} finally {
			setBusyBranch(null);
		}
	};
	const leafCtx: LeafCtx = { ...props, busy: busyBranch !== null };

	const renderNodes = (nodes: readonly MvuTreeNode[], depth: number) =>
		nodes.map((node) => {
			if (node.kind === "leaf")
				return (
					<MvuLeafRow key={node.id} leaf={node} depth={depth} ctx={leafCtx} />
				);
			const open = isOpen(node.id);
			const info = summarizeSubtreeLock(node);
			const label = info.nextAction === "lock" ? "锁定此子树" : "解锁此子树";
			const title = `${label}（${node.fullPath} · ${info.targetLeaves.length} 项）`;
			return (
				<li key={node.id} className="mvu-node" style={dStyle(depth)}>
					<div className="mem-box mvu-row is-branch mem-between">
						<button
							type="button"
							className="btn ghost sm"
							aria-expanded={open}
							onClick={() => toggleBranch(node.id)}
						>
							<span aria-hidden="true">{open ? "▾" : "▸"}</span>{" "}
							<span className="mvu-key">{node.key}</span>
						</button>
						<div className="mem-row">
							<span className="pill mute num">{node.leafCount} 项</span>
							{node.lockedCount > 0 && (
								<span className="pill gold num">{`${node.lockedCount}/${node.leafCount} 已锁`}</span>
							)}
							{node.updatedCount > 0 && (
								<span className="pill gold num">
									本楼更新 {node.updatedCount}
								</span>
							)}
							<button
								type="button"
								className="btn ghost sm"
								disabled={busyBranch !== null}
								title={title}
								onClick={() => void onSubtreeLock(node)}
							>
								{busyBranch === node.id ? "处理中…" : label}
							</button>
						</div>
					</div>
					{open && (
						<ul className="mvu-tree mem-col">
							{renderNodes(node.children, depth + 1)}
						</ul>
					)}
				</li>
			);
		});

	if (tree.leafCount === 0) return null;
	const countText =
		filtered.matchedLeaves === tree.leafCount
			? `${tree.leafCount} 项`
			: `${filtered.matchedLeaves} / ${tree.leafCount} 项`;
	const clearBtn = (
		<button type="button" className="btn ghost sm" onClick={() => setQuery("")}>
			清空
		</button>
	);

	return (
		<section
			className="card mem-col"
			aria-label="MVU 变量树"
			data-testid="mvu-tree-panel"
			style={{ marginTop: 16, padding: 14 }}
		>
			<div className="mem-between">
				<div className="mem-row">
					<h3 style={{ margin: 0 }}>MVU 变量树</h3>
					<span className="pill mute num">共 {tree.leafCount} 项</span>
					{tree.lockedCount > 0 && (
						<span className="pill gold num">已锁 {tree.lockedCount}</span>
					)}
					{tree.updatedCount > 0 && (
						<span className="pill gold num">本楼更新 {tree.updatedCount}</span>
					)}
				</div>
				<div className="mem-row">
					{(
						[
							["全部展开", tree.branchIds],
							["全部收起", []],
						] as const
					).map(([text, ids]) => (
						<button
							key={text}
							type="button"
							className="btn ghost sm"
							disabled={!tree.branchIds.length}
							onClick={() => setExpanded(new Set(ids))}
						>
							{text}
						</button>
					))}
				</div>
			</div>
			<search className="mem-between" aria-label="搜索 MVU 变量">
				<input
					type="search"
					className="v4in mem-grow"
					aria-label="搜索 MVU 变量"
					placeholder="按路径或当前值搜索 MVU 变量…"
					spellCheck={false}
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
				<span className="muted num mem-xs mem-nowrap">{countText}</span>
				{activeQuery && clearBtn}
			</search>
			{filtered.nodes.length === 0 ? (
				<div className="mem-between">
					<span className="muted mem-xs">没有匹配的 MVU 变量。</span>
					{clearBtn}
				</div>
			) : (
				<ul className="mvu-tree mem-col">{renderNodes(filtered.nodes, 0)}</ul>
			)}
		</section>
	);
}

export default MvuTreePanel;
