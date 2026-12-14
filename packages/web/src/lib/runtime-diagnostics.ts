export interface RuntimeDiagnostic {
	readonly source: "web";
	readonly operation: string;
	readonly fallback: string;
	readonly error: unknown;
}

export function reportRuntimeDiagnostic(diagnostic: RuntimeDiagnostic): void {
	console.warn("[dramaticer.web]", diagnostic);
}
