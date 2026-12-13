import type {
	NodeRegenerateRequest,
	StoryGreetingsView,
	StoryPathNode,
} from "@dramaticer/protocol";
import { memo, useEffect, useState } from "react";
import { useOverlay } from "../lib/overlay-stack";
import { NEXT_TESTIDS } from "./testids";

export type RerollReasonValue = NonNullable<NodeRegenerateRequest["reason"]>;

export const REROLL_REASON_OPTIONS: readonly {
	readonly value: RerollReasonValue;
	readonly label: string;
}[] = [
	{ value: "not-progressed", label: "没推进" },
	{ value: "ignored-instruction", label: "没听我的" },
	{ value: "format", label: "格式乱" },
	{ value: "off-character", label: "人设不对" },
	{ value: "too-short", label: "太短" },
	{ value: "avoid-line", label: "别推这条线" },
];

export interface NextRerollReasonMenuProps {
	readonly open: boolean;
	readonly active?: boolean;
	readonly onClose: () => void;
	readonly onSelectReason: (
		reason?: RerollReasonValue,
		customReason?: string,
	) => void;
}

/** 末楼「重写 ▾」原因菜单：直连 `rerollReason` 与自定义改写要求。 */
export const NextRerollReasonMenu = memo(function NextRerollReasonMenu({
	open,
	active = true,
	onClose,
	onSelectReason,
}: NextRerollReasonMenuProps) {
	const [customReason, setCustomReason] = useState("");
	useOverlay({
		id: "next-reroll-reason-menu",
		open: active && open,
		onClose,
		kind: "menu",
	});

	useEffect(() => {
		if (!open) setCustomReason("");
	}, [open]);

	if (!open) return null;

	const submitCustom = () => {
		const trimmed = customReason.trim();
		if (!trimmed) return;
		onClose();
		onSelectReason("ignored-instruction", trimmed);
	};

	return (
		<div
			role="menu"
			aria-label="选择重写原因"
			className="next-popover"
			style={{
				position: "absolute",
				bottom: "36px",
				left: 0,
				minWidth: "240px",
				zIndex: 20,
			}}
			data-overlay-open="1"
			data-testid={NEXT_TESTIDS.floorRerollMenu}
		>
			<div className="next-stack">
				<button
					type="button"
					role="menuitem"
					className="next-btn next-btn-ghost"
					data-testid={`${NEXT_TESTIDS.floorRerollOptionPrefix}none`}
					onClick={() => {
						onClose();
						onSelectReason(undefined);
					}}
				>
					直接重写（不附原因）
				</button>
				{REROLL_REASON_OPTIONS.map((opt) => (
					<button
						key={opt.value}
						type="button"
						role="menuitem"
						className="next-btn next-btn-ghost"
						data-testid={`${NEXT_TESTIDS.floorRerollOptionPrefix}${opt.value}`}
						onClick={() => {
							onClose();
							onSelectReason(opt.value);
						}}
					>
						{opt.label}
					</button>
				))}
				<div className="next-row">
					<input
						type="text"
						className="next-input"
						style={{ flex: 1 }}
						aria-label="自定义重写原因"
						placeholder="自定义原因（如：节奏更慢）"
						value={customReason}
						data-testid={NEXT_TESTIDS.floorRerollCustomInput}
						onChange={(e) => setCustomReason(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								submitCustom();
							}
						}}
					/>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={!customReason.trim()}
						data-testid={NEXT_TESTIDS.floorRerollCustomSubmit}
						onClick={submitCustom}
					>
						重写
					</button>
				</div>
			</div>
		</div>
	);
});

/** 第 0 楼备用开场白行内切换器 `‹ 1/N ›`。 */
export const NextFloorGreetingSwitcher = memo(
	function NextFloorGreetingSwitcher({
		greetings,
		busy,
		disabled,
		onChooseGreeting,
	}: {
		readonly greetings: StoryGreetingsView;
		readonly busy: boolean;
		readonly disabled: boolean;
		readonly onChooseGreeting?: (index: number) => void;
	}) {
		const total = greetings.greetings.length;
		if (!greetings.atOpening || total <= 1) return null;
		const current = greetings.current ?? 0;

		return (
			<span
				className="next-swipe-inline"
				data-testid={NEXT_TESTIDS.floorGreetingSwitcher}
			>
				<button
					type="button"
					className="next-swipe-step"
					aria-label="上一条开场白"
					disabled={current <= 0 || busy || disabled}
					data-testid={NEXT_TESTIDS.floorGreetingPrev}
					onClick={(event) => {
						event.stopPropagation();
						onChooseGreeting?.(current - 1);
					}}
				>
					‹
				</button>
				<span
					className="next-swipe-badge"
					aria-label={`当前第 ${current + 1} 条开场白，共 ${total} 条`}
					data-testid={NEXT_TESTIDS.floorGreetingBadge}
				>
					{current + 1}/{total}
				</span>
				<button
					type="button"
					className="next-swipe-step"
					aria-label="下一条开场白"
					disabled={current >= total - 1 || busy || disabled}
					data-testid={NEXT_TESTIDS.floorGreetingNext}
					onClick={(event) => {
						event.stopPropagation();
						onChooseGreeting?.(current + 1);
					}}
				>
					›
				</button>
			</span>
		);
	},
);

/** 剧场模式楼层角色名与头像头栏（图片失效自动降级为首字徽章）。 */
export const NextFloorTheaterHead = memo(function NextFloorTheaterHead({
	nodeId,
	speakerName,
	avatarUrl,
	onAvatarError,
}: {
	readonly nodeId: string;
	readonly speakerName: string;
	readonly avatarUrl: string | null;
	readonly onAvatarError: (url: string) => void;
}) {
	const initial = speakerName.slice(0, 1) || "角";
	return (
		<div
			className="next-floor-head"
			data-testid={`${NEXT_TESTIDS.floorTheaterHeadPrefix}${nodeId}`}
		>
			{avatarUrl ? (
				<img
					src={avatarUrl}
					alt={speakerName}
					className="next-avatar-sm"
					data-testid={`${NEXT_TESTIDS.floorTheaterAvatarPrefix}${nodeId}`}
					onError={() => onAvatarError(avatarUrl)}
				/>
			) : (
				<span
					className="next-avatar-sm"
					aria-hidden="true"
					style={{
						display: "inline-flex",
						alignItems: "center",
						justifyContent: "center",
						fontWeight: 600,
					}}
					data-testid={`${NEXT_TESTIDS.floorTheaterAvatarPrefix}${nodeId}`}
				>
					{initial}
				</span>
			)}
			<span data-testid={`${NEXT_TESTIDS.floorTheaterNamePrefix}${nodeId}`}>
				{speakerName}
			</span>
		</div>
	);
});

/** 多版本楼层行内切换控件 `‹ i/n ›`。 */
export const NextFloorSwipeInline = memo(function NextFloorSwipeInline({
	node,
	siblingIdx,
	siblingCount,
	onSwitchCandidate,
	onOpenVersions,
}: {
	readonly node: StoryPathNode;
	readonly siblingIdx: number;
	readonly siblingCount: number;
	readonly onSwitchCandidate?: (node: StoryPathNode, delta: -1 | 1) => void;
	readonly onOpenVersions: (node: StoryPathNode) => void;
}) {
	if (siblingCount <= 1) return null;
	return (
		<span className="next-swipe-inline">
			<button
				type="button"
				className="next-swipe-step"
				aria-label="上一个版本"
				disabled={siblingIdx <= 1}
				data-testid={`${NEXT_TESTIDS.floorSwipePrevPrefix}${node.id}`}
				onClick={(e) => {
					e.stopPropagation();
					if (onSwitchCandidate) onSwitchCandidate(node, -1);
					else onOpenVersions(node);
				}}
			>
				‹
			</button>
			<button
				type="button"
				className="next-swipe-badge"
				aria-label={`切换版本，当前第 ${siblingIdx} 个，共 ${siblingCount} 个`}
				data-testid={`${NEXT_TESTIDS.floorSwipeBadgePrefix}${node.id}`}
				onClick={(e) => {
					e.stopPropagation();
					onOpenVersions(node);
				}}
			>
				{siblingIdx}/{siblingCount}
			</button>
			<button
				type="button"
				className="next-swipe-step"
				aria-label="下一个版本"
				disabled={siblingIdx >= siblingCount}
				data-testid={`${NEXT_TESTIDS.floorSwipeNextPrefix}${node.id}`}
				onClick={(e) => {
					e.stopPropagation();
					if (onSwitchCandidate) onSwitchCandidate(node, 1);
					else onOpenVersions(node);
				}}
			>
				›
			</button>
		</span>
	);
});
