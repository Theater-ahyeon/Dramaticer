import {
	CasConflictError,
	type JsonValue,
	ReplayConflictError,
	type StoryStore,
	editState,
	stateTargetOf,
} from "@dramaticer/core";
import { fieldError } from "./routes-common.js";

/**
 * 处理 `POST /api/stories/:id/memory/state`：
 * - 校验可选 `expectedEditRevision` 乐观锁（不匹配抛 `CasConflictError` → HTTP 409）；
 * - 编辑与锁定严格走 `editState` 结算校验网关（守 I12/I16）；
 * - `locked: false` 在必要时先经 `editState` 校验值，再追加解锁记录，不绕过值校验。
 */
export function applyMemoryStateWrite(
	store: StoryStore,
	storyId: string,
	headNodeId: string | null,
	body: Readonly<Record<string, unknown>>,
): void {
	if (store.getActiveStagingReplay(storyId) !== null) {
		throw new ReplayConflictError(
			"后台重放正在进行中，暂不能修改或解锁台账状态，请等待重放完成或先中止重放",
		);
	}
	if (body.expectedEditRevision !== undefined) {
		if (
			typeof body.expectedEditRevision !== "number" ||
			!Number.isInteger(body.expectedEditRevision) ||
			body.expectedEditRevision < 0
		) {
			throw fieldError(
				"expectedEditRevision",
				"expectedEditRevision 必须是非负整数",
			);
		}
		const currentEditRevision = store.getEditRevision(storyId);
		if (currentEditRevision !== body.expectedEditRevision) {
			throw new CasConflictError(
				{
					code: "CAS_CONFLICT",
					storyId,
					actualHeadId: headNodeId,
					expectedRevision: body.expectedEditRevision,
					actualRevision: currentEditRevision,
				},
				`台账已被其他操作更新（期望修订 ${body.expectedEditRevision}，当前 ${currentEditRevision}），请刷新后重试`,
			);
		}
	}
	if (body.locked !== undefined && typeof body.locked !== "boolean") {
		throw fieldError("locked", "locked 必须是布尔值");
	}
	const path = body.path;
	if (!Array.isArray(path) || path.some((item) => typeof item !== "string")) {
		throw fieldError("path", "path 必须是字符串数组");
	}
	const segments = path as string[];
	if (body.locked === false) {
		if (segments.length === 0 || segments.some((seg) => seg.length === 0)) {
			throw fieldError("state", "状态路径不能为空");
		}
		if (body.value !== undefined) {
			editState(store, storyId, null, segments, body.value as JsonValue);
		} else if (headNodeId === null) {
			throw new Error("故事还没有楼层，无法修改状态");
		}
		store.savePlayerEdit({
			storyId,
			nodeId: headNodeId,
			kind: "state",
			target: stateTargetOf(segments),
			value: null,
			locked: false,
			source: "restore",
			note: "玩家解锁",
		});
		return;
	}
	editState(
		store,
		storyId,
		null,
		segments,
		body.value === undefined ? null : (body.value as JsonValue),
	);
}
