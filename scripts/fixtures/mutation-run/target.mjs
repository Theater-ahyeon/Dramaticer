export const UNUSED_LIMIT = 2;

export function classify(n) {
	return n < 2 ? "below" : "boundary";
}
