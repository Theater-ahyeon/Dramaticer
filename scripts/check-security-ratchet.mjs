import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

function walkSourceFiles(root) {
	if (!existsSync(root)) return [];
	const files = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === "dist") continue;
		const path = join(root, entry.name);
		if (entry.isDirectory()) files.push(...walkSourceFiles(path));
		else if (/\.[cm]?[jt]sx?$/.test(entry.name)) files.push(path);
	}
	return files;
}

function parseSource(path) {
	return ts.createSourceFile(
		path,
		readFileSync(path, "utf8"),
		ts.ScriptTarget.Latest,
		true,
	);
}

function findVariable(source, name) {
	let found = null;
	const visit = (node) => {
		if (ts.isVariableStatement(node)) {
			for (const declaration of node.declarationList.declarations) {
				if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
					found = { statement: node, declaration };
				}
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

function readStringArray(initializer) {
	if (initializer === undefined) return null;
	let node = initializer;
	if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
	if (!ts.isArrayLiteralExpression(node)) return null;
	const values = [];
	for (const element of node.elements) {
		if (!ts.isStringLiteral(element)) return null;
		values.push(element.text);
	}
	return values;
}

function readFrozenStringArray(source, name) {
	const variable = findVariable(source, name);
	if (variable === null) return { values: null, frozen: false, exported: false };
	const initializer = variable.declaration.initializer;
	const frozen =
		initializer !== undefined &&
		ts.isCallExpression(initializer) &&
		ts.isPropertyAccessExpression(initializer.expression) &&
		ts.isIdentifier(initializer.expression.expression) &&
		initializer.expression.expression.text === "Object" &&
		initializer.expression.name.text === "freeze";
	const argument =
		frozen && initializer.arguments.length === 1 ? initializer.arguments[0] : initializer;
	return {
		values: argument === undefined ? null : readStringArray(argument),
		frozen,
		exported: variable.statement.modifiers?.some(
			(modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
		) ?? false,
	};
}

function collectStringLiterals(node, output = []) {
	if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
		output.push(node);
	}
	ts.forEachChild(node, (child) => collectStringLiterals(child, output));
	return output;
}

function isInsideFloorRendererSchema(node) {
	let current = node.parent;
	while (current !== undefined) {
		if (
			ts.isFunctionDeclaration(current) &&
			current.name?.text === "parseFloorRendererPayload"
		) {
			return true;
		}
		current = current.parent;
	}
	return false;
}

export function checkSecurityRatchet(root = process.cwd()) {
	const failures = [];
	const fail = (message) => failures.push(message);
	const coreDomain = join(root, "packages/core/src/domain");
	const helperPath = join(
		root,
		"packages/st-compat/src/st-renderer/st-helper-functions.ts",
	);
	const helper = readFrozenStringArray(parseSource(helperPath), "ST_HELPER_ALLOWED_FUNCTIONS");
	if (helper.values === null) fail("ST_HELPER_ALLOWED_FUNCTIONS 必须是静态字符串数组");
	else {
		if (helper.values.length > 40) {
			fail(`ST_HELPER_ALLOWED_FUNCTIONS 数量 ${helper.values.length} 超过上限 40`);
		}
		if (new Set(helper.values).size !== helper.values.length) {
			fail("ST_HELPER_ALLOWED_FUNCTIONS 包含重复名称");
		}
		if (!helper.frozen) fail("ST_HELPER_ALLOWED_FUNCTIONS 必须使用 Object.freeze");
		if (!helper.exported) fail("ST_HELPER_ALLOWED_FUNCTIONS 必须导出");
	}

	const pluginSource = parseSource(join(coreDomain, "declarative-plugins.ts"));
	const l1 = readStringArray(
		findVariable(pluginSource, "DECLARATIVE_PLUGIN_KINDS")?.declaration.initializer,
	);
	const l2 = readStringArray(
		findVariable(pluginSource, "SANDBOX_UI_PLUGIN_KINDS")?.declaration.initializer,
	);
	if (l1 === null) fail("DECLARATIVE_PLUGIN_KINDS 必须是静态字符串数组");
	else if (l1.includes("floor-renderer")) fail("L1 DECLARATIVE_PLUGIN_KINDS 不得包含 floor-renderer");
	if (l2 === null || !l2.includes("floor-renderer")) {
		fail("SANDBOX_UI_PLUGIN_KINDS 必须包含 floor-renderer");
	}

	for (const path of walkSourceFiles(coreDomain)) {
		for (const literal of collectStringLiterals(parseSource(path))) {
			if (literal.text === "script" && !isInsideFloorRendererSchema(literal)) {
				fail(
					`L1 Schema 不得声明 script 字段：${relative(root, path)}:${literal.getLineAndCharacterOfNumber(literal.getStart()).line + 1}`,
				);
			}
		}
	}

	const sourceRoots = [
		"packages/core/src",
		"packages/server/src",
		"packages/st-compat/src",
		"packages/web/src",
	];
	for (const sourceRoot of sourceRoots) {
		for (const path of walkSourceFiles(join(root, sourceRoot))) {
			for (const literal of collectStringLiterals(parseSource(path))) {
				if (literal.text.includes("allow-same-origin")) {
					fail(
						`前端或沙箱代码不得出现 allow-same-origin：${relative(root, path)}:${literal.getLineAndCharacterOfNumber(literal.getStart()).line + 1}`,
					);
				}
			}
		}
	}

	return {
		ok: failures.length === 0,
		failures,
		helperCount: helper.values?.length ?? 0,
		l1Count: l1?.length ?? 0,
		l2Count: l2?.length ?? 0,
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const result = checkSecurityRatchet();
	if (result.ok) {
		console.log(
			`安全棘轮通过：ST_HELPER_ALLOWED_FUNCTIONS=${result.helperCount}，L1=${result.l1Count}，L2=${result.l2Count}`,
		);
	} else {
		for (const failure of result.failures) console.error(`[security-ratchet] ${failure}`);
		process.exitCode = 1;
	}
}
