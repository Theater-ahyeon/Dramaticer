import type { CanonDirectionView, StorySettings } from "@dramaticer/protocol";
import {
	type Ref,
	memo,
	useCallback,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { useOverlay } from "../lib/overlay-stack";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { NextBackgroundNotice } from "./NextBackgroundNotice";
import {
	NextTopbarCacheSlot,
	formatCacheMicroBadgeText,
} from "./NextTopbarCacheSlot";
import { NextTopbarCapsule } from "./NextTopbarCapsule";
import type { StageLayoutMode } from "./next-context";
import type { TopbarCacheStats } from "./next-play-aces";
import { NEXT_TESTIDS } from "./testids";

export interface NextPlayTopbarProps {
	readonly storyId?: string;
	readonly adjustLimit?: Ref<() => void>;
	readonly settings?: StorySettings | null;
	readonly title: string;
	readonly canonInfo: CanonDirectionView | null;
	readonly stageMode: StageLayoutMode;
	readonly zenMode: boolean;
	readonly undoCount: number;
	readonly alertMessage: string | null;
	readonly isMobile?: boolean;
	readonly active?: boolean;
	readonly hasCardFrontend?: boolean;
	readonly heavyCardOpen?: boolean;
	readonly hasVisualStage?: boolean;
	readonly companionOpen?: boolean;
	readonly assistantOpen?: boolean;
	readonly assistantBadgeCount?: number;
	readonly cacheStats?: TopbarCacheStats | null;
	readonly onToggleBranch: () => void;
	readonly onSetStageMode: (mode: StageLayoutMode) => void;
	readonly onToggleZen: () => void;
	readonly onToggleHeavyCard?: () => void;
	readonly onToggleCompanion?: () => void;
	readonly onToggleTypo: () => void;
	readonly onUndo: () => void;
	readonly onToggleWorkbench: () => void;
	readonly onOpenInspector: () => void;
	readonly onOpenAssistant?: () => void;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
}

/** U6 顶栏与健康告警条：单枚上下文胶囊（支线/原著），移动端（<720px）主操作按钮严格 <= 4 枚。 */
export const NextPlayTopbar = memo(function NextPlayTopbar({
	storyId = "",
	adjustLimit,
	settings = null,
	title,
	canonInfo,
	stageMode,
	zenMode,
	undoCount,
	alertMessage,
	isMobile = false,
	active = true,
	hasCardFrontend = false,
	heavyCardOpen = false,
	hasVisualStage = false,
	companionOpen = false,
	assistantOpen = false,
	assistantBadgeCount = 0,
	cacheStats = null,
	onToggleBranch,
	onSetStageMode,
	onToggleZen,
	onToggleHeavyCard,
	onToggleCompanion,
	onToggleTypo,
	onUndo,
	onToggleWorkbench,
	onOpenInspector,
	onOpenAssistant,
	onSettingsUpdated,
}: NextPlayTopbarProps) {
	const { diagnosticCount, enabled: hostEnabled } = useStorySandboxHost();
	const moreButton = useRef<HTMLButtonElement>(null);
	const morePanel = useRef<HTMLDivElement>(null);
	const [moreOpen, setMoreOpen] = useState(false);
	const [capsuleOpen, setCapsuleOpen] = useState<boolean | "limit">(false);
	useImperativeHandle(
		adjustLimit,
		() => () => {
			setMoreOpen(false);
			setCapsuleOpen("limit");
		},
		[],
	);

	const closeMore = useCallback(() => {
		setMoreOpen(false);
	}, []);

	const handleMobileCapsuleOpenChange = useCallback((next: boolean) => {
		if (next) setMoreOpen(false);
		setCapsuleOpen(next);
	}, []);

	useEffect(() => {
		if (!storyId) {
			setCapsuleOpen(false);
			return;
		}
		setCapsuleOpen(false);
	}, [storyId]);

	useEffect(() => {
		if (!isMobile) {
			setMoreOpen(false);
		}
	}, [isMobile]);

	useOverlay({
		id: "next-topbar-more-popover",
		open: active && moreOpen,
		onClose: closeMore,
		kind: "popover",
	});

	// G7：全局键盘监听必须受 active 守卫。
	useEffect(() => {
		if (!active || !moreOpen || typeof window === "undefined") return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				moreButton.current?.focus();
				setMoreOpen(false);
			}
		};
		const dismiss = (e: PointerEvent) => {
			if (
				!morePanel.current?.contains(e.target as Node) &&
				!moreButton.current?.contains(e.target as Node)
			)
				closeMore();
		};
		document.addEventListener("pointerdown", dismiss);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", dismiss);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [active, moreOpen, closeMore]);

	const storyControls = (
		<>
			{" "}
			{hasCardFrontend && hostEnabled && onToggleHeavyCard !== undefined ? (
				<button
					type="button"
					className={heavyCardOpen ? "next-btn next-btn-primary" : "next-btn"}
					data-testid={NEXT_TESTIDS.heavyCardToggleBtn}
					onClick={() => {
						onToggleHeavyCard();
						closeMore();
					}}
				>
					原卡面板{diagnosticCount ? ` · ${diagnosticCount}` : null}
				</button>
			) : null}
			{onOpenAssistant !== undefined ? (
				<button
					type="button"
					className={assistantOpen ? "next-btn next-btn-primary" : "next-btn"}
					data-testid={NEXT_TESTIDS.topbarAssistantBtn}
					onClick={() => {
						onOpenAssistant();
						closeMore();
					}}
				>
					助手{assistantBadgeCount > 0 ? ` (${assistantBadgeCount})` : ""}
				</button>
			) : null}
		</>
	);
	const secondaryControls = (
		<>
			<button
				type="button"
				className={
					stageMode === "book" ? "next-btn next-btn-primary" : "next-btn"
				}
				data-testid={NEXT_TESTIDS.stageToggleBook}
				onClick={() => {
					onSetStageMode("book");
					closeMore();
				}}
			>
				书卷
			</button>
			<button
				type="button"
				className={
					stageMode === "theater" ? "next-btn next-btn-primary" : "next-btn"
				}
				data-testid={NEXT_TESTIDS.stageToggleTheater}
				onClick={() => {
					onSetStageMode("theater");
					closeMore();
				}}
			>
				剧场排版
			</button>
			<button
				type="button"
				className={zenMode ? "next-btn next-btn-primary" : "next-btn"}
				data-testid={NEXT_TESTIDS.stageToggleZen}
				onClick={() => {
					onToggleZen();
					closeMore();
				}}
			>
				专注阅读
			</button>
			{hasVisualStage && onToggleCompanion !== undefined ? (
				<button
					type="button"
					className={companionOpen ? "next-btn next-btn-primary" : "next-btn"}
					data-testid={NEXT_TESTIDS.companionToggleBtn}
					onClick={() => {
						onToggleCompanion();
						closeMore();
					}}
				>
					伴侣舞台
				</button>
			) : null}
			<button
				type="button"
				className="next-btn"
				data-testid={NEXT_TESTIDS.typographyBtn}
				onClick={() => {
					onToggleTypo();
					closeMore();
				}}
			>
				排版
			</button>
		</>
	);

	const desktopCapsuleNode =
		!isMobile && storyId ? (
			<NextTopbarCapsule
				storyId={storyId}
				settings={settings}
				active={active}
				open={Boolean(capsuleOpen)}
				focusLimit={capsuleOpen === "limit"}
				onOpenChange={setCapsuleOpen}
				onSettingsUpdated={onSettingsUpdated}
			/>
		) : null;

	const mobileCapsuleTriggerNode =
		isMobile && storyId ? (
			<NextTopbarCapsule
				storyId={storyId}
				settings={settings}
				active={active}
				open={Boolean(capsuleOpen)}
				focusLimit={capsuleOpen === "limit"}
				onOpenChange={handleMobileCapsuleOpenChange}
				renderPopover={false}
				onSettingsUpdated={onSettingsUpdated}
			/>
		) : null;

	const mobileCapsulePopoverNode =
		isMobile && storyId ? (
			<NextTopbarCapsule
				storyId={storyId}
				settings={settings}
				active={active}
				open={Boolean(capsuleOpen)}
				focusLimit={capsuleOpen === "limit"}
				onOpenChange={setCapsuleOpen}
				renderTrigger={false}
				onSettingsUpdated={onSettingsUpdated}
			/>
		) : null;

	return (
		<>
			<header
				className="next-play-topbar"
				data-testid={NEXT_TESTIDS.playTopbar}
			>
				<div className="next-play-topbar-group">
					<strong className="next-play-topbar-title">{title}</strong>
					<span data-testid={NEXT_TESTIDS.contextCapsule}>
						{canonInfo !== null ? (
							<span
								className="next-badge next-badge-accent"
								data-testid={NEXT_TESTIDS.canonTrackBadge}
							>
								{canonInfo.pendingAdvance > 0 ? "蝴蝶轨·已改写" : "原著轨"}
							</span>
						) : (
							<button
								type="button"
								className="next-btn"
								data-testid={NEXT_TESTIDS.branchDropdownBtn}
								onClick={onToggleBranch}
							>
								支线 ▾
							</button>
						)}
					</span>
				</div>

				<div className="next-play-topbar-group">
					{isMobile ? null : (
						<>
							{desktopCapsuleNode}
							{storyControls}
						</>
					)}
					<button
						type="button"
						className="next-btn"
						disabled={undoCount === 0}
						hidden={undoCount === 0}
						data-testid={NEXT_TESTIDS.undoBtn}
						onClick={onUndo}
					>
						撤销{undoCount > 0 ? ` (${undoCount})` : ""}
					</button>
					<button
						type="button"
						className="next-btn"
						data-testid={NEXT_TESTIDS.workbenchToggleBtn}
						onClick={onToggleWorkbench}
					>
						工作台
					</button>
					<button
						type="button"
						className={moreOpen ? "next-btn next-btn-primary" : "next-btn"}
						aria-haspopup="menu"
						title={
							cacheStats ? formatCacheMicroBadgeText(cacheStats) : undefined
						}
						aria-expanded={moreOpen}
						ref={moreButton}
						data-testid={NEXT_TESTIDS.topbarMoreBtn}
						onClick={() => setMoreOpen((v) => !v)}
					>
						更多 ▾
					</button>
				</div>
			</header>

			{moreOpen ? (
				<div
					ref={morePanel}
					role="menu"
					aria-label="更多操作"
					className="next-popover next-topbar-more-popover"
					data-overlay-open="1"
					data-testid={NEXT_TESTIDS.topbarMorePopover}
				>
					<div className="next-stack">
						{mobileCapsuleTriggerNode}
						{isMobile ? storyControls : null}
						{secondaryControls}
						{cacheStats ? (
							<NextTopbarCacheSlot stats={cacheStats} isMobile />
						) : null}
						{cacheStats ? (
							<button
								type="button"
								className="next-btn"
								data-testid={NEXT_TESTIDS.topbarCacheOpenBtn}
								onClick={() => {
									closeMore();
									onOpenInspector();
								}}
							>
								查看模型请求
							</button>
						) : null}
					</div>
				</div>
			) : null}

			{mobileCapsulePopoverNode}

			<NextBackgroundNotice storyId={storyId} active={active} />

			{alertMessage !== null ? (
				<div
					role="alert"
					className="next-health-alert"
					data-testid={NEXT_TESTIDS.healthAlertBanner}
				>
					<span>{alertMessage}</span>
					<button type="button" className="next-btn" onClick={onOpenInspector}>
						查看检视器
					</button>
				</div>
			) : null}
		</>
	);
});
