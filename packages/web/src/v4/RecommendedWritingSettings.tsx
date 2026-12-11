import type { WritingView } from "@dramaticer/protocol";
import { api } from "../api";
import { errorText, sp, useToast } from "./ui";
import "./w0-wiring.css";

interface DialDescriptor {
	readonly id: string;
	readonly title: string;
	readonly choices?: readonly {
		readonly value: string;
		readonly label: string;
	}[];
}

interface SwitchDescriptor {
	readonly id: string;
	readonly title: string;
}

export interface RecommendedWritingRow {
	readonly id: string;
	readonly title: string;
	readonly current: string;
	readonly recommended: string;
	readonly value: string | boolean;
}

function displayDialValue(
	descriptor: DialDescriptor,
	value: string | boolean,
): string {
	if (typeof value === "boolean") return value ? "开启" : "关闭";
	return (
		descriptor.choices?.find((choice) => choice.value === value)?.label ?? value
	);
}

/** 只列出角色卡实际推荐的选项，保持当前值与推荐值可对照。 */
export function buildRecommendedWritingRows(
	view: WritingView,
	dials: readonly DialDescriptor[],
	switches: readonly SwitchDescriptor[],
): RecommendedWritingRow[] {
	if (view.recommended === null) return [];
	const rows: RecommendedWritingRow[] = [];
	for (const descriptor of [...dials, ...switches]) {
		const recommended =
			view.recommended[descriptor.id as keyof typeof view.recommended];
		if (recommended === undefined) continue;
		const current = view.dials[descriptor.id as keyof typeof view.dials];
		if (current === recommended) continue;
		rows.push({
			id: descriptor.id,
			title: descriptor.title,
			current: displayDialValue(descriptor, current),
			recommended: displayDialValue(descriptor, recommended),
			value: recommended,
		});
	}
	return rows;
}

/** 角色卡推荐配置的逐项对照与恢复；恢复仍走故事写作接口。 */
export function RecommendedWritingSettings({
	storyId,
	view,
	dials,
	switches,
	onRestored,
}: {
	readonly storyId: string;
	readonly view: WritingView;
	readonly dials: readonly DialDescriptor[];
	readonly switches: readonly SwitchDescriptor[];
	readonly onRestored: () => void;
}) {
	const toast = useToast();
	const rows = buildRecommendedWritingRows(view, dials, switches);
	if (view.recommended === null || rows.length === 0) return null;

	const restore = async (row: RecommendedWritingRow): Promise<void> => {
		try {
			await api.call("PUT", sp(storyId, "/writing"), {
				[row.id]: row.value,
			});
			onRestored();
			toast(`「${row.title}」已恢复推荐值`);
		} catch (error: unknown) {
			toast(errorText(error));
		}
	};

	return (
		<section
			className="w0-recommended-writing"
			aria-labelledby="w0-recommended-writing-title"
			data-testid="recommended-writing-settings"
		>
			<h3 id="w0-recommended-writing-title">推荐配置对照</h3>
			<div className="w0-settings-scroll">
				<table className="w0-settings-table w0-recommended-table">
					<caption>角色卡推荐配置</caption>
					<thead>
						<tr className="w0-recommended-row w0-recommended-head">
							<th scope="col">设置</th>
							<th scope="col">当前值</th>
							<th scope="col">推荐值</th>
							<th scope="col">操作</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => (
							<tr className="w0-recommended-row" key={row.id}>
								<th scope="row">{row.title}</th>
								<td>{row.current}</td>
								<td>{row.recommended}</td>
								<td>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => void restore(row)}
									>
										恢复推荐
									</button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}
