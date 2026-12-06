import type { SandboxStorageSnapshotView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	SandboxStoragePanel,
	formatStorageBytes,
	groupSandboxStorageEntries,
	parseSandboxStorageEntry,
	storageEntryBytes,
} from "../src/v4/SandboxStoragePanel";

describe("SandboxStoragePanel 配额格式化与 IndexedDB 代理键分组", () => {
	it("按 B / KB / MB 格式化字节占用", () => {
		expect(formatStorageBytes(0)).toBe("0 B");
		expect(formatStorageBytes(512)).toBe("512 B");
		expect(formatStorageBytes(2048)).toBe("2.0 KB");
		expect(formatStorageBytes(2 * 1024 * 1024)).toBe("2.00 MB");
	});

	it("识别普通键值与 IndexedDB 代理键并提取可读库名与表名", () => {
		const regular = parseSandboxStorageEntry("theme", "dark");
		expect(regular).toMatchObject({
			group: "regular",
			label: "theme",
			detail: null,
			bytes: storageEntryBytes("theme", "dark"),
		});

		const idbMeta = parseSandboxStorageEntry(
			"__st_idb_v1__:meta:Game%20Save",
			'{"version":1}',
		);
		expect(idbMeta).toMatchObject({
			group: "indexedDB",
			label: "数据库结构 · Game Save",
			detail: "__st_idb_v1__:meta:Game%20Save",
		});

		const idbStore = parseSandboxStorageEntry(
			"__st_idb_v1__:store:Game%20Save:inventory",
			'{"items":[1,2]}',
		);
		expect(idbStore).toMatchObject({
			group: "indexedDB",
			label: "数据表 · Game Save / inventory",
			detail: "__st_idb_v1__:store:Game%20Save:inventory",
		});

		const grouped = groupSandboxStorageEntries({
			z_key: "1",
			a_key: "2",
			"__st_idb_v1__:meta:PhoneDB": "{}",
			"__st_idb_v1__:store:PhoneDB:messages": "[]",
		});
		expect(grouped.regular.map((item) => item.key)).toEqual(["a_key", "z_key"]);
		expect(grouped.indexedDB.map((item) => item.label)).toEqual([
			"数据库结构 · PhoneDB",
			"数据表 · PhoneDB / messages",
		]);
	});

	it("渲染配额进度条、local/session 切换、IndexedDB 分组、单条删除与一键清空入口", () => {
		const snapshot: SandboxStorageSnapshotView = {
			storyId: "s1",
			quotaBytes: 2 * 1024 * 1024,
			usedBytes: 4096,
			local: {
				ui_pref: "compact",
				"__st_idb_v1__:store:CardDB:state": '{"hp":100}',
			},
			session: {
				draft_tab: "stats",
			},
		};
		const collapsedHtml = renderToStaticMarkup(
			<SandboxStoragePanel storyId="s1" initialSnapshot={snapshot} />,
		);
		expect(collapsedHtml).toContain("卡片存储空间");
		expect(collapsedHtml).toContain("已用 4.0 KB / 2.00 MB");
		expect(collapsedHtml).toContain("<progress");
		expect(collapsedHtml).toContain("管理存储空间");
		expect(collapsedHtml).not.toContain("一键清空");

		const expandedHtml = renderToStaticMarkup(
			<SandboxStoragePanel
				storyId="s1"
				initialSnapshot={snapshot}
				initialExpanded
			/>,
		);
		expect(expandedHtml).toContain("本地存储（local · 2）");
		expect(expandedHtml).toContain("会话存储（session · 1）");
		expect(expandedHtml).toContain("普通键值（localStorage）");
		expect(expandedHtml).toContain("IndexedDB 数据（代理存储）");
		expect(expandedHtml).toContain("数据表 · CardDB / state");
		expect(expandedHtml).toContain("删除");
		expect(expandedHtml).toContain("清空当前分区");
		expect(expandedHtml).toContain("一键清空");
		expect(expandedHtml).toContain("导出 JSON");
	});
});
