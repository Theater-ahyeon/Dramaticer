declare module "*/scripts/check-security-ratchet.mjs" {
	export function checkSecurityRatchet(root?: string): {
		ok: boolean;
		failures: string[];
		helperCount: number;
		l1Count: number;
		l2Count: number;
	};
}
