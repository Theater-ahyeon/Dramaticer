import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	type ChapterCompression,
	type NewChapterCompressionInput,
	type NewSummaryInput,
	type Summary,
	assertCompressionSections,
	formatCompressionSections,
	isCompressionLevel,
	isSummaryLevel,
} from "../../domain/memory.js";
import { createTokenEstimator } from "../../tokens.js";
import type { StoreRepoDeps } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface SummaryRow {
	readonly id: string;
	readonly story_id: string;
	readonly level: string;
	readonly start_node_id: string;
	readonly end_node_id: string;
	readonly text: string;
	readonly token_count: number;
	readonly created_at: string;
}

interface ChapterCompressionRow {
	readonly id: string;
	readonly story_id: string;
	readonly level: string;
	readonly start_node_id: string;
	readonly end_node_id: string;
	readonly sections: string;
	readonly token_count: number;
	readonly created_at: string;
}

interface NormalisedSummary {
	readonly id: string;
	readonly storyId: string;
	readonly level: Summary["level"];
	readonly startNodeId: string;
	readonly endNodeId: string;
	readonly text: string;
	readonly tokenCount: number;
	readonly createdAt: string;
}

const estimateTokens = createTokenEstimator();

function rowToSummary(row: SummaryRow): Summary {
	if (!isSummaryLevel(row.level)) {
		throw new Error(`摘要 ${row.id} 的级别不合法：${row.level}`);
	}
	return {
		id: row.id,
		storyId: row.story_id,
		level: row.level,
		startNodeId: row.start_node_id,
		endNodeId: row.end_node_id,
		text: row.text,
		tokenCount: row.token_count,
		createdAt: row.created_at,
	};
}

function rowToChapterCompression(
	row: ChapterCompressionRow,
): ChapterCompression {
	if (!isCompressionLevel(row.level)) {
		throw new Error(`压缩 ${row.id} 的级别不合法：${row.level}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(row.sections);
	} catch (error) {
		throw new Error(`压缩 ${row.id} 的 sections 不是合法 JSON`, {
			cause: error,
		});
	}
	return {
		id: row.id,
		storyId: row.story_id,
		level: row.level,
		startNodeId: row.start_node_id,
		endNodeId: row.end_node_id,
		sections: assertCompressionSections(parsed, `压缩 ${row.id} 的 sections`),
		tokenCount: row.token_count,
		createdAt: row.created_at,
	};
}

function normaliseSummary(
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	input: NewSummaryInput,
): NormalisedSummary {
	if (input === null || typeof input !== "object" || Array.isArray(input)) {
		throw new Error("摘要必须是对象");
	}
	assertNonEmptyString(input.storyId, "摘要的 storyId");
	if (!storyExists(input.storyId)) {
		throw new Error(`故事不存在：${input.storyId}`);
	}
	if (!isSummaryLevel(input.level)) {
		throw new Error(`摘要级别不合法：${String(input.level)}`);
	}
	assertNonEmptyString(input.startNodeId, "摘要的 startNodeId");
	assertNonEmptyString(input.endNodeId, "摘要的 endNodeId");
	const start = deps.nodes.getNode(input.startNodeId);
	if (!start) {
		throw new Error(`摘要的起点楼层不存在：${input.startNodeId}`);
	}
	if (start.storyId !== input.storyId) {
		throw new Error(
			`摘要的起点楼层属于另一个故事 ${start.storyId}：${input.startNodeId}`,
		);
	}
	const end = deps.nodes.getNode(input.endNodeId);
	if (!end) {
		throw new Error(`摘要的终点楼层不存在：${input.endNodeId}`);
	}
	if (end.storyId !== input.storyId) {
		throw new Error(
			`摘要的终点楼层属于另一个故事 ${end.storyId}：${input.endNodeId}`,
		);
	}
	if (typeof input.text !== "string") {
		throw new Error("摘要的 text 必须是字符串");
	}
	const text = input.text.trim();
	if (text.length === 0) {
		throw new Error("摘要的 text 不能是空字符串");
	}
	const path = deps.nodes.getPathToNode(input.endNodeId);
	const startIndex = path.findIndex((node) => node.id === input.startNodeId);
	if (startIndex === -1) {
		throw new Error(
			`摘要的起点必须是终点的祖先：${input.startNodeId} 不在 ${input.endNodeId} 的路径上`,
		);
	}
	if (startIndex === path.length - 1) {
		throw new Error("摘要的起点必须在终点之前");
	}
	const id = input.id ?? randomUUID();
	assertNonEmptyString(id, "摘要的 id");
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "摘要的 createdAt");
	return {
		id,
		storyId: input.storyId,
		level: input.level,
		startNodeId: input.startNodeId,
		endNodeId: input.endNodeId,
		text,
		tokenCount: estimateTokens(text),
		createdAt,
	};
}

function normaliseCompression(
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	input: NewChapterCompressionInput,
): ChapterCompression {
	if (input === null || typeof input !== "object" || Array.isArray(input)) {
		throw new Error("压缩必须是对象");
	}
	assertNonEmptyString(input.storyId, "压缩的 storyId");
	if (!storyExists(input.storyId)) {
		throw new Error(`故事不存在：${input.storyId}`);
	}
	if (!isCompressionLevel(input.level)) {
		throw new Error(`压缩级别不合法：${String(input.level)}`);
	}
	assertNonEmptyString(input.startNodeId, "压缩的 startNodeId");
	assertNonEmptyString(input.endNodeId, "压缩的 endNodeId");
	const start = deps.nodes.getNode(input.startNodeId);
	if (!start) {
		throw new Error(`压缩的起点楼层不存在：${input.startNodeId}`);
	}
	if (start.storyId !== input.storyId) {
		throw new Error(
			`压缩的起点楼层属于另一个故事 ${start.storyId}：${input.startNodeId}`,
		);
	}
	const end = deps.nodes.getNode(input.endNodeId);
	if (!end) {
		throw new Error(`压缩的终点楼层不存在：${input.endNodeId}`);
	}
	if (end.storyId !== input.storyId) {
		throw new Error(
			`压缩的终点楼层属于另一个故事 ${end.storyId}：${input.endNodeId}`,
		);
	}
	const sections = assertCompressionSections(input.sections, "压缩的 sections");
	const path = deps.nodes.getPathToNode(input.endNodeId);
	const startIndex = path.findIndex((node) => node.id === input.startNodeId);
	if (startIndex === -1) {
		throw new Error(
			`压缩的起点必须是终点的祖先：${input.startNodeId} 不在 ${input.endNodeId} 的路径上`,
		);
	}
	if (startIndex === path.length - 1) {
		throw new Error("压缩的起点必须在终点之前");
	}
	const id = input.id ?? randomUUID();
	assertNonEmptyString(id, "压缩的 id");
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "压缩的 createdAt");
	return {
		id,
		storyId: input.storyId,
		level: input.level,
		startNodeId: input.startNodeId,
		endNodeId: input.endNodeId,
		sections,
		tokenCount: estimateTokens(formatCompressionSections(sections)),
		createdAt,
	};
}

export function insertSummary(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	input: NewSummaryInput,
): Summary {
	const summary = normaliseSummary(deps, storyExists, input);
	db.prepare(
		`INSERT INTO summaries
			(id, story_id, level, start_node_id, end_node_id, text, token_count, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		summary.id,
		summary.storyId,
		summary.level,
		summary.startNodeId,
		summary.endNodeId,
		summary.text,
		summary.tokenCount,
		summary.createdAt,
	);
	return {
		id: summary.id,
		storyId: summary.storyId,
		level: summary.level,
		startNodeId: summary.startNodeId,
		endNodeId: summary.endNodeId,
		text: summary.text,
		tokenCount: summary.tokenCount,
		createdAt: summary.createdAt,
	};
}

export function isSummaryValid(
	deps: StoreRepoDeps,
	summary: Summary,
	headNodeId: string,
): boolean {
	const head = deps.nodes.getNode(headNodeId);
	if (!head) {
		throw new Error(`楼层节点不存在：${headNodeId}`);
	}
	if (head.storyId !== summary.storyId) return false;
	const path = deps.nodes.getPathToNode(headNodeId);
	const startIndex = path.findIndex((node) => node.id === summary.startNodeId);
	if (startIndex === -1) return false;
	const endIndex = path.findIndex((node) => node.id === summary.endNodeId);
	return endIndex !== -1 && startIndex < endIndex;
}

export function getValidSummaries(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyId: string,
	headNodeId: string,
): Summary[] {
	assertNonEmptyString(storyId, "故事 id");
	const head = deps.nodes.getNode(headNodeId);
	if (!head) {
		throw new Error(`楼层节点不存在：${headNodeId}`);
	}
	if (head.storyId !== storyId) {
		throw new Error(`楼层节点 ${headNodeId} 属于另一个故事 ${head.storyId}`);
	}
	const rows = db
		.prepare(
			`WITH RECURSIVE path(node_id, position) AS (
				SELECT id, 0 FROM nodes WHERE id = ?
				UNION ALL
				SELECT nodes.parent_id, path.position + 1
				FROM path JOIN nodes ON nodes.id = path.node_id
				WHERE nodes.parent_id IS NOT NULL
			)
			SELECT s.*
			FROM summaries AS s
			JOIN path AS start ON start.node_id = s.start_node_id
			JOIN path AS end ON end.node_id = s.end_node_id
			WHERE s.story_id = ?
				AND start.position > end.position
			ORDER BY (s.level = 'chapter') DESC, end.position DESC`,
		)
		.all(headNodeId, storyId) as SummaryRow[];
	return rows.map(rowToSummary);
}

export function insertChapterCompression(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyExists: (storyId: string) => boolean,
	input: NewChapterCompressionInput,
): ChapterCompression {
	const compression = normaliseCompression(deps, storyExists, input);
	db.prepare(
		`INSERT INTO chapter_compressions
			(id, story_id, level, start_node_id, end_node_id, sections, token_count, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		compression.id,
		compression.storyId,
		compression.level,
		compression.startNodeId,
		compression.endNodeId,
		JSON.stringify(compression.sections),
		compression.tokenCount,
		compression.createdAt,
	);
	return compression;
}

export function isCompressionValid(
	deps: StoreRepoDeps,
	compression: ChapterCompression,
	headNodeId: string,
): boolean {
	const head = deps.nodes.getNode(headNodeId);
	if (!head) {
		throw new Error(`楼层节点不存在：${headNodeId}`);
	}
	if (head.storyId !== compression.storyId) return false;
	const path = deps.nodes.getPathToNode(headNodeId);
	const startIndex = path.findIndex(
		(node) => node.id === compression.startNodeId,
	);
	if (startIndex === -1) return false;
	const endIndex = path.findIndex((node) => node.id === compression.endNodeId);
	return endIndex !== -1 && startIndex < endIndex;
}

export function getValidCompressions(
	db: Database.Database,
	deps: StoreRepoDeps,
	storyId: string,
	headNodeId: string,
): ChapterCompression[] {
	assertNonEmptyString(storyId, "故事 id");
	const head = deps.nodes.getNode(headNodeId);
	if (!head) {
		throw new Error(`楼层节点不存在：${headNodeId}`);
	}
	if (head.storyId !== storyId) {
		throw new Error(`楼层节点 ${headNodeId} 属于另一个故事 ${head.storyId}`);
	}
	const rows = db
		.prepare(
			`WITH RECURSIVE path(node_id, position) AS (
				SELECT id, 0 FROM nodes WHERE id = ?
				UNION ALL
				SELECT nodes.parent_id, path.position + 1
				FROM path JOIN nodes ON nodes.id = path.node_id
				WHERE nodes.parent_id IS NOT NULL
			)
			SELECT c.*
			FROM chapter_compressions AS c
			JOIN path AS start ON start.node_id = c.start_node_id
			JOIN path AS end ON end.node_id = c.end_node_id
			WHERE c.story_id = ?
				AND start.position > end.position
			ORDER BY (c.level = 'chapter') DESC, end.position DESC`,
		)
		.all(headNodeId, storyId) as ChapterCompressionRow[];
	return rows.map(rowToChapterCompression);
}
