export function isFileBackedDatabasePath(dbPath: string): boolean {
	if (dbPath.length === 0 || dbPath === ":memory:") return false;
	if (/^file::memory:/i.test(dbPath)) return false;
	if (/^file:/i.test(dbPath) && /[?&]mode=memory(?:&|$)/i.test(dbPath)) {
		return false;
	}
	return true;
}
