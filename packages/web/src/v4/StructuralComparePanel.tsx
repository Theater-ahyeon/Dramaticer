import type {
	StructuralCompareView,
	StructuralLineDiff,
} from "@dramaticer/protocol";
import { api } from "../api";
import "./BranchCompare.css";
import { localizeDisplayValue } from "./memory-localize";
import { errorText, useLoad } from "./ui";

function display(value: unknown): string {
	if (value === null || value === undefined) return "无";
	if (typeof value === "string") return String(localizeDisplayValue(value));
	return JSON.stringify(value) ?? String(value);
}

function formatLineSummary(line: StructuralLineDiff["a"]): string {
	if (line === null) return "无";
	const base = `${line.who}想要${line.want}`;
	const obstacle = line.obstacle.trim()
		? `（阻碍：${line.obstacle.trim()}）`
		: "";
	const countdown =
		line.countdown === null ? "" : ` · 倒计时 ${line.countdown} 拍`;
	return `${base}${obstacle}${countdown}`;
}

function CompareRow({
	label,
	a,
	b,
}: {
	readonly label: string;
	readonly a: string;
	readonly b: string;
}) {
	return (
		<li className="bc-row">
			<span className="bc-label">{label}</span>
			<span className="bc-a">{a}</span>
			<span className="bc-b">{b}</span>
		</li>
	);
}

/** 两个候选或分支版本的结构化后果对照：状态、剧情线、知情范围。只列差异（零 LLM）。 */
export function StructuralComparePanel({
	storyId,
	aNodeId,
	bNodeId,
	initialData,
}: {
	readonly storyId: string;
	readonly aNodeId: string;
	readonly bNodeId: string;
	readonly initialData?: StructuralCompareView | null;
}) {
	const view = useLoad<StructuralCompareView>(
		() =>
			initialData !== undefined && initialData !== null
				? Promise.resolve(initialData)
				: api.getStructuralCompare(storyId, aNodeId, bNodeId),
		[storyId, aNodeId, bNodeId, initialData],
	);
	const data = initialData ?? view.data;

	if (view.error !== null && data === null) {
		return (
			<div className="bc-panel bc-error" role="alert">
				<span>{errorText(view.error)}</span>
				<button type="button" className="btn ghost sm" onClick={view.reload}>
					重试
				</button>
			</div>
		);
	}
	if (data === null) return <p className="v4empty">正在对照两个版本…</p>;

	const empty =
		data.state.length === 0 &&
		data.lines.length === 0 &&
		data.secrets.length === 0;
	return (
		<div className="bc-panel">
			<p className="bc-scope">
				只列两支既有事实的差异，不预测尚未生成的后续内容。
				{data.ancestor === null
					? " 两支没有共同祖先。"
					: ` 共同祖先：第 ${data.ancestor.floorNo ?? "?"} 楼。`}
				{` 左：第 ${data.a.floorNo ?? "?"} 楼 · 右：第 ${data.b.floorNo ?? "?"} 楼。`}
			</p>
			{empty ? (
				<p className="v4empty">两个版本的结构化事实没有差异。</p>
			) : (
				<>
					{data.state.length === 0 ? null : (
						<section aria-label="状态差异">
							<h4>状态 · {data.state.length}</h4>
							<ul className="bc-list">
								{data.state.map((diff) => (
									<CompareRow
										key={diff.path.join("/")}
										label={diff.label}
										a={display(diff.a)}
										b={display(diff.b)}
									/>
								))}
							</ul>
						</section>
					)}
					{data.lines.length === 0 ? null : (
						<section aria-label="剧情线差异">
							<h4>剧情线 · {data.lines.length}</h4>
							<ul className="bc-list">
								{data.lines.map((diff) => (
									<CompareRow
										key={diff.id}
										label={diff.id}
										a={formatLineSummary(diff.a)}
										b={formatLineSummary(diff.b)}
									/>
								))}
							</ul>
						</section>
					)}
					{data.secrets.length === 0 ? null : (
						<section aria-label="知情范围差异">
							<h4>知情 · {data.secrets.length}</h4>
							<ul className="bc-list">
								{data.secrets.map((diff) => (
									<CompareRow
										key={diff.id}
										label={diff.text}
										a={diff.a === null ? "无" : diff.a.join("、") || "未列"}
										b={diff.b === null ? "无" : diff.b.join("、") || "未列"}
									/>
								))}
							</ul>
						</section>
					)}
				</>
			)}
		</div>
	);
}

export default StructuralComparePanel;
