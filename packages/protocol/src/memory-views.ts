import type { SceneInformedVia } from "@dramaticer/core";

export const SCENE_INFORMED_VIA_LABELS: Readonly<
	Record<SceneInformedVia, string>
> = {
	told: "当面告知",
	relayed: "经人转述",
};

export type {
	CharacterKnowledge,
	EvidenceDetail,
	EvidenceEdit,
	EvidenceItem,
	EvidenceRelated,
	EvidenceVersion,
	EvidenceView,
	KnowledgeCastEntry,
	KnowledgeFact,
	KnowledgeView,
	KnownFact,
	MistakenFact,
	RelationChange,
	RelationHistoryView,
	RelationPairHistory,
	SceneBoundary,
	SceneInformedVia,
	StructuralCompareSide,
	StructuralCompareView,
	StructuralLineDiff,
	StructuralSecretDiff,
	StructuralStateDiff,
} from "@dramaticer/core";
