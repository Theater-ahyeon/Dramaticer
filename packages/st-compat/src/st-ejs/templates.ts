import { StEjsVariableError } from "./variables.js";

/** 宿主显式登记的模板；include 只能读取这个内存注册表。 */
export class StEjsTemplateRegistry {
	readonly #templates = new Map<string, string>();

	constructor(templates: Readonly<Record<string, string>> = {}) {
		for (const [name, template] of Object.entries(templates)) {
			this.register(name, template);
		}
	}

	get size(): number {
		return this.#templates.size;
	}

	register(name: string, template: string): void {
		if (typeof name !== "string" || name.trim().length === 0) {
			throw new StEjsVariableError("模板名称必须是非空字符串");
		}
		if (typeof template !== "string") {
			throw new StEjsVariableError("模板内容必须是字符串");
		}
		this.#templates.set(name, template);
	}

	read(name: string): string {
		const template = this.#templates.get(name);
		if (template === undefined) {
			throw new StEjsVariableError(`模板 ${name} 未注册`);
		}
		return template;
	}

	/** EJS 的 includer 从内存注册表返回模板源码。 */
	includer(name: string): { template: string } {
		return { template: this.read(name) };
	}

	snapshot(): Readonly<Record<string, string>> {
		return Object.fromEntries(this.#templates);
	}
}
