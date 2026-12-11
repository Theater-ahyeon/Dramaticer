import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

function walkSourceFiles(root, fail, label) {
	if (!existsSync(root)) {
		fail(`被检目录缺失：${label}`);
		return [];
	}
	const files = [];
	const visitDir = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name === "node_modules" || entry.name === "dist") continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) visitDir(full);
			else if (/\.[cm]?[jt]sx?$/.test(entry.name)) files.push(full);
		}
	};
	visitDir(root);
	if (files.length === 0) {
		fail(`被检目录不含任何源码文件：${label}`);
	}
	return files;
}

function parseRequiredSource(root, relPath, fail) {
	const full = join(root, relPath);
	if (!existsSync(full)) {
		fail(`被检文件缺失：${relPath}`);
		return null;
	}
	return ts.createSourceFile(
		full,
		readFileSync(full, "utf8"),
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

function unwrapExpr(node) {
	let cur = node;
	while (
		cur !== undefined &&
		(ts.isAsExpression(cur) ||
			ts.isSatisfiesExpression(cur) ||
			ts.isParenthesizedExpression(cur))
	) {
		cur = cur.expression;
	}
	return cur;
}

function readStringArray(initializer) {
	const node = unwrapExpr(initializer);
	if (node === undefined || !ts.isArrayLiteralExpression(node)) return null;
	const values = [];
	for (const element of node.elements) {
		if (!ts.isStringLiteral(element)) return null;
		values.push(element.text);
	}
	return values;
}

function isObjectFreezeCall(node) {
	return (
		node !== undefined &&
		ts.isCallExpression(node) &&
		ts.isPropertyAccessExpression(node.expression) &&
		ts.isIdentifier(node.expression.expression) &&
		node.expression.expression.text === "Object" &&
		node.expression.name.text === "freeze" &&
		node.arguments.length === 1
	);
}

function readFrozenStringArray(source, name) {
	const variable = findVariable(source, name);
	if (variable === null) return { values: null, frozen: false, exported: false };
	const initializer = variable.declaration.initializer;
	const frozen = isObjectFreezeCall(initializer);
	const argument = frozen ? initializer.arguments[0] : initializer;
	return {
		values: argument === undefined ? null : readStringArray(argument),
		frozen,
		exported:
			variable.statement.modifiers?.some(
				(modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
			) ?? false,
	};
}

function readFrozenCapabilityMap(source, name) {
	const variable = findVariable(source, name);
	if (variable === null) {
		return {
			keys: null,
			values: null,
			frozen: false,
			exported: false,
			hasSatisfiesRecord: false,
		};
	}
	const initializer = variable.declaration.initializer;
	const frozen = isObjectFreezeCall(initializer);
	const arg = frozen ? initializer.arguments[0] : initializer;
	let hasSatisfiesRecord = false;
	const checkSatisfies = (node) => {
		if (node === undefined) return;
		if (ts.isSatisfiesExpression(node)) {
			const typeText = node.type.getText(source);
			if (
				typeText.includes("Record<") &&
				typeText.includes("SandboxBridgeCapability")
			) {
				hasSatisfiesRecord = true;
			}
		}
		if (
			ts.isAsExpression(node) ||
			ts.isSatisfiesExpression(node) ||
			ts.isParenthesizedExpression(node)
		) {
			checkSatisfies(node.expression);
		}
	};
	checkSatisfies(arg);
	const obj = unwrapExpr(arg);
	if (obj === undefined || !ts.isObjectLiteralExpression(obj)) {
		return {
			keys: null,
			values: null,
			frozen,
			exported:
				variable.statement.modifiers?.some(
					(modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
				) ?? false,
			hasSatisfiesRecord,
		};
	}
	const keys = [];
	const values = new Map();
	for (const prop of obj.properties) {
		if (!ts.isPropertyAssignment(prop)) continue;
		const key =
			ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
				? prop.name.text
				: null;
		const valNode = unwrapExpr(prop.initializer);
		const val =
			valNode !== undefined && ts.isStringLiteral(valNode)
				? valNode.text
				: null;
		if (key !== null && val !== null) {
			keys.push(key);
			values.set(key, val);
		}
	}
	return {
		keys,
		values,
		frozen,
		exported:
			variable.statement.modifiers?.some(
				(modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
			) ?? false,
		hasSatisfiesRecord,
	};
}

function collectStringLiterals(node, output = []) {
	if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
		output.push(node);
	}
	ts.forEachChild(node, (child) => {
		collectStringLiterals(child, output);
	});
	return output;
}

function hasCallExpressionNamed(source, fnName) {
	let found = false;
	const visit = (node) => {
		if (found) return;
		if (ts.isCallExpression(node)) {
			const callee = node.expression;
			if (ts.isIdentifier(callee) && callee.text === fnName) {
				found = true;
				return;
			}
			if (ts.isPropertyAccessExpression(callee) && callee.name.text === fnName) {
				found = true;
				return;
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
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

function isInsideSandboxStorageScopes(node, relFilePath) {
	if (relFilePath.replace(/\\/g, "/") !== "packages/core/src/domain/sandbox.ts") {
		return false;
	}
	let current = node.parent;
	while (current !== undefined) {
		if (
			ts.isVariableDeclaration(current) &&
			ts.isIdentifier(current.name) &&
			current.name.text === "SANDBOX_STORAGE_SCOPES"
		) {
			return true;
		}
		current = current.parent;
	}
	return false;
}

/**
 * W1-S / D11 / R3 安全门禁：
 * 1. `ST_HELPER_ALLOWED_FUNCTIONS` 显式白名单 + `ST_HELPER_CAPABILITY_MAP satisfies Record<..., SandboxBridgeCapability>`（无数量上限）；
 * 2. AST 断言带写能力的 MVU/沙箱台账写入实现必须调用 `commitGuardedLedgerWrites`；
 * 3. `floor-renderer` 归入 L2 `SANDBOX_UI_PLUGIN_KINDS`，L1 `DECLARATIVE_PLUGIN_KINDS` 与 L1 Schema 禁含 `script`；
 * 4. 全仓源码禁止 `allow-same-origin`；
 * 5. 任何被检文件或目录缺失直接判失败（严禁静默跳过）。
 */
export function checkSecurityRatchet(root = process.cwd()) {
	const failures = [];
	const fail = (message) => failures.push(message);

	// 1. D11/R3: ST_HELPER_ALLOWED_FUNCTIONS + ST_HELPER_CAPABILITY_MAP
	const helperSource = parseRequiredSource(
		root,
		"packages/st-compat/src/st-renderer/st-helper-functions.ts",
		fail,
	);
	let helperCount = 0;
	if (helperSource !== null) {
		const helper = readFrozenStringArray(
			helperSource,
			"ST_HELPER_ALLOWED_FUNCTIONS",
		);
		const capMap = readFrozenCapabilityMap(
			helperSource,
			"ST_HELPER_CAPABILITY_MAP",
		);
		if (helper.values === null || helper.values.length === 0) {
			fail("ST_HELPER_ALLOWED_FUNCTIONS 必须是非空静态字符串数组");
		} else {
			helperCount = helper.values.length;
			if (new Set(helper.values).size !== helper.values.length) {
				fail("ST_HELPER_ALLOWED_FUNCTIONS 包含重复名称");
			}
			if (!helper.frozen) {
				fail("ST_HELPER_ALLOWED_FUNCTIONS 必须使用 Object.freeze");
			}
			if (!helper.exported) fail("ST_HELPER_ALLOWED_FUNCTIONS 必须导出");
		}
		if (capMap.keys === null) {
			fail("ST_HELPER_CAPABILITY_MAP 必须是静态对象字面量映射");
		} else {
			if (!capMap.frozen) {
				fail("ST_HELPER_CAPABILITY_MAP 必须使用 Object.freeze");
			}
			if (!capMap.exported) fail("ST_HELPER_CAPABILITY_MAP 必须导出");
			if (!capMap.hasSatisfiesRecord) {
				fail(
					"ST_HELPER_CAPABILITY_MAP 必须使用 satisfies Record<..., SandboxBridgeCapability> 做类型级权限映射（D11）",
				);
			}
			if (helper.values !== null) {
				const helperSet = new Set(helper.values);
				const mapSet = new Set(capMap.keys);
				for (const fn of helperSet) {
					if (!mapSet.has(fn)) {
						fail(`ST_HELPER_CAPABILITY_MAP 缺少白名单函数 ${fn} 的能力映射`);
					}
				}
				for (const fn of mapSet) {
					if (!helperSet.has(fn)) {
						fail(`ST_HELPER_CAPABILITY_MAP 包含未在白名单枚举的函数 ${fn}`);
					}
				}
			}
		}
	}

	// 2. D11: 带写能力的 ST 状态写入实现必须经由 commitGuardedLedgerWrites
	const mvuSource = parseRequiredSource(
		root,
		"packages/st-compat/src/subplugins/mvu.ts",
		fail,
	);
	if (
		mvuSource !== null &&
		!hasCallExpressionNamed(mvuSource, "commitGuardedLedgerWrites")
	) {
		fail(
			"packages/st-compat/src/subplugins/mvu.ts 必须经由 commitGuardedLedgerWrites 执行受守台账写入（D11/I12）",
		);
	}

	// 3. D13: floor-renderer 剥离至 L2 且 L1 Schema 禁含 script
	const pluginSource = parseRequiredSource(
		root,
		"packages/core/src/domain/declarative-plugins.ts",
		fail,
	);
	let l1Count = 0;
	let l2Count = 0;
	if (pluginSource !== null) {
		const l1 = readStringArray(
			findVariable(pluginSource, "DECLARATIVE_PLUGIN_KINDS")?.declaration
				.initializer,
		);
		const l2 = readStringArray(
			findVariable(pluginSource, "SANDBOX_UI_PLUGIN_KINDS")?.declaration
				.initializer,
		);
		if (l1 === null) fail("DECLARATIVE_PLUGIN_KINDS 必须是静态字符串数组");
		else {
			l1Count = l1.length;
			if (l1.includes("floor-renderer")) {
				fail("L1 DECLARATIVE_PLUGIN_KINDS 不得包含 floor-renderer");
			}
		}
		if (l2 === null || !l2.includes("floor-renderer")) {
			fail("SANDBOX_UI_PLUGIN_KINDS 必须包含 floor-renderer");
		} else {
			l2Count = l2.length;
		}
	}

	const coreDomain = join(root, "packages/core/src/domain");
	for (const filePath of walkSourceFiles(
		coreDomain,
		fail,
		"packages/core/src/domain",
	)) {
		const sf = ts.createSourceFile(
			filePath,
			readFileSync(filePath, "utf8"),
			ts.ScriptTarget.Latest,
			true,
		);
		const relFile = relative(root, filePath);
		for (const literal of collectStringLiterals(sf)) {
			if (
				literal.text === "script" &&
				!isInsideFloorRendererSchema(literal) &&
				!isInsideSandboxStorageScopes(literal, relFile)
			) {
				fail(
					`L1 Schema 不得声明 script 字段：${relFile}:${sf.getLineAndCharacterOfPosition(literal.getStart()).line + 1}`,
				);
			}
		}
	}

	// 4. D11/I18: 全仓禁止 allow-same-origin
	const sourceRoots = [
		"packages/core/src",
		"packages/server/src",
		"packages/st-compat/src",
		"packages/web/src",
	];
	for (const sourceRoot of sourceRoots) {
		for (const filePath of walkSourceFiles(
			join(root, sourceRoot),
			fail,
			sourceRoot,
		)) {
			const sf = ts.createSourceFile(
				filePath,
				readFileSync(filePath, "utf8"),
				ts.ScriptTarget.Latest,
				true,
			);
			for (const literal of collectStringLiterals(sf)) {
				if (literal.text.includes("allow-same-origin")) {
					fail(
						`前端或沙箱代码不得出现 allow-same-origin：${relative(root, filePath)}:${sf.getLineAndCharacterOfPosition(literal.getStart()).line + 1}`,
					);
				}
			}
		}
	}

	return {
		ok: failures.length === 0,
		failures,
		helperCount,
		l1Count,
		l2Count,
	};
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const result = checkSecurityRatchet();
	if (result.ok) {
		console.log(
			`安全棘轮通过：ST_HELPER_ALLOWED_FUNCTIONS=${result.helperCount}，L1=${result.l1Count}，L2=${result.l2Count}`,
		);
	} else {
		for (const failure of result.failures) {
			console.error(`[security-ratchet] ${failure}`);
		}
		process.exitCode = 1;
	}
}
