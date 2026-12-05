import {
	type GuardedLedgerProposal,
	type JsonObject,
	type StoryExtensionPluginFactory,
	type StoryStore,
	type UnitOfWorkPorts,
	type WorldGuardTurnRejection,
	commitGuardedLedgerWrites,
	isJsonObject,
} from "@dramaticer/core";
import {
	type MvuInitVarSource,
	buildMvuCardInitState,
} from "../st-mvu/initvar.js";
import { type MvuSchemaNode, buildMvuInitState } from "../st-mvu/schema.js";
import {
	type MvuPatchOperation,
	applyMvuPatch,
	parseMvuUpdate,
} from "../st-mvu/update.js";
import { diffSnapshots } from "../state-diff.js";
import { parseWorldInfoJson } from "../world-info.js";
import { ST_WORLDBOOKS_ARCHIVE_KV_KEY } from "./importer.js";

export const ST_MVU_SUBPLUGIN_ID = "compat.st-mvu";
const MVU_ALLOWED_PREFIXES: readonly string[] = ["mvu"];

const FORBIDDEN_ROOT_SEGMENT =
	/^(character|scene|entity_profiles|clocks|clues|relations|\$native|\.\.)$/i;

function isDisallowedMvuPath(rawPath: string): boolean {
	const trimmed = rawPath.trim();
	if (trimmed.length === 0) return false;
	if (trimmed.includes("..")) return true;
	const normalized = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
	const firstSegment = (normalized.split(/[/.]/)[0] ?? "").trim();
	return FORBIDDEN_ROOT_SEGMENT.test(firstSegment);
}

function collectInitVarSourcesFromPorts(
	ports: UnitOfWorkPorts,
	storyId: string,
	parentNodeId: string | null,
): {
	readonly worldBookEntries: readonly MvuInitVarSource[];
	readonly firstMessage: string | null;
} {
	const worldBookEntries: MvuInitVarSource[] = [];
	const rawBooks = ports.stories.getStoryValue(
		storyId,
		ST_WORLDBOOKS_ARCHIVE_KV_KEY,
	);
	if (Array.isArray(rawBooks)) {
		for (const item of rawBooks) {
			if (!isJsonObject(item) || !isJsonObject(item.raw)) continue;
			try {
				const world = parseWorldInfoJson(JSON.stringify(item.raw));
				for (const entry of world.entries) {
					if (entry.disabled) continue;
					worldBookEntries.push({
						name: entry.comment || entry.keys[0] || entry.sourceKey,
						content: entry.content,
					});
				}
			} catch {
				// 忽略单个损坏归档世界书，保障正文与其余流程正常推进。
			}
		}
	}

	let firstMessage: string | null = null;
	if (parentNodeId !== null) {
		const path = ports.nodes.getPathToNode(parentNodeId);
		for (const node of path) {
			if (node.role === "assistant" && /<initvar>/i.test(node.raw)) {
				firstMessage = node.raw;
				break;
			}
		}
	}

	return { worldBookEntries, firstMessage };
}

function cloneJsonObject(obj: JsonObject): JsonObject {
	const out: JsonObject = {};
	for (const [key, value] of Object.entries(obj)) {
		if (value === undefined) continue;
		if (Array.isArray(value)) {
			out[key] = value.map((item) =>
				isJsonObject(item) ? cloneJsonObject(item) : item,
			);
		} else if (isJsonObject(value)) {
			out[key] = cloneJsonObject(value);
		} else {
			out[key] = value;
		}
	}
	return out;
}

function collectDeletedMvuPaths(
	ports: UnitOfWorkPorts,
	snapshotNodeId: string,
): Set<string> {
	const deleted = new Set<string>();
	for (const diff of ports.ledgerDiffs.getStateDiffsAlongPath(snapshotNodeId)) {
		if (diff.path[0] !== "mvu" || diff.path.length < 2) continue;
		const relPath = diff.path.slice(1).join(".");
		if (diff.op === "delete") {
			deleted.add(relPath);
		} else if (diff.op === "set") {
			deleted.delete(relPath);
			const prefix = `${relPath}.`;
			for (const entry of [...deleted]) {
				if (entry.startsWith(prefix)) {
					deleted.delete(entry);
				}
			}
		}
	}
	return deleted;
}

function mergeMissingMvuDefaults(
	existing: JsonObject,
	defaults: JsonObject,
	deletedPaths: ReadonlySet<string>,
	prefix: readonly string[] = [],
): JsonObject {
	const merged = cloneJsonObject(existing);
	for (const [key, defaultVal] of Object.entries(defaults)) {
		if (defaultVal === undefined) continue;
		const pathSegments = [...prefix, key];
		const pathKey = pathSegments.join(".");
		if (deletedPaths.has(pathKey)) continue;
		if (!Object.hasOwn(merged, key)) {
			merged[key] = isJsonObject(defaultVal)
				? cloneJsonObject(defaultVal)
				: Array.isArray(defaultVal)
					? [...defaultVal]
					: defaultVal;
			continue;
		}
		const currentVal = merged[key];
		if (isJsonObject(currentVal) && isJsonObject(defaultVal)) {
			merged[key] = mergeMissingMvuDefaults(
				currentVal,
				defaultVal,
				deletedPaths,
				pathSegments,
			);
		}
	}
	return merged;
}

function overlayInitSchemaMetadata(
	target: MvuSchemaNode,
	source: MvuSchemaNode,
): void {
	if (source.required !== undefined) target.required = source.required;
	if (target.type === "object" && source.type === "object") {
		if (source.extensible) target.extensible = true;
		if (source.recursiveExtensible) target.recursiveExtensible = true;
		if (source.template !== undefined) target.template = source.template;
		for (const [key, srcProp] of Object.entries(source.properties)) {
			const tgtProp = target.properties[key];
			if (tgtProp !== undefined) {
				overlayInitSchemaMetadata(tgtProp, srcProp);
			}
		}
	} else if (target.type === "array" && source.type === "array") {
		if (source.extensible) target.extensible = true;
		if (source.recursiveExtensible) target.recursiveExtensible = true;
		if (source.template !== undefined) target.template = source.template;
		overlayInitSchemaMetadata(target.elementType, source.elementType);
	}
}

/**
 * MVU 变量子插件（`compat.st-mvu`，故事级 / 默认关 / additive）：
 * - 通过 `WorldSchemaAndGuard` 挂接于 `turn.ts` 的 `uow.run` 提交事务内；
 * - 仅允许向 `mvu.*` 写入 `state_diffs`，绝对禁止覆写原生 `character.*` / `scene.*` / `entity_profiles` / `$native`；
 * - 遵守祖先路径 `player_edits` 玩家锁，被拒写入记入 `memory_rejections` 与 `TurnTrace.hooks`；
 * - 严格不修改楼层原文 `nodes.raw`（I4）。
 */
export function createStMvuPluginFactory(): StoryExtensionPluginFactory<StoryStore> {
	return {
		pluginId: ST_MVU_SUBPLUGIN_ID,
		apply(ctx) {
			ctx.registerWorldGuard({
				pluginId: ST_MVU_SUBPLUGIN_ID,
				allowedPrefixes: MVU_ALLOWED_PREFIXES,
				priority: "rule_extension",
				onAfterAssistantTurn({ storyId, nodeId, parentNodeId, raw, ports }) {
					const startedAt = performance.now();
					const snapshotNodeId = parentNodeId ?? nodeId;
					const existingSnapshot =
						ports.ledgerDiffs.getStateSnapshot(snapshotNodeId).state;
					const existingMvu =
						isJsonObject(existingSnapshot) && isJsonObject(existingSnapshot.mvu)
							? existingSnapshot.mvu
							: null;

					const initSources = collectInitVarSourcesFromPorts(
						ports,
						storyId,
						parentNodeId,
					);
					const initResult = buildMvuCardInitState(initSources);

					let baseMvuData: JsonObject = {};
					let currentState = buildMvuInitState({});
					let needsInitialSeed = false;

					if (existingMvu !== null) {
						baseMvuData = existingMvu;
						if (initResult.state !== null) {
							const deletedPaths = collectDeletedMvuPaths(
								ports,
								snapshotNodeId,
							);
							const merged = mergeMissingMvuDefaults(
								existingMvu,
								initResult.state.data,
								deletedPaths,
							);
							needsInitialSeed = diffSnapshots(baseMvuData, merged).length > 0;
							const built = buildMvuInitState(merged);
							overlayInitSchemaMetadata(built.schema, initResult.state.schema);
							currentState = {
								...built,
								options: initResult.state.options,
							};
						} else {
							currentState = buildMvuInitState(existingMvu);
						}
					} else if (initResult.state !== null) {
						currentState = initResult.state;
						needsInitialSeed = Object.keys(currentState.data).length > 0;
					}

					const parsedUpdate = parseMvuUpdate(raw);
					if (parsedUpdate.operations.length === 0 && !needsInitialSeed) {
						return {
							plugin: ST_MVU_SUBPLUGIN_ID,
							durationMs: Math.max(
								0,
								Math.round(performance.now() - startedAt),
							),
							outcome: "ok",
							reason: null,
							appliedCount: 0,
						};
					}

					const rejections: WorldGuardTurnRejection[] = [];
					const safeOperations: MvuPatchOperation[] = [];
					for (const op of parsedUpdate.operations) {
						if (
							isDisallowedMvuPath(op.path) ||
							(op.from !== undefined && isDisallowedMvuPath(op.from))
						) {
							const reason =
								"compat.st-mvu 写域严格锁定在 mvu.*，禁止覆写原生台账域或只读 $native";
							rejections.push({ path: op.path, reason });
							ports.scenes.recordMemoryRejection({
								storyId,
								nodeId,
								kind: "mvu_scope_violation",
								text: `${op.op} ${op.path}`,
								reason,
							});
							continue;
						}
						safeOperations.push(op);
					}

					let nextData: JsonObject = currentState.data;
					if (safeOperations.length > 0) {
						const patched = applyMvuPatch(currentState, safeOperations);
						nextData = patched.data;
						for (const rej of patched.rejected) {
							rejections.push({
								path: rej.operation.path,
								reason: rej.reason,
							});
							ports.scenes.recordMemoryRejection({
								storyId,
								nodeId,
								kind: "mvu_schema_rejection",
								text: `${rej.operation.op} ${rej.operation.path}`,
								reason: rej.reason,
							});
						}
					}

					const diffs = diffSnapshots(baseMvuData, nextData);
					const proposals: GuardedLedgerProposal[] = diffs.map((diff) => ({
						nodeId,
						path: ["mvu", ...diff.path],
						op: diff.op,
						...(diff.op === "set" ? { value: diff.value } : {}),
						priority: "rule_extension",
						source: "settler",
						writer: ST_MVU_SUBPLUGIN_ID,
						allowedPrefixes: MVU_ALLOWED_PREFIXES,
					}));

					let appliedCount = 0;
					if (proposals.length > 0) {
						const committed = commitGuardedLedgerWrites(
							{
								ports: {
									ledgerDiffs: ports.ledgerDiffs,
									playerEdits: ports.playerEdits,
								},
								recordMemoryRejection: (rec) =>
									ports.scenes.recordMemoryRejection(rec),
							},
							{
								storyId,
								nodeId,
								priority: "rule_extension",
								source: "settler",
								writer: ST_MVU_SUBPLUGIN_ID,
								allowedPrefixes: MVU_ALLOWED_PREFIXES,
								proposals,
								recordRejections: true,
							},
						);
						appliedCount = committed.accepted.length;
						for (const rej of committed.rejected) {
							rejections.push({
								path: rej.path.join("."),
								reason: rej.reason,
							});
						}
					}

					const durationMs = Math.max(
						0,
						Math.round(performance.now() - startedAt),
					);
					const reason =
						rejections.length > 0
							? `应用 ${appliedCount} 项 mvu 变更，拒绝 ${rejections.length} 项`
							: appliedCount > 0
								? `应用 ${appliedCount} 项 mvu 变更`
								: null;

					return {
						plugin: ST_MVU_SUBPLUGIN_ID,
						durationMs,
						outcome: "ok",
						reason,
						appliedCount,
						...(rejections.length > 0 ? { rejections } : {}),
					};
				},
			});
		},
	};
}
