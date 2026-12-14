import { existsSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * SQLite 依赖 POSIX 文件锁与可靠的 fsync；NFS/CIFS/SMB 等网络盘在锁语义、
 * 缓存一致性与断线重连上各有差异，容易出现 "database is locked" 或静默损坏。
 * 这里只做启动期识别与告警，不尝试自动修复；严格模式可用环境变量开启。
 */
const NETWORK_FILESYSTEMS = new Set([
	"nfs",
	"nfs4",
	"cifs",
	"smb",
	"smb3",
	"smbfs",
	"sshfs",
	"fuse.sshfs",
	"9p",
	"afs",
	"ceph",
	"glusterfs",
	"davfs",
	"davfs2",
	"gfs",
	"gfs2",
	"ocfs2",
]);

const NETWORK_STATFS_MAGIC = new Map<number, string>([
	[0x6969, "nfs"],
	[0xff534d42, "cifs"],
	[0xfe534d42, "smb2"],
	[0x517b, "smb"],
	[0x01021997, "9p"],
	[0x5346414f, "afs"],
	[0x00c36400, "ceph"],
	[0x01161970, "gfs2"],
	[0x7461636f, "ocfs2"],
]);

export interface FilesystemMount {
	readonly filesystem: string;
	readonly mountPoint: string;
}

export interface FilesystemProbe {
	/** 返回 `/proc/self/mountinfo` 内容；非 Linux 或无文件时返回 null。 */
	readonly readMountInfo?: () => string | null;
	readonly statfsType?: (path: string) => number;
	readonly exists?: (path: string) => boolean;
}

function decodeMountField(value: string): string {
	return value.replace(/\\([0-7]{3})/g, (_match, octal: string) =>
		String.fromCharCode(Number.parseInt(octal, 8)),
	);
}

/** 解析 mountinfo；字段 5 是挂载点，` - ` 之后的第一个字段是文件系统类型。 */
export function parseMountInfo(text: string): readonly FilesystemMount[] {
	const entries: FilesystemMount[] = [];
	for (const line of text.split("\n")) {
		const tokens = line.trim().split(/\s+/);
		if (tokens.length < 6) continue;
		const separator = tokens.indexOf("-");
		if (separator <= 0 || separator + 1 >= tokens.length) continue;
		const rawMountPoint = tokens[4];
		const filesystem = tokens[separator + 1];
		if (rawMountPoint === undefined || filesystem === undefined) continue;
		entries.push({
			mountPoint: decodeMountField(rawMountPoint),
			filesystem: filesystem.toLowerCase(),
		});
	}
	return entries;
}

export function isNetworkFilesystem(filesystem: string): boolean {
	return NETWORK_FILESYSTEMS.has(filesystem.toLowerCase());
}

function defaultReadMountInfo(): string | null {
	try {
		return readFileSync("/proc/self/mountinfo", "utf8");
	} catch {
		return null;
	}
}

function nearestExisting(
	path: string,
	exists: (path: string) => boolean,
): string {
	let current = resolve(path);
	while (!exists(current)) {
		const parent = dirname(current);
		if (parent === current) return current;
		current = parent;
	}
	try {
		return realpathSync(current);
	} catch {
		return current;
	}
}

function longestMountFor(
	path: string,
	entries: readonly FilesystemMount[],
): FilesystemMount | null {
	const normalized = resolve(path);
	let best: FilesystemMount | null = null;
	for (const entry of entries) {
		const mountPoint = resolve(entry.mountPoint);
		const inside =
			normalized === mountPoint ||
			normalized.startsWith(
				mountPoint.endsWith("/") ? mountPoint : `${mountPoint}/`,
			);
		if (!inside) continue;
		if (best === null || entry.mountPoint.length > best.mountPoint.length) {
			best = entry;
		}
	}
	return best;
}

/**
 * 返回数据目录或最近已存在祖先所在的挂载点；无法识别时返回 null。
 * Linux 首选 mountinfo，其他平台回退 statfs 魔数。
 */
export function detectFilesystem(
	path: string,
	probe: FilesystemProbe = {},
): FilesystemMount | null {
	const exists = probe.exists ?? existsSync;
	const target = nearestExisting(path, exists);
	const mountInfo = (probe.readMountInfo ?? defaultReadMountInfo)();
	if (mountInfo !== null) {
		const mounts = parseMountInfo(mountInfo);
		const found = longestMountFor(target, mounts);
		if (found !== null) return found;
	}
	const statfsType =
		probe.statfsType ?? ((candidate: string) => statfsSync(candidate).type);
	try {
		const filesystem = NETWORK_STATFS_MAGIC.get(statfsType(target));
		if (filesystem !== undefined) {
			return { filesystem, mountPoint: target };
		}
	} catch {
		return null;
	}
	return null;
}

export interface DataDirectoryCheck {
	readonly path: string;
	readonly network: boolean;
	readonly filesystem: string | null;
	readonly mountPoint: string | null;
	readonly strict: boolean;
}

export interface DataDirectoryGuardOptions {
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly probe?: FilesystemProbe;
	readonly onWarning?: (message: string, details: DataDirectoryCheck) => void;
}

/**
 * 启动期守卫：网络盘默认只告警；`DRAMATICER_REQUIRE_LOCAL_DATA_DIR=true`
 * 时直接拒绝启动，避免 SQLite 在共享盘上长期带病运行。
 */
export function checkDataDirectory(
	path: string,
	options: DataDirectoryGuardOptions = {},
): DataDirectoryCheck {
	const env = options.env ?? process.env;
	const strict = env.DRAMATICER_REQUIRE_LOCAL_DATA_DIR === "true";
	const mount = detectFilesystem(path, options.probe);
	const network = mount !== null && isNetworkFilesystem(mount.filesystem);
	const result: DataDirectoryCheck = {
		path: resolve(path),
		network,
		filesystem: mount?.filesystem ?? null,
		mountPoint: mount?.mountPoint ?? null,
		strict,
	};
	if (!network) return result;
	const message = `SQLite 数据目录位于网络文件系统（${mount?.filesystem}）上，文件锁与 fsync 语义不可靠`;
	if (strict) {
		throw new Error(`${message}；已启用 DRAMATICER_REQUIRE_LOCAL_DATA_DIR`);
	}
	options.onWarning?.(message, result);
	return result;
}
