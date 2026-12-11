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

/** 输入台「＋」展开后的本轮选项面板：视图工具、本轮开关、统一「切入下一场」与原著定位。 */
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
	notesOn,
	onToggleNotes,
	quickOpen,
	onToggleQuick,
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
	readonly notesOn?: boolean;
	readonly onToggleNotes?: () => void;
	readonly quickOpen?: boolean;
	readonly onToggleQuick?: () => void;
}) {
	const submitNextScene = () => {
		const time = jumpTo.trim();
		if (time !== "") {
			onJumpToChange("");
			void onSceneControl(
				{ kind: "jump-time", time },
				`已切入下一场 · ${time}`,
			);
			return;
		}
		void onSceneControl({ kind: "end-scene" }, "已切入下一场，正在整理记忆");
	};

	return (
		<div className="meta">
			{onToggleNotes !== undefined || onToggleQuick !== undefined ? (
				<div className="metagroup" aria-label="输入与批注工具">
					<span className="label metatitle">输入与批注</span>
					<div className="once-list">
						{onToggleNotes !== undefined ? (
							<button
								type="button"
								className="tog"
								aria-pressed={notesOn === true}
								title="在正文右侧显示或隐藏系统侧边记录"
								onClick={onToggleNotes}
							>
								侧边记录
							</button>
						) : null}
						{onToggleQuick !== undefined ? (
							<button
								type="button"
								className="tog"
								aria-pressed={quickOpen === true}
								aria-controls="quick-cmd-bar"
								title="在输入台上方展开或收起常用快捷指令"
								onClick={onToggleQuick}
							>
								快捷指令
							</button>
						) : null}
					</div>
				</div>
			) : null}
			<div className="metagroup" aria-label="本轮开关">
				<OncePanel switches={switchView} once={once} onChange={onOnceChange} />
			</div>
			{hasLastAssistant || (canonBound !== null && canonBound !== undefined) ? (
				<div className="metagroup" aria-label="场景控制">
					<span className="label metatitle">切入下一场</span>
					{!hasLastAssistant ? null : (
						<form
							className="scenectl"
							onSubmit={(event) => {
								event.preventDefault();
								submitNextScene();
							}}
						>
							<input
								className="v4in"
								aria-label="下一场时间（可选）"
								placeholder="可选：跳到的时间（如 次日清晨）"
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
								className="btn gold sm"
								disabled={busy}
								title="收束当前场并切入下一场（留空即自然换场并整理记忆，填时间则同步时间跳跃）"
							>
								切入下一场
							</button>
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy}
								title="仅标记换场，不触发场末记忆整理"
								onClick={() => {
									const time = jumpTo.trim();
									if (time !== "") onJumpToChange("");
									void onSceneControl(
										{
											kind: "scene-cut",
											...(time === "" ? {} : { time }),
										},
										"已仅换场",
									);
								}}
							>
								仅换场
							</button>
						</form>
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
