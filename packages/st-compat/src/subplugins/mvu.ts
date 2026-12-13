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
import { registerStCompatCoreHooks } from "../block-aliases.js";
import {
	type MvuInitVarSource,
	buildMvuCardInitState,
	isMvuInitVarName,
} from "../st-mvu/initvar.js";
import { type MvuSchemaNode, buildMvuInitState } from "../st-mvu/schema.js";
import {
	type MvuPatchOperation,
	applyMvuPatch,
	parseMvuUpdate,
} from "../st-mvu/update.js";
import { type SnapshotDiff, diffSnapshots } from "../state-diff.js";
import { parseWorldInfoJson } from "../world-info.js";
import {
	MVU_SCOPE_VIOLATION_REASON,
	isDisallowedMvuKey,
	isDisallowedMvuPath,
	sanitizeMvuObject,
	sanitizeMvuValue,
} from "./mvu-path-guard.js";
import {
	readArchivedCardFields,
	registerStCardEjsSlotIfLeader,
} from "./st-ejs-plugin.js";

export { isDisallowedMvuKey, isDisallowedMvuPath, sanitizeMvuValue };

export const ST_MVU_SUBPLUGIN_ID = "compat.st-mvu";
const WORLDBOOKS_ARCHIVE_KV_KEY = "compat.st.worldbooks";
const MVU_ALLOWED_PREFIXES: readonly string[] = ["mvu"];

function buildMvuLedgerProposals(params: {
	readonly storyId: string;
	readonly nodeId: string;
	readonly diffs: readonly SnapshotDiff[];
	readonly ports: Pick<UnitOfWorkPorts, "scenes">;
	readonly rejections?: WorldGuardTurnRejection[];
	readonly recordRejections: boolean;
}): GuardedLedgerProposal[] {
	const proposals: GuardedLedgerProposal[] = [];
	for (const diff of params.diffs) {
		if (
			diff.path.length === 0 ||
			diff.path.some((seg) => isDisallowedMvuKey(seg))
		) {
			const pathLabel = `/${diff.path.join("/")}`;
			params.rejections?.push({
				path: pathLabel,
				reason: MVU_SCOPE_VIOLATION_REASON,
			});
			if (params.recordRejections) {
				params.ports.scenes.recordMemoryRejection({
					storyId: params.storyId,
					nodeId: params.nodeId,
					kind: "mvu_scope_violation",
					text: `${diff.op} ${pathLabel}`,
					reason: MVU_SCOPE_VIOLATION_REASON,
				});
			}
			continue;
		}

		if (diff.op === "set") {
			const valueCheck = sanitizeMvuValue(diff.value, diff.path);
			for (const stripped of valueCheck.strippedPaths) {
				params.rejections?.push({
					path: stripped,
					reason: MVU_SCOPE_VIOLATION_REASON,
				});
				if (params.recordRejections) {
					params.ports.scenes.recordMemoryRejection({
						storyId: params.storyId,
						nodeId: params.nodeId,
						kind: "mvu_scope_violation",
						text: `set ${stripped}`,
						reason: MVU_SCOPE_VIOLATION_REASON,
					});
				}
			}
			proposals.push({
				nodeId: params.nodeId,
				path: ["mvu", ...diff.path],
				op: "set",
				value: valueCheck.sanitized,
				priority: "rule_extension",
				source: "settler",
				writer: ST_MVU_SUBPLUGIN_ID,
				allowedPrefixes: MVU_ALLOWED_PREFIXES,
			});
			continue;
		}

		proposals.push({
			nodeId: params.nodeId,
			path: ["mvu", ...diff.path],
			op: diff.op,
			priority: "rule_extension",
			source: "settler",
			writer: ST_MVU_SUBPLUGIN_ID,
			allowedPrefixes: MVU_ALLOWED_PREFIXES,
		});
	}
	return proposals;
}

function collectInitVarSourcesFromReader(
	stories: Pick<StoryStore, "getStoryValue">,
	nodes: Pick<StoryStore, "getPathToNode">,
	storyId: string,
	parentNodeId: string | null,
): {
	readonly worldBookEntries: readonly MvuInitVarSource[];
	readonly firstMessage: string | null;
} {
	const worldBookEntries: MvuInitVarSource[] = [];
	const rawBooks = stories.getStoryValue(storyId, WORLDBOOKS_ARCHIVE_KV_KEY);
	if (Array.isArray(rawBooks)) {
		for (const item of rawBooks) {
			if (!isJsonObject(item) || !isJsonObject(item.raw)) continue;
			try {
				const world = parseWorldInfoJson(JSON.stringify(item.raw));
				for (const entry of world.entries) {
					const rawName = entry.comment || entry.keys[0] || entry.sourceKey;
					const hasNameMarker = isMvuInitVarName(rawName);
					const hasContentMarker =
						/^\s*\[initvar\]/im.test(entry.content) ||
						/<initvar>/i.test(entry.content);
					if (entry.disabled && !hasNameMarker && !hasContentMarker) continue;
					if (!hasNameMarker && !hasContentMarker) continue;
					worldBookEntries.push({
						name: hasNameMarker ? rawName : `[initvar] ${rawName}`,
						content: entry.content.replace(/^\s*\[initvar\]\s*/i, ""),
					});
				}
			} catch {
				// 忽略单个损坏归档世界书，保障正文与其余流程正常推进。
			}
		}
	}

	const archivedCard = readArchivedCardFields(
		{ getStoryValue: (id, key) => stories.getStoryValue(id, key) },
		storyId,
	);
	if (archivedCard !== null) {
		for (let i = 0; i < archivedCard.initvarMeta.length; i += 1) {
			const metaText = archivedCard.initvarMeta[i];
			if (metaText !== undefined && metaText.trim().length > 0) {
				worldBookEntries.push({
					name: `[initvar] card-meta-${i}`,
					content: metaText.replace(/^\s*\[initvar\]\s*/i, ""),
				});
			}
		}
	}

	let firstMessage: string | null = null;
	if (parentNodeId !== null) {
		const path = nodes.getPathToNode(parentNodeId);
		for (const node of path) {
			if (node.role === "assistant" && /<initvar>/i.test(node.raw)) {
				firstMessage = node.raw;
				break;
			}
		}
	}
	if (
		firstMessage === null &&
		archivedCard !== null &&
		/<initvar>/i.test(archivedCard.firstMessage)
	) {
		firstMessage = archivedCard.firstMessage;
	}

	return { worldBookEntries, firstMessage };
}

function collectInitVarSourcesFromPorts(
	ports: UnitOfWorkPorts,
	storyId: string,
	parentNodeId: string | null,
): {
	readonly worldBookEntries: readonly MvuInitVarSource[];
	readonly firstMessage: string | null;
} {
	return collectInitVarSourcesFromReader(
		ports.stories,
		ports.nodes,
		storyId,
		parentNodeId,
	);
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
	ledgerDiffs: Pick<UnitOfWorkPorts["ledgerDiffs"], "getStateDiffsAlongPath">,
	snapshotNodeId: string,
): Set<string> {
	const deleted = new Set<string>();
	for (const diff of ledgerDiffs.getStateDiffsAlongPath(snapshotNodeId)) {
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
 * 在开场楼层（Floor 1）或指定锚点楼层上，通过受守结算网关（`commitGuardedLedgerWrites`）
 * 播种角色卡 `[initvar]` / `<initvar>` / 元数据初始 `mvu.*` 变量（I12/I16），绝不修改 `nodes.raw`（I4）。
 */
export function seedMvuInitVarsForStory(
	store: StoryStore,
	storyId: string,
	targetNodeId?: string | null,
): number {
	return store.uow.run((ports) => {
		let seedNodeId = targetNodeId ?? null;
		if (seedNodeId === null) {
			const head = ports.nodes.getHead(storyId);
			if (head === null) return 0;
			const path = ports.nodes.getPathToNode(head.id);
			const assistants = path.filter((n) => n.role === "assistant");
			seedNodeId =
				assistants.length === 1 && assistants[0] !== undefined
					? assistants[0].id
					: head.id;
		}
		const existingSnapshot =
			ports.ledgerDiffs.getStateSnapshot(seedNodeId).state;
		const existingMvu =
			isJsonObject(existingSnapshot) && isJsonObject(existingSnapshot.mvu)
				? existingSnapshot.mvu
				: null;
		const initSources = collectInitVarSourcesFromPorts(
			ports,
			storyId,
			seedNodeId,
		);
		const initResult = buildMvuCardInitState(initSources);
		if (initResult.state === null) return 0;

		const sanitizedInitData = sanitizeMvuObject(
			initResult.state.data,
		).sanitized;
		const baseMvuData: JsonObject = existingMvu ?? {};
		const deletedPaths = collectDeletedMvuPaths(ports.ledgerDiffs, seedNodeId);
		const targetData =
			existingMvu === null
				? sanitizedInitData
				: mergeMissingMvuDefaults(existingMvu, sanitizedInitData, deletedPaths);
		const diffs = diffSnapshots(baseMvuData, targetData);
		if (diffs.length === 0) return 0;

		const proposals = buildMvuLedgerProposals({
			storyId,
			nodeId: seedNodeId,
			diffs,
			ports,
			recordRejections: false,
		});
		if (proposals.length === 0) return 0;
		const committed = commitGuardedLedgerWrites(
			{
				ports: {
					ledgerDiffs: ports.ledgerDiffs,
					playerEdits: ports.playerEdits,
				},
				recordMemoryRejection: (rec) => ports.scenes.recordMemoryRejection(rec),
			},
			{
				storyId,
				nodeId: seedNodeId,
				priority: "rule_extension",
				source: "settler",
				writer: ST_MVU_SUBPLUGIN_ID,
				allowedPrefixes: MVU_ALLOWED_PREFIXES,
				proposals,
				recordRejections: true,
			},
		);
		return committed.accepted.length;
	});
}

/**
 * MVU 变量子插件（`compat.st-mvu`，故事级 / 默认关 / additive）：
 * - 装配期在 Floor 1 存在且尚未播种时，通过受守结算网关自动补全初始 `mvu.*` 变量；
 * - 通过 `WorldSchemaAndGuard` 挂接于 `turn.ts` 的 `uow.run` 提交事务内；
 * - 仅允许向 `mvu.*` 写入 `state_diffs`（卡片路径如 `/character/hp` 落入 `mvu.character.hp`，与原生台账隔离），禁止 `..` 路径穿越、空路径段、只读 `$native` 或任何越界逃逸；
 * - 遵守祖先路径 `player_edits` 玩家锁，被拒写入记入 `memory_rejections` 与 `TurnTrace.hooks`；
 * - 严格不修改楼层原文 `nodes.raw`（I4）。
 */
export function createStMvuPluginFactory(): StoryExtensionPluginFactory<StoryStore> {
	return {
		pluginId: ST_MVU_SUBPLUGIN_ID,
		apply(ctx) {
			registerStCompatCoreHooks();
			registerStCardEjsSlotIfLeader(ctx, ST_MVU_SUBPLUGIN_ID);
			seedMvuInitVarsForStory(ctx.store, ctx.storyId);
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
							const sanitizedInitData = sanitizeMvuObject(
								initResult.state.data,
							).sanitized;
							const deletedPaths = collectDeletedMvuPaths(
								ports.ledgerDiffs,
								snapshotNodeId,
							);
							const merged = mergeMissingMvuDefaults(
								existingMvu,
								sanitizedInitData,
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
						const sanitizedInitData = sanitizeMvuObject(
							initResult.state.data,
						).sanitized;
						const built = buildMvuInitState(sanitizedInitData);
						overlayInitSchemaMetadata(built.schema, initResult.state.schema);
						currentState = {
							...built,
							options: initResult.state.options,
						};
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
							rejections.push({
								path: op.path,
								reason: MVU_SCOPE_VIOLATION_REASON,
							});
							ports.scenes.recordMemoryRejection({
								storyId,
								nodeId,
								kind: "mvu_scope_violation",
								text:
									op.from !== undefined
										? `${op.op} ${op.from} -> ${op.path}`
										: `${op.op} ${op.path}`,
								reason: MVU_SCOPE_VIOLATION_REASON,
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
					const proposals = buildMvuLedgerProposals({
						storyId,
						nodeId,
						diffs,
						ports,
						rejections,
						recordRejections: true,
					});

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
