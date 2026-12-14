import { type DomainRepository, composeDomainRepository } from "./shared.js";

const SLOTS = ["stories", "storyCastMembers", "mediaBlobs"] as const;

export type StoryRepository = DomainRepository<typeof SLOTS>;

export function createStoryRepository(
	stories: Parameters<typeof composeDomainRepository<typeof SLOTS>>[0],
	storyCastMembers: Parameters<typeof composeDomainRepository<typeof SLOTS>>[1],
	mediaBlobs: Parameters<typeof composeDomainRepository<typeof SLOTS>>[2],
): StoryRepository {
	return composeDomainRepository<typeof SLOTS>(
		stories,
		storyCastMembers,
		mediaBlobs,
	);
}
