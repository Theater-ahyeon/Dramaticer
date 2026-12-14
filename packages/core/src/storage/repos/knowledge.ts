import { type DomainRepository, composeDomainRepository } from "./shared.js";

const SLOTS = [
	"entities",
	"memory",
	"lore",
	"worldCodex",
	"loreLibraries",
] as const;

export type KnowledgeRepository = DomainRepository<typeof SLOTS>;

export function createKnowledgeRepository(
	...slots: Parameters<typeof composeDomainRepository<typeof SLOTS>>
): KnowledgeRepository {
	return composeDomainRepository<typeof SLOTS>(...slots);
}
