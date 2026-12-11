export interface NativeMacroOptions {
	readonly user?: string;
	readonly char?: string;
	readonly now?: Date | (() => Date);
	readonly random?: () => number;
}

const NON_DETERMINISTIC_MACROS: Readonly<Record<string, true>> = {
	time: true,
	date: true,
	random: true,
	roll: true,
};

const MACRO_PATTERN = /\{\{([^{}]*)\}\}/g;
const DICE_PATTERN = /^(\d+)d(\d+)((?:\s*[+-]\s*\d+)*)$/i;
const MODIFIER_PATTERN = /([+-])\s*(\d+)/g;

interface MacroBody {
	readonly name: string;
	readonly argument?: string;
}

function parseMacroBody(body: string): MacroBody {
	const trimmed = body.trim();
	const separator = trimmed.indexOf(":");
	if (separator === -1) return { name: trimmed.toLowerCase() };
	return {
		name: trimmed.slice(0, separator).trim().toLowerCase(),
		argument: trimmed.slice(separator + 1).trim(),
	};
}

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

function pickRandom(
	argument: string,
	random: () => number,
): string | undefined {
	if (argument.length === 0) return undefined;
	const choices = argument.split(",").map((choice) => choice.trim());
	const index = Math.floor(random() * choices.length);
	return choices[index];
}

function rollDice(argument: string, random: () => number): string | undefined {
	const match = DICE_PATTERN.exec(argument);
	if (match === null) return undefined;
	const count = Number(match[1]);
	const sides = Number(match[2]);
	if (
		!Number.isSafeInteger(count) ||
		!Number.isSafeInteger(sides) ||
		count <= 0 ||
		sides <= 0
	) {
		return undefined;
	}

	let total = 0;
	for (let index = 0; index < count; index += 1) {
		total += Math.floor(random() * sides) + 1;
	}
	for (const modifier of match[3]?.matchAll(MODIFIER_PATTERN) ?? []) {
		const value = Number(modifier[2]);
		total += modifier[1] === "-" ? -value : value;
	}
	return String(total);
}

/** 展开上下文模板支持的原生宏，未识别或参数无效的宏保持原样。 */
export function expandNativeMacros(
	text: string,
	options: NativeMacroOptions = {},
): string {
	const random = options.random ?? Math.random;
	let currentDate: Date | undefined;
	const readCurrentDate = (): Date => {
		currentDate ??=
			typeof options.now === "function"
				? options.now()
				: (options.now ?? new Date());
		return currentDate;
	};

	return text.replace(MACRO_PATTERN, (whole, body: string) => {
		const macro = parseMacroBody(body);
		switch (macro.name) {
			case "user":
				return macro.argument === undefined ? (options.user ?? "") : whole;
			case "char":
				return macro.argument === undefined ? (options.char ?? "") : whole;
			case "time": {
				if (macro.argument !== undefined) return whole;
				const date = readCurrentDate();
				return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
			}
			case "date": {
				if (macro.argument !== undefined) return whole;
				const date = readCurrentDate();
				return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
			}
			case "random":
				return macro.argument === undefined
					? whole
					: (pickRandom(macro.argument, random) ?? whole);
			case "roll":
				return macro.argument === undefined
					? whole
					: (rollDice(macro.argument, random) ?? whole);
			default:
				return whole;
		}
	});
}

/** 按首次出现顺序返回文本中的非确定性原生宏名。 */
export function detectNonDeterministicMacros(text: string): readonly string[] {
	const names: string[] = [];
	const seen = new Set<string>();
	for (const match of text.matchAll(MACRO_PATTERN)) {
		const { name } = parseMacroBody(match[1] ?? "");
		if (NON_DETERMINISTIC_MACROS[name] !== true || seen.has(name)) continue;
		seen.add(name);
		names.push(name);
	}
	return names;
}
