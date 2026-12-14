import { describe, expect, it } from "vitest";
import {
	checkDataDirectory,
	detectFilesystem,
	isNetworkFilesystem,
	parseMountInfo,
} from "../src/data-directory-guard.js";

const MOUNT_INFO = [
	"22 1 0:21 / / rw,relatime - overlay overlay rw",
	"30 22 0:30 / /mnt rw,relatime - ext4 /dev/sda1 rw",
	"36 30 0:36 / /mnt/nfs rw,relatime - nfs4 nfs.example:/export rw",
	"40 30 0:40 / /mnt/cifs rw,relatime - cifs //server/share rw",
	"44 30 0:44 / /data\\040space rw,relatime - ext4 /dev/sdb1 rw",
].join("\n");

const existsAlways = (): boolean => true;
const mountInfoProbe = {
	exists: existsAlways,
	readMountInfo: () => MOUNT_INFO,
};

describe("SQLite 数据目录文件系统守卫", () => {
	it("解析 mountinfo 的挂载点与文件系统类型", () => {
		const mounts = parseMountInfo(MOUNT_INFO);
		expect(mounts).toContainEqual({
			mountPoint: "/mnt/nfs",
			filesystem: "nfs4",
		});
		expect(mounts).toContainEqual({
			mountPoint: "/data space",
			filesystem: "ext4",
		});
	});

	it("识别网络文件系统并选择最长挂载前缀", () => {
		expect(
			detectFilesystem("/mnt/nfs/tenant-a/story.sqlite", mountInfoProbe),
		).toEqual({ mountPoint: "/mnt/nfs", filesystem: "nfs4" });
		expect(
			detectFilesystem("/mnt/cifs/tenant", mountInfoProbe)?.filesystem,
		).toBe("cifs");
		expect(detectFilesystem("/mnt/local/tenant", mountInfoProbe)).toEqual({
			mountPoint: "/mnt",
			filesystem: "ext4",
		});
		expect(
			detectFilesystem("/data space/tenant", mountInfoProbe)?.filesystem,
		).toBe("ext4");
	});

	it("非 Linux 回退 statfs 魔数识别 NFS/CIFS", () => {
		const statfsProbe = {
			exists: existsAlways,
			readMountInfo: () => null,
			statfsType: () => 0x6969,
		};
		expect(detectFilesystem("/srv/data", statfsProbe)).toEqual({
			mountPoint: "/srv/data",
			filesystem: "nfs",
		});
		const cifs = {
			exists: existsAlways,
			readMountInfo: () => null,
			statfsType: () => 0xff534d42,
		};
		expect(detectFilesystem("/srv/data", cifs)?.filesystem).toBe("cifs");
		const local = {
			exists: existsAlways,
			readMountInfo: () => null,
			statfsType: () => 0xef53,
		};
		expect(detectFilesystem("/srv/data", local)).toBeNull();
	});

	it("未创建的子目录向上查找最近已存在祖先", () => {
		const probe = {
			exists: (path: string) => path === "/mnt/nfs",
			readMountInfo: () => MOUNT_INFO,
		};
		expect(detectFilesystem("/mnt/nfs/a/b/c", probe)?.filesystem).toBe("nfs4");
	});

	it("默认只告警，严格模式拒绝启动", () => {
		const warnings: string[] = [];
		const result = checkDataDirectory("/mnt/nfs/tenant", {
			env: {},
			probe: mountInfoProbe,
			onWarning: (message) => warnings.push(message),
		});
		expect(result.network).toBe(true);
		expect(result.filesystem).toBe("nfs4");
		expect(result.strict).toBe(false);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("网络文件系统");

		expect(() =>
			checkDataDirectory("/mnt/cifs/tenant", {
				env: { DRAMATICER_REQUIRE_LOCAL_DATA_DIR: "true" },
				probe: mountInfoProbe,
			}),
		).toThrow("DRAMATICER_REQUIRE_LOCAL_DATA_DIR");

		const local = checkDataDirectory("/data space/tenant", {
			env: { DRAMATICER_REQUIRE_LOCAL_DATA_DIR: "true" },
			probe: mountInfoProbe,
			onWarning: () => {
				throw new Error("本地盘不应告警");
			},
		});
		expect(local).toMatchObject({ network: false, filesystem: "ext4" });
	});

	it("文件系统名大小写不敏感并覆盖常见网络盘", () => {
		for (const name of ["nfs", "NFS4", "cifs", "smb3", "sshfs", "9p", "ceph"]) {
			expect(isNetworkFilesystem(name)).toBe(true);
		}
		for (const name of ["ext4", "xfs", "btrfs", "overlay", "tmpfs", "apfs"]) {
			expect(isNetworkFilesystem(name)).toBe(false);
		}
	});
});
