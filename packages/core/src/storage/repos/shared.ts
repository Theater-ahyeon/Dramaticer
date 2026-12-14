import type {
	Repos,
	STORY_STORE_DELEGATES,
	StoryStoreMethods,
} from "../../store/story-store-types.js";

export type RepoSlot = keyof Repos;
export type RepositorySlots = readonly [RepoSlot, ...RepoSlot[]];

export type DelegateMethod<S extends RepoSlot> =
	(typeof STORY_STORE_DELEGATES)[S][number];

export type DomainMethods<S extends RepositorySlots> = Pick<
	StoryStoreMethods,
	Extract<DelegateMethod<S[number]>, keyof StoryStoreMethods>
>;

type SlotsFor<S extends RepositorySlots> = {
	[K in S[number]]: Repos[K];
};

export type DomainRepository<S extends RepositorySlots> = DomainMethods<S>;

export function composeDomainRepository<S extends RepositorySlots>(
	...slots: SlotsFor<S>[S[number]][]
): DomainRepository<S> {
	const methods: Record<PropertyKey, unknown> = {};
	for (const slot of slots) {
		let prototype: object | null = slot;
		while (prototype !== null && prototype !== Object.prototype) {
			for (const key of Reflect.ownKeys(prototype)) {
				if (key in methods) continue;
				const descriptor = Reflect.getOwnPropertyDescriptor(prototype, key);
				if (typeof descriptor?.value === "function") {
					methods[key] = descriptor.value.bind(slot);
				}
			}
			prototype = Object.getPrototypeOf(prototype);
		}
	}
	return Object.freeze(methods) as DomainRepository<S>;
}
