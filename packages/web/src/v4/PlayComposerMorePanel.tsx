import type { StoryFeatureSwitchView } from "@dramaticer/core";
import type { StoryCanonBindingView } from "@dramaticer/protocol";
import {
	ONCE_SWITCH_IDS,
	type OnceOverrides,
	onceValue,
	toggleOnce,
} from "./once";
import { isImeComposing } from "./ui";

/** 输入台的本轮临时开关：直接平铺在「本轮选项」内，只随下一次发送生效。 */
function OncePanel({
	switches,
	once,
	onChange,
}: {
	readonly switches: ReadonlyMap<string, StoryFeatureSwitchView>;
	readonly once: OnceOverrides;
	readonly onChange: (next: OnceOverrides) => void;
}) {
	const items = ONCE_SWITCH_IDS.flatMap((id) => {
		const view = switches.get(id);
		return view !== undefined && view.kind === "toggle" && view.wired
			? [{ id, view, story: view.value === true }]
			: [];
	});
	if (items.length === 0) return null;
	const count = Object.keys(once).length;
	return (
		<div className="once">
			<span className="label metatitle once-title">
				{count === 0 ? "本轮开关" : `本轮开关 · 改了 ${count} 项`}
			</span>
			<div className="once-list">
				{items.map(({ id, view, story }) => (
					<button
						type="button"
						key={id}
						className="tog"
						aria-pressed={onceValue(once, id, story)}
						data-changed={once[id] === undefined ? undefined : ""}
						title={view.description}
						onClick={() => onChange(toggleOnce(once, id, story))}
					>
						{view.label}
					</button>
				))}
			</div>
		</div>
	);
}

/** 输入台展开后的「本轮选项」面板：本轮开关、场景切换/时间跳跃与原著事件跳转。 */
export function PlayComposerMorePanel({
	switchView,
	once,
	onOnceChange,
	hasLastAssistant,
	canonBound,
	busy,
	jumpTo,
	onJumpToChange,
	fromHere,
	onFromHereChange,
	onSceneControl,
	onJumpCanon,
}: {
	readonly switchView: ReadonlyMap<string, StoryFeatureSwitchView>;
	readonly once: OnceOverrides;
	readonly onOnceChange: (next: OnceOverrides) => void;
	readonly hasLastAssistant: boolean;
	readonly canonBound: StoryCanonBindingView | null | undefined;
	readonly busy: boolean;
	readonly jumpTo: string;
	readonly onJumpToChange: (value: string) => void;
	readonly fromHere: string;
	readonly onFromHereChange: (value: string) => void;
	readonly onSceneControl: (
		body:
			| { readonly kind: "scene-cut"; readonly time?: string }
			| { readonly kind: "end-scene" }
			| { readonly kind: "jump-time"; readonly time: string },
		doneText: string,
	) => Promise<void>;
	readonly onJumpCanon: (eventId: string) => Promise<boolean>;
}) {
	return (
		<div className="meta">
			<div className="metagroup" aria-label="本轮开关">
				<OncePanel switches={switchView} once={once} onChange={onOnceChange} />
			</div>
			{hasLastAssistant || (canonBound !== null && canonBound !== undefined) ? (
				<div className="metagroup" aria-label="场景控制">
					<span className="label metatitle">场景控制</span>
					{!hasLastAssistant ? null : (
						<>
							<div className="scenectl">
								<button
									type="button"
									className="btn sm"
									disabled={busy}
									title="直接切换至下一场景，不触发场末记忆整理"
									onClick={() => {
										const time = jumpTo.trim();
										if (time !== "") onJumpToChange("");
										void onSceneControl(
											{
												kind: "scene-cut",
												...(time === "" ? {} : { time }),
											},
											"已切入新场景",
										);
									}}
								>
									切入新场景
								</button>
								<button
									type="button"
									className="btn sm"
									disabled={busy}
									title="收束当前场景并触发场末记忆整理"
									onClick={() =>
										void onSceneControl(
											{ kind: "end-scene" },
											"当前场已结束，正在整理记忆",
										)
									}
								>
									结束当前场
								</button>
								<form
									className="jumpto"
									onSubmit={(event) => {
										event.preventDefault();
										const time = jumpTo.trim();
										if (time === "") return;
										onJumpToChange("");
										void onSceneControl(
											{ kind: "jump-time", time },
											`已跳到${time}`,
										);
									}}
								>
									<span className="jumpto-label">跳到</span>
									<input
										className="v4in"
										aria-label="跳到的时间"
										placeholder="某个时间"
										value={jumpTo}
										onChange={(event) => onJumpToChange(event.target.value)}
										onKeyDown={(event) => {
											if (event.key === "Enter" && isImeComposing(event)) {
												event.preventDefault();
											}
										}}
									/>
									<button
										type="submit"
										className="btn sm"
										disabled={busy || jumpTo.trim() === ""}
									>
										跳转
									</button>
								</form>
							</div>
							<span className="metahint">
								「切入新场景」仅换场；「结束当前场」会同时触发场末记忆整理。
							</span>
						</>
					)}
					{canonBound === null || canonBound === undefined ? null : (
						<div className="canonctl" aria-label="原著">
							<span>
								原著 · {canonBound.currentEvent?.title ?? "—"}
								{canonBound.pendingAdvance > 0
									? ` · 待推进 ${canonBound.pendingAdvance} 件`
									: ""}
							</span>
							<select
								className="v4in"
								aria-label="从这里开始"
								value={fromHere}
								onChange={(event) => onFromHereChange(event.target.value)}
							>
								<option value="">从这里开始…</option>
								{canonBound.timeline.map((event) => (
									<option key={event.id} value={event.id}>
										{event.eventOrdinal}. {event.title}
									</option>
								))}
							</select>
							<button
								type="button"
								className="btn sm"
								disabled={fromHere === "" || busy}
								onClick={() =>
									void onJumpCanon(fromHere).then((ok) => {
										if (ok) onFromHereChange("");
									})
								}
							>
								跳到这里
							</button>
						</div>
					)}
				</div>
			) : null}
		</div>
	);
}
