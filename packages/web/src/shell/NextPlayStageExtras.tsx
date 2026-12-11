import type { StorySandboxHostBootstrapView } from "@dramaticer/protocol";
import { Suspense, lazy, memo, useEffect, useState } from "react";
import { api } from "../api";
import type { AvatarPoseState } from "../features/companion/avatar-renderer";
import { useOverlay } from "../lib/overlay-stack";
import { NEXT_TESTIDS } from "./testids";

const HeavyCardStageHost = lazy(() =>
	import("../features/heavy-card/HeavyCardStageHost").then((m) => ({
		default: m.HeavyCardStageHost,
	})),
);
const CompanionStage = lazy(() =>
	import("../features/companion/CompanionStage").then((m) => ({
		default: m.CompanionStage,
	})),
);
const LazyBranchComparePanel = lazy(() =>
	import("../features/compare/BranchComparePanel").then((m) => ({
		default: m.BranchComparePanel,
	})),
);

export interface BranchComparePairState {
	readonly leftNodeId: string;
	readonly rightNodeId: string;
}

export const NextBranchCompareModal = memo(function NextBranchCompareModal({
	storyId,
	pair,
	onClose,
	onSelectHead,
}: {
	readonly storyId: string;
	readonly pair: BranchComparePairState | null;
	readonly onClose: () => void;
	readonly onSelectHead: (nodeId: string) => void;
}) {
	useOverlay({
		id: "next-branch-compare-modal",
		open: pair !== null,
		onClose,
		kind: "modal",
	});

	if (pair === null) return null;

	return (
		<div
			className="next-modal-backdrop"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") onClose();
			}}
		>
			<dialog
				open
				aria-modal="true"
				aria-label="分支并排结构化对比"
				className="next-modal"
				style={{ maxWidth: "780px", maxHeight: "82dvh", overflowY: "auto" }}
				data-testid={NEXT_TESTIDS.branchCompareDialog}
			>
				<Suspense fallback={<p className="next-muted">加载分支对比…</p>}>
					<LazyBranchComparePanel
						storyId={storyId}
						leftNodeId={pair.leftNodeId}
						rightNodeId={pair.rightNodeId}
						onSwitchHead={(nodeId) => {
							onSelectHead(nodeId);
							onClose();
						}}
						onClose={onClose}
					/>
				</Suspense>
			</dialog>
		</div>
	);
});

export const NextCompanionStageSlot = memo(function NextCompanionStageSlot({
	open,
	sceneTitle,
	cast,
	hasVisualAssets,
	lastFloorRaw,
}: {
	readonly open: boolean;
	readonly sceneTitle: string;
	readonly cast: readonly AvatarPoseState[];
	readonly hasVisualAssets: boolean;
	readonly lastFloorRaw: string | null;
}) {
	if (!open) return null;
	return (
		<Suspense fallback={null}>
			<CompanionStage
				sceneTitle={sceneTitle}
				cast={cast}
				hasVisualAssets={hasVisualAssets}
				dialogue={lastFloorRaw ? { text: lastFloorRaw.slice(0, 200) } : null}
			/>
		</Suspense>
	);
});

export const NextHeavyCardSlot = memo(function NextHeavyCardSlot({
	storyId,
	title,
	active,
	open,
	rawProseText,
	onClose,
}: {
	readonly storyId: string;
	readonly title: string;
	readonly active: boolean;
	readonly open: boolean;
	readonly rawProseText: string;
	readonly onClose: () => void;
}) {
	const [sandboxHost, setSandboxHost] =
		useState<StorySandboxHostBootstrapView | null>(null);

	useEffect(() => {
		if (!open || !storyId || sandboxHost?.storyId === storyId) return;
		let cancelled = false;
		api
			.getStorySandboxHost(storyId)
			.then((host) => {
				if (!cancelled) setSandboxHost(host);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [open, sandboxHost?.storyId, storyId]);

	if (!open || !sandboxHost?.enabled) return null;

	return (
		<Suspense fallback={null}>
			<HeavyCardStageHost
				storyId={storyId}
				title={sandboxHost.characterName || title}
				active={active}
				mode="story-stage"
				srcDoc={`<!doctype html><html><body><p>${sandboxHost.characterName || title}</p></body></html>`}
				rawProseText={rawProseText}
				onClose={onClose}
			/>
		</Suspense>
	);
});
