import type { StoryMemoryView } from "@dramaticer/protocol";
import type { ReactNode } from "react";
import { NextLedgerPanel } from "./NextLedgerPanel";
import { NEXT_TESTIDS } from "./testids";

export interface NextWorkbenchLedgerSlotProps {
	readonly storyId?: string;
	readonly memory?: StoryMemoryView | null;
	readonly isStreaming?: boolean;
	readonly onRefreshMemory?: () => Promise<void>;
	readonly onToggleStateLock?: (item: {
		readonly path: readonly string[];
		readonly value: unknown;
		readonly nextLocked: boolean;
		readonly editRevision?: number;
	}) => Promise<void>;
	readonly children?: ReactNode;
}

const NOOP_REFRESH = async () => {};

/** W1-M3 工作台台账交互槽位：挂载可写台账与玩家锁控制。 */
export function NextWorkbenchLedgerSlot({
	storyId,
	memory = null,
	isStreaming = false,
	onRefreshMemory = NOOP_REFRESH,
	onToggleStateLock,
	children,
}: NextWorkbenchLedgerSlotProps) {
	if (!storyId) {
		if (!children) return null;
		return <div data-testid={NEXT_TESTIDS.workbenchLedgerSlot}>{children}</div>;
	}
	return (
		<div data-testid={NEXT_TESTIDS.workbenchLedgerSlot}>
			<NextLedgerPanel
				key={storyId}
				storyId={storyId}
				memory={memory}
				isStreaming={isStreaming}
				onRefreshMemory={onRefreshMemory}
				onToggleStateLock={onToggleStateLock}
			/>
			{children}
		</div>
	);
}
