import { type DomainRepository, composeDomainRepository } from "./shared.js";

const SLOTS = ["assistant"] as const;

export type AssistantRepository = DomainRepository<typeof SLOTS>;

export function createAssistantRepository(
	assistant: Parameters<typeof composeDomainRepository<typeof SLOTS>>[0],
): AssistantRepository {
	return composeDomainRepository<typeof SLOTS>(assistant);
}
