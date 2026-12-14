import { type DomainRepository, composeDomainRepository } from "./shared.js";

const SLOTS = [
	"personas",
	"characterProfiles",
	"textTransforms",
	"writingPresets",
] as const;

export type AuthoringLibraryRepository = DomainRepository<typeof SLOTS>;

export function createAuthoringLibraryRepository(
	...slots: Parameters<typeof composeDomainRepository<typeof SLOTS>>
): AuthoringLibraryRepository {
	return composeDomainRepository<typeof SLOTS>(...slots);
}
