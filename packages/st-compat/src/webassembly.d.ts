declare namespace WebAssembly {
	interface MemoryDescriptor {
		initial: number;
		maximum?: number;
		shared?: boolean;
	}
	class Memory {
		constructor(descriptor: MemoryDescriptor);
		readonly buffer: ArrayBuffer;
		grow(delta: number): number;
	}
	class RuntimeError extends Error {
		constructor(message?: string);
	}
	class Module {
		constructor(bytes: BufferSource);
	}
	type Exports = Record<string, unknown>;
	type Imports = Record<string, Record<string, unknown>>;
	class Instance {
		constructor(module: Module, importObject?: Imports);
		readonly exports: Exports;
	}
}
