import { type DomainRepository, composeDomainRepository } from "./shared.js";

const SLOTS = [
	"turns",
	"background",
	"replay",
	"sandbox",
	"storyPurge",
	"syncOplog",
	"usage",
] as const;

export type RuntimeRepository = DomainRepository<typeof SLOTS>;

export function createRuntimeRepository(
	...slots: Parameters<typeof composeDomainRepository<typeof SLOTS>>
): RuntimeRepository {
	return composeDomainRepository<typeof SLOTS>(...slots);
}
