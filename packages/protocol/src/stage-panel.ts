import type { StagePanelTone, StagePanelWidgetKind } from "@dramaticer/core";

export type { StagePanelTone, StagePanelWidgetKind };

export interface StagePanelStatBarItem {
	readonly key: string;
	readonly label: string;
	readonly value: number;
	readonly max: number;
	readonly displayValue: string;
	readonly tone?: StagePanelTone;
}

export interface StagePanelKvItem {
	readonly label: string;
	readonly value: string;
	readonly hint?: string;
}

export interface StagePanelEntityCardItem {
	readonly id: string;
	readonly name: string;
	readonly role: string;
	readonly summary: string;
	readonly dynamicNow?: string | null;
}

export interface StagePanelInventoryItem {
	readonly id: string;
	readonly name: string;
	readonly holder?: string;
	readonly location?: string;
	readonly detail?: string;
}

export interface StagePanelRelationItem {
	readonly fromName: string;
	readonly toName: string;
	readonly label: string;
	readonly tension?: string;
}

export type StagePanelWidgetView =
	| {
			readonly id: string;
			readonly kind: "stat_bars";
			readonly title: string;
			readonly items: readonly StagePanelStatBarItem[];
	  }
	| {
			readonly id: string;
			readonly kind: "kv_grid";
			readonly title: string;
			readonly items: readonly StagePanelKvItem[];
	  }
	| {
			readonly id: string;
			readonly kind: "entity_cards";
			readonly title: string;
			readonly items: readonly StagePanelEntityCardItem[];
	  }
	| {
			readonly id: string;
			readonly kind: "inventory_list";
			readonly title: string;
			readonly items: readonly StagePanelInventoryItem[];
	  }
	| {
			readonly id: string;
			readonly kind: "relation_list";
			readonly title: string;
			readonly items: readonly StagePanelRelationItem[];
	  };

export interface StagePanelSectionView {
	readonly id: string;
	readonly title: string;
	readonly widgets: readonly StagePanelWidgetView[];
}

export interface StagePanelView {
	readonly panelId: string;
	readonly title: string;
	readonly placement: "dock" | "stage_top";
	readonly sections: readonly StagePanelSectionView[];
}

export interface StoryStagePanelsResponse {
	readonly enabled: boolean;
	readonly nodeId: string | null;
	readonly panels: readonly StagePanelView[];
}
