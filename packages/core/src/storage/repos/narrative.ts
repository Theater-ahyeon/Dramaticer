import { type DomainRepository, composeDomainRepository } from "./shared.js";

const SLOTS = [
	"nodesPort",
	"nodes",
	"ledgerDiffsPort",
	"playerEditsPort",
	"ledger",
	"nodeFlags",
	"nodeAttachments",
] as const;

export type NarrativeRepository = DomainRepository<typeof SLOTS>;

export function createNarrativeRepository(
	...slots: Parameters<typeof composeDomainRepository<typeof SLOTS>>
): NarrativeRepository {
	return composeDomainRepository<typeof SLOTS>(...slots);
}
