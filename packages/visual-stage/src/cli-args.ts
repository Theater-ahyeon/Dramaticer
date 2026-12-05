import path from "node:path";

export const IMAGES_CLI_USAGE =
	"用法：dramaticer images workflow import --file <路径> --name <名称> [--db <路径>] [--images <路径>] [--slots <json>] | list [--db <路径>] | show <id> [--db <路径>] | delete <id> [--db <路径>]；dramaticer images profiles --story <id> --db <路径> [--json] [--generate]；dramaticer images generate --node <id> --scene <文本> [--characters a,b] [--shot <镜头>] [--mood <气氛>] [--db <路径>]；dramaticer images list --node <id> [--db <路径>]";

export type ImagesCliArgs =
	| {
			readonly action: "import";
			readonly dbPath: string;
			readonly imagesPath: string;
			readonly file: string;
			readonly name: string;
			readonly slots: unknown;
	  }
	| { readonly action: "list"; readonly dbPath: string }
	| { readonly action: "show"; readonly dbPath: string; readonly id: string }
	| { readonly action: "delete"; readonly dbPath: string; readonly id: string }
	| {
			readonly action: "profiles";
			readonly dbPath: string;
			readonly storyId: string;
			readonly json: boolean;
			readonly generate: boolean;
	  }
	| {
			readonly action: "generate";
			readonly dbPath: string;
			readonly nodeId: string;
			readonly scene: string;
			readonly characters: readonly string[];
			readonly shot: string | undefined;
			readonly mood: string | undefined;
	  }
	| {
			readonly action: "node-list";
			readonly dbPath: string;
			readonly nodeId: string;
	  };

export function parseImagesCliArgs(
	args: readonly string[],
	repoRoot: string,
): ImagesCliArgs {
	if (args[0] !== "images") throw new Error(IMAGES_CLI_USAGE);
	if (args[1] === "profiles") return parseProfilesArgs(args, repoRoot);
	if (args[1] === "generate") {
		return parseNodeImageArgs(args, "generate", repoRoot);
	}
	const nodeFlag = args
		.slice(2)
		.some((arg) => arg === "--node" || arg.startsWith("--node="));
	if (args[1] === "list" && nodeFlag) {
		return parseNodeImageArgs(args, "node-list", repoRoot);
	}
	if (args[1] !== "workflow") throw new Error(IMAGES_CLI_USAGE);
	const action = args[2];
	if (
		action !== "import" &&
		action !== "list" &&
		action !== "show" &&
		action !== "delete"
	) {
		throw new Error(IMAGES_CLI_USAGE);
	}
	const allowed: Readonly<Record<string, true>> =
		action === "import"
			? { file: true, name: true, db: true, images: true, slots: true }
			: { db: true };
	const values = new Map<string, string>();
	let positional: string | null = null;
	for (let index = 3; index < args.length; index += 1) {
		const arg = args[index] as string;
		if (!arg.startsWith("--")) {
			if (positional !== null) {
				throw new Error(`多余的参数 ${arg}；${IMAGES_CLI_USAGE}`);
			}
			positional = arg;
			continue;
		}
		const equals = arg.indexOf("=");
		const key = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
		if (allowed[key] !== true) {
			throw new Error(`不认识的参数 --${key}；${IMAGES_CLI_USAGE}`);
		}
		if (values.has(key)) {
			throw new Error(`参数 --${key} 重复；${IMAGES_CLI_USAGE}`);
		}
		const value = equals === -1 ? args[index + 1] : arg.slice(equals + 1);
		if (equals === -1) index += 1;
		if (value === undefined || value.trim().length === 0) {
			throw new Error(`--${key} 后面必须写值；${IMAGES_CLI_USAGE}`);
		}
		values.set(key, value);
	}
	const dbPath =
		values.get("db") ?? path.join(repoRoot, "data", "dramaticer.db");
	if (action === "list") {
		if (positional !== null) {
			throw new Error(`多余的参数 ${positional}；${IMAGES_CLI_USAGE}`);
		}
		return { action, dbPath };
	}
	if (action === "import") {
		if (positional !== null) {
			throw new Error(`多余的参数 ${positional}；${IMAGES_CLI_USAGE}`);
		}
		const file = values.get("file");
		const name = values.get("name");
		if (file === undefined) {
			throw new Error(`--file 必须是非空路径；${IMAGES_CLI_USAGE}`);
		}
		if (name === undefined) {
			throw new Error(`--name 必须是非空名称；${IMAGES_CLI_USAGE}`);
		}
		const imagesPath =
			values.get("images") ?? path.join(repoRoot, "data", "images.yaml");
		const rawSlots = values.get("slots");
		let slots: unknown;
		if (rawSlots !== undefined) {
			try {
				slots = JSON.parse(rawSlots);
			} catch {
				throw new Error(`--slots 必须是合法 JSON；${IMAGES_CLI_USAGE}`);
			}
		}
		return { action, dbPath, imagesPath, file, name, slots };
	}
	if (positional === null) {
		throw new Error(`${action} 需要 workflow id；${IMAGES_CLI_USAGE}`);
	}
	return { action, dbPath, id: positional };
}

function parseProfilesArgs(
	args: readonly string[],
	repoRoot: string,
): Extract<ImagesCliArgs, { readonly action: "profiles" }> {
	const values = new Map<string, string>();
	const flags = new Set<string>();
	for (let index = 2; index < args.length; index += 1) {
		const arg = args[index] as string;
		if (!arg.startsWith("--")) {
			throw new Error(`多余的参数 ${arg}；${IMAGES_CLI_USAGE}`);
		}
		const equals = arg.indexOf("=");
		const key = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
		if (key === "json" || key === "generate") {
			if (equals !== -1) {
				throw new Error(`--${key} 不接受值；${IMAGES_CLI_USAGE}`);
			}
			if (flags.has(key)) {
				throw new Error(`参数 --${key} 重复；${IMAGES_CLI_USAGE}`);
			}
			flags.add(key);
			continue;
		}
		if (key !== "story" && key !== "db") {
			throw new Error(`不认识的参数 --${key}；${IMAGES_CLI_USAGE}`);
		}
		if (values.has(key)) {
			throw new Error(`参数 --${key} 重复；${IMAGES_CLI_USAGE}`);
		}
		const value = equals === -1 ? args[index + 1] : arg.slice(equals + 1);
		if (equals === -1) index += 1;
		if (value === undefined || value.trim().length === 0) {
			throw new Error(`--${key} 后面必须写值；${IMAGES_CLI_USAGE}`);
		}
		values.set(key, value);
	}
	const storyId = values.get("story");
	if (storyId === undefined) {
		throw new Error(`--story 必须是非空故事 id；${IMAGES_CLI_USAGE}`);
	}
	return {
		action: "profiles",
		dbPath: values.get("db") ?? path.join(repoRoot, "data", "dramaticer.db"),
		storyId,
		json: flags.has("json"),
		generate: flags.has("generate"),
	};
}

function parseNodeImageArgs(
	args: readonly string[],
	action: "generate" | "node-list",
	repoRoot: string,
): Extract<ImagesCliArgs, { readonly action: "generate" | "node-list" }> {
	const allowed: Readonly<Record<string, true>> =
		action === "generate"
			? {
					node: true,
					scene: true,
					characters: true,
					shot: true,
					mood: true,
					db: true,
				}
			: { node: true, db: true };
	const values = new Map<string, string>();
	for (let index = 2; index < args.length; index += 1) {
		const arg = args[index] as string;
		if (!arg.startsWith("--")) {
			throw new Error(`多余的参数 ${arg}；${IMAGES_CLI_USAGE}`);
		}
		const equals = arg.indexOf("=");
		const key = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
		if (allowed[key] !== true) {
			throw new Error(`不认识的参数 --${key}；${IMAGES_CLI_USAGE}`);
		}
		if (values.has(key)) {
			throw new Error(`参数 --${key} 重复；${IMAGES_CLI_USAGE}`);
		}
		const value = equals === -1 ? args[index + 1] : arg.slice(equals + 1);
		if (equals === -1) index += 1;
		if (value === undefined || value.trim().length === 0) {
			throw new Error(`--${key} 后面必须写值；${IMAGES_CLI_USAGE}`);
		}
		values.set(key, value);
	}
	const nodeId = values.get("node");
	if (nodeId === undefined) {
		throw new Error(`--node 必须是非空楼层 id；${IMAGES_CLI_USAGE}`);
	}
	const dbPath =
		values.get("db") ?? path.join(repoRoot, "data", "dramaticer.db");
	if (action === "node-list") {
		return { action, dbPath, nodeId };
	}
	const scene = values.get("scene");
	if (scene === undefined) {
		throw new Error(`--scene 必须是非空文本；${IMAGES_CLI_USAGE}`);
	}
	const rawCharacters = values.get("characters");
	const characters =
		rawCharacters === undefined
			? []
			: rawCharacters.split(",").map((name) => name.trim());
	if (characters.some((name) => name.length === 0)) {
		throw new Error(`--characters 里的人物名不能为空；${IMAGES_CLI_USAGE}`);
	}
	return {
		action,
		dbPath,
		nodeId,
		scene,
		characters,
		shot: values.get("shot"),
		mood: values.get("mood"),
	};
}
