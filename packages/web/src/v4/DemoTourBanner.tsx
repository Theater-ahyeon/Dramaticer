import type { StoryView } from "@dramaticer/protocol";
import { useState } from "react";
import { TLink } from "./ui";

const TOUR_DISMISS_PREFIX = "dramaticer.demoTourDismissed.";

/** 判断当前故事是否为内置 6 楼示例故事。 */
export function isDemoStory(
	story: Pick<StoryView, "title" | "tags"> | null | undefined,
): boolean {
	if (story === null || story === undefined) return false;
	if (story.tags?.includes("示例") === true) return true;
	return story.title.includes("雾钟戏院");
}

function readDismissed(storyId: string): boolean {
	try {
		return localStorage.getItem(`${TOUR_DISMISS_PREFIX}${storyId}`) === "1";
	} catch {
		return false;
	}
}

function writeDismissed(storyId: string): void {
	try {
		localStorage.setItem(`${TOUR_DISMISS_PREFIX}${storyId}`, "1");
	} catch {
		// 隐私模式下仅本次生效。
	}
}

/** 无写作模型时展示：内置示例故事展示 60 秒交互导览；普通故事展示温和的连接模型引导。 */
export function PlayNeedsModelNotice({
	storyId,
	story,
	onOpenTree,
	onJumpFloor6,
	onQuickConnectModel,
}: {
	readonly storyId: string;
	readonly story: Pick<StoryView, "title" | "tags"> | null | undefined;
	readonly onOpenTree?: () => void;
	readonly onJumpFloor6?: () => void;
	readonly onQuickConnectModel?: () => void;
}) {
	if (isDemoStory(story)) {
		return (
			<DemoTourBanner
				storyId={storyId}
				onOpenTree={onOpenTree}
				onJumpFloor6={onJumpFloor6}
				onQuickConnectModel={onQuickConnectModel}
			/>
		);
	}
	return (
		<output className="setup-banner play-setup-banner">
			<span>还没有连接写作模型，先配置模型后即可开始对话与推进。</span>
			{onQuickConnectModel ? (
				<button
					type="button"
					className="btn gold sm"
					onClick={onQuickConnectModel}
				>
					原地连接模型
				</button>
			) : (
				<TLink
					className="btn gold sm"
					to={`/settings?returnTo=${encodeURIComponent(`/stories/${encodeURIComponent(storyId)}/play`)}`}
				>
					前往配置模型
				</TLink>
			)}
		</output>
	);
}

/** 60 秒零成本示例故事交互导览条（替代无模型时的生硬警告条）。 */
export function DemoTourBanner({
	storyId,
	onOpenTree,
	onJumpFloor6,
	onQuickConnectModel,
	defaultDismissed,
}: {
	readonly storyId: string;
	readonly onOpenTree?: () => void;
	readonly onJumpFloor6?: () => void;
	readonly onQuickConnectModel?: () => void;
	readonly defaultDismissed?: boolean;
}) {
	const [dismissed, setDismissed] = useState<boolean>(
		() => defaultDismissed ?? readDismissed(storyId),
	);
	const [doneSteps, setDoneSteps] = useState<ReadonlySet<number>>(
		() => new Set(),
	);

	const markStep = (step: number) => {
		setDoneSteps((prev) => {
			if (prev.has(step)) return prev;
			const next = new Set(prev);
			next.add(step);
			return next;
		});
	};

	const settingsTarget = `/settings?returnTo=${encodeURIComponent(`/stories/${encodeURIComponent(storyId)}/play`)}`;

	if (dismissed) {
		return (
			<aside
				className="demo-tour-mini"
				aria-label="示例导览已收起"
				data-testid="demo-tour-mini"
			>
				<span className="muted">示例故事已就绪，接上模型即可续写第 7 楼。</span>
				<div className="demo-tour-mini-acts">
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => setDismissed(false)}
					>
						展开交互导览
					</button>
					{onQuickConnectModel ? (
						<button
							type="button"
							className="btn gold sm"
							onClick={onQuickConnectModel}
						>
							接上模型，续写第 7 楼
						</button>
					) : (
						<TLink className="btn gold sm" to={settingsTarget}>
							接上模型，续写第 7 楼
						</TLink>
					)}
				</div>
			</aside>
		);
	}

	return (
		<aside
			className="demo-tour-banner"
			aria-label="60 秒交互体验导览"
			data-testid="demo-tour-banner"
		>
			<div className="demo-tour-head">
				<div>
					<strong>60 秒零成本上手：不用先连模型，直接点着体验</strong>
					<p className="muted">
						完成下面 3 个轻量动作，立刻看懂 Dramaticer
						如何把故事当作可操纵系统来写。
					</p>
				</div>
				<button
					type="button"
					className="btn ghost sm"
					aria-label="收起导览"
					onClick={() => {
						writeDismissed(storyId);
						setDismissed(true);
					}}
				>
					收起
				</button>
			</div>
			<ol className="demo-tour-steps">
				<li data-done={doneSteps.has(1) ? "true" : undefined}>
					<button
						type="button"
						className="demo-tour-step-check"
						aria-pressed={doneSteps.has(1)}
						onClick={() => markStep(1)}
					>
						{doneSteps.has(1) ? "✓" : "1"}
					</button>
					<div className="demo-tour-step-body">
						<span>
							点击正文里带虚线的人物名（如 <b>周明灯</b>
							），直接查看并修改状态与知情范围。
						</span>
					</div>
				</li>
				<li data-done={doneSteps.has(2) ? "true" : undefined}>
					<button
						type="button"
						className="demo-tour-step-check"
						aria-pressed={doneSteps.has(2)}
						onClick={() => markStep(2)}
					>
						{doneSteps.has(2) ? "✓" : "2"}
					</button>
					<div className="demo-tour-step-body">
						<span>
							按 <kbd className="kbd">←</kbd> / <kbd className="kbd">→</kbd>{" "}
							切换第 6 楼两个候选版本，或在「对比」里查看结构化事实差异。
						</span>
						{onJumpFloor6 !== undefined ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									markStep(2);
									onJumpFloor6();
								}}
							>
								跳到第 6 楼
							</button>
						) : null}
					</div>
				</li>
				<li data-done={doneSteps.has(3) ? "true" : undefined}>
					<button
						type="button"
						className="demo-tour-step-check"
						aria-pressed={doneSteps.has(3)}
						onClick={() => markStep(3)}
					>
						{doneSteps.has(3) ? "✓" : "3"}
					</button>
					<div className="demo-tour-step-body">
						<span>
							划选任意一段正文试试「纠正事实并锁定」，或打开分支树切换走向。
						</span>
						{onOpenTree !== undefined ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									markStep(3);
									onOpenTree();
								}}
							>
								打开分支树
							</button>
						) : null}
					</div>
				</li>
			</ol>
			<div className="demo-tour-foot">
				<span className="muted">
					已完成 {doneSteps.size} / 3 步 · 连上任意 API 即可从第 7 楼接着写
				</span>
				<TLink className="btn gold sm" to={settingsTarget}>
					接上模型，续写第 7 楼
				</TLink>
			</div>
		</aside>
	);
}
