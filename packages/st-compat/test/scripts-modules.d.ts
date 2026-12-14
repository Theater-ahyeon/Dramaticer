declare module "*/e2e/fake-channel.mjs" {
	export function startFakeChannel(options?: {
		readonly host?: string;
		readonly port?: number;
		readonly streamDelayMs?: number;
		readonly backgroundStreamDelayMs?: number;
	}): Promise<{
		readonly port: number;
		readonly baseUrl: string;
		getCapturedRequests(): readonly {
			readonly seq: number;
			readonly channel: string;
			readonly path: string;
			readonly stream: boolean;
			readonly rawBody: unknown;
		}[];
		clearCapturedRequests(): void;
		close(): Promise<void>;
	}>;
}

declare module "*/scripts/check-security-ratchet.mjs" {
	export function checkSecurityRatchet(root?: string): {
		ok: boolean;
		failures: string[];
		helperCount: number;
		l1Count: number;
		l2Count: number;
	};
}
