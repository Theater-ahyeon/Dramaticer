import {
	type CoreBusEventName,
	assertRegisteredBusEvent,
} from "../domain/extensions.js";
import type { EventListener } from "./contracts.js";

export interface EventRegistration {
	readonly plugin: string | null;
	readonly listener: EventListener;
}

/** 按 DESIGN §19.2 的语义分发事件。 */
export class EventBus {
	private readonly hooks = new Map<CoreBusEventName, EventRegistration[]>();

	/** 监听器的插件名用于 Trace；直接订阅内核的调用方不提供插件名。 */
	on(
		name: CoreBusEventName,
		listener: EventListener,
		plugin: string | null = null,
	): () => void {
		const eventName = assertRegisteredBusEvent(name);
		const registration: EventRegistration = { plugin, listener };
		const list = this.hooks.get(eventName) ?? [];
		list.push(registration);
		this.hooks.set(eventName, list);
		return () => {
			const current = this.hooks.get(eventName);
			if (!current) return;
			const index = current.indexOf(registration);
			if (index < 0) return;
			current.splice(index, 1);
			if (current.length === 0) this.hooks.delete(eventName);
		};
	}

	emit(name: CoreBusEventName, ...args: unknown[]): void {
		for (const registration of this.snapshot(name)) {
			registration.listener(...args);
		}
	}

	async parallel(
		name: CoreBusEventName,
		...args: unknown[]
	): Promise<readonly unknown[]> {
		return Promise.all(
			this.snapshot(name).map((registration) =>
				Promise.resolve(registration.listener(...args)),
			),
		);
	}

	async serial(
		name: CoreBusEventName,
		...args: unknown[]
	): Promise<readonly unknown[]> {
		const results: unknown[] = [];
		for (const registration of this.snapshot(name)) {
			results.push(await registration.listener(...args));
		}
		return results;
	}

	bail(name: CoreBusEventName, ...args: unknown[]): unknown {
		for (const registration of this.snapshot(name)) {
			const result = registration.listener(...args);
			if (result !== null && result !== false && result !== undefined) {
				return result;
			}
		}
		return undefined;
	}

	waterfall<T>(name: CoreBusEventName, value: T): T {
		let current = value;
		for (const registration of this.snapshot(name)) {
			current = registration.listener(current) as T;
		}
		return current;
	}

	/** 当前订阅者快照，按注册顺序；回合钩子按插件名逐个计时。 */
	listeners(name: CoreBusEventName): readonly EventRegistration[] {
		return this.snapshot(name);
	}

	private snapshot(name: CoreBusEventName): readonly EventRegistration[] {
		const eventName = assertRegisteredBusEvent(name);
		return [...(this.hooks.get(eventName) ?? [])];
	}
}
