import type { StoryStore } from "@dramaticer/core";
import { visualStageStore } from "@dramaticer/media-runtime";
import {
	collectLiveVisualContext,
	findLiveCharacterState,
	mergeVisualProfileRespectingLocks,
} from "@dramaticer/media-runtime";

/** 将楼层台账中的当前衣着同步到视觉 DNA，沿用 lockedFields 合并规则。 */
export function syncVisualDnaFromLedger(
	store: StoryStore,
	storyId: string,
	nodeId: string,
) {
	const live = collectLiveVisualContext(store, storyId, nodeId);
	const repository = visualStageStore(store.extensionDb);
	const records = repository.listCharacterVisualProfiles(storyId);
	const updates = records.flatMap((record) => {
		const character = findLiveCharacterState(live, record.character);
		if (character?.outfit === null || character?.outfit === undefined)
			return [];
		const incoming = {
			...record.profile,
			defaultOutfit: character.outfit,
		};
		const profile = mergeVisualProfileRespectingLocks(record.profile, incoming);
		if (profile.defaultOutfit === record.profile.defaultOutfit) return [];
		return [profile];
	});
	if (updates.length === 0) return records;
	return repository.saveCharacterVisualProfiles({
		storyId,
		profiles: updates,
		source: "model",
	});
}
