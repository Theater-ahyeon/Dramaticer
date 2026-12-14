import { type DomainRepository, composeDomainRepository } from "./shared.js";

const SLOTS = [
	"scenes",
	"director-lines",
	"outline",
	"openings",
	"director-plan",
] as const;

export type DirectionRepository = DomainRepository<typeof SLOTS>;

export function createDirectionRepository(
	...slots: Parameters<typeof composeDomainRepository<typeof SLOTS>>
): DirectionRepository {
	return composeDomainRepository<typeof SLOTS>(...slots);
}
