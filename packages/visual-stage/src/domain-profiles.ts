import {
	assertPlainObject,
	normalizeEntityName,
	rejectUnknownKeys,
} from "@dramaticer/core";
import {
	type CharacterVisualProfile,
	VISUAL_DRESS_STATES,
	VISUAL_LOCKED_FIELDS,
	VISUAL_SLOT_PARTS,
	VISUAL_SLOT_VIEWS,
	type VisualLockedField,
	type VisualSlotGrid,
	emptyVisualSlotGrid,
	isVisualLockedField,
} from "@dramaticer/protocol";

const PROFILE_FIELDS = [
	"character",
	"base",
	"defaultOutfit",
	"outfitPath",
	"negative",
	"seed",
	"backends",
	"locked",
	"lockedFields",
	"slots",
] as const;

const MAX_PROFILE_SEED = Number.MAX_SAFE_INTEGER;

function requireProfileText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function requireTagList(
	value: unknown,
	label: string,
	allowEmpty: boolean,
): string[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是字符串数组`);
	}
	if (!allowEmpty && value.length === 0) {
		throw new Error(`${label} 至少需要一项`);
	}
	return value.map((item, index) =>
		requireProfileText(item, `${label}[${index}]`),
	);
}

function requireOutfitPath(value: unknown, label: string): string[] | null {
	if (value === null) return null;
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`${label} 必须是非空路径数组或 null`);
	}
	return value.map((item, index) =>
		requireProfileText(item, `${label}[${index}]`),
	);
}

function requireSeed(value: unknown, label: string): number | null {
	if (value === null) return null;
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 0 ||
		value > MAX_PROFILE_SEED
	) {
		throw new Error(
			`${label} 必须是 0 到 ${MAX_PROFILE_SEED} 之间的整数或 null`,
		);
	}
	return value;
}

function requireEmptyBackends(
	value: unknown,
	label: string,
): Record<string, never> {
	const object = assertPlainObject(value, label);
	rejectUnknownKeys(object, [], label);
	return {};
}

function requireLockedFields(
	value: unknown,
	label: string,
): VisualLockedField[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是字符串数组`);
	}
	const result: VisualLockedField[] = [];
	const seen = new Set<VisualLockedField>();
	for (const [index, item] of value.entries()) {
		if (!isVisualLockedField(item)) {
			throw new Error(
				`${label}[${index}] 只能是 ${VISUAL_LOCKED_FIELDS.join("、")}`,
			);
		}
		if (!seen.has(item)) {
			seen.add(item);
			result.push(item);
		}
	}
	return result;
}

function requireSlotGrid(value: unknown, label: string): VisualSlotGrid {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, VISUAL_SLOT_PARTS, label);
	const grid = emptyVisualSlotGrid();
	const mutable: Record<string, unknown> = {};
	for (const part of VISUAL_SLOT_PARTS) {
		const rawPart = record[part];
		if (rawPart === undefined) {
			mutable[part] = grid[part];
			continue;
		}
		const partLabel = `${label}.${part}`;
		const partRecord = assertPlainObject(rawPart, partLabel);
		rejectUnknownKeys(partRecord, VISUAL_SLOT_VIEWS, partLabel);
		const partViews: Record<string, unknown> = {};
		for (const view of VISUAL_SLOT_VIEWS) {
			const rawView = partRecord[view];
			if (rawView === undefined) {
				partViews[view] = grid[part][view];
				continue;
			}
			const viewLabel = `${partLabel}.${view}`;
			const viewRecord = assertPlainObject(rawView, viewLabel);
			rejectUnknownKeys(viewRecord, VISUAL_DRESS_STATES, viewLabel);
			const states: Record<string, unknown> = {};
			for (const state of VISUAL_DRESS_STATES) {
				const rawState = viewRecord[state];
				states[state] =
					rawState === undefined
						? []
						: requireTagList(rawState, `${viewLabel}.${state}`, true);
			}
			partViews[view] = states;
		}
		mutable[part] = partViews;
	}
	return mutable as VisualSlotGrid;
}

/** 校验视觉档案的字段形状；历史记录未带 `lockedFields` 时补为 `[]`。 */
export function assertCharacterVisualProfile(
	value: unknown,
	label = "视觉档案",
): CharacterVisualProfile {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, PROFILE_FIELDS, label);
	const character = requireProfileText(record.character, `${label}.character`);
	const base = requireTagList(record.base, `${label}.base`, false);
	const defaultOutfit = requireProfileText(
		record.defaultOutfit,
		`${label}.defaultOutfit`,
	);
	const outfitPath =
		record.outfitPath === undefined
			? null
			: requireOutfitPath(record.outfitPath, `${label}.outfitPath`);
	const negative =
		record.negative === undefined
			? []
			: requireTagList(record.negative, `${label}.negative`, true);
	const seed =
		record.seed === undefined
			? null
			: requireSeed(record.seed, `${label}.seed`);
	const backends =
		record.backends === undefined
			? {}
			: requireEmptyBackends(record.backends, `${label}.backends`);
	const locked = record.locked ?? false;
	if (typeof locked !== "boolean") {
		throw new Error(`${label}.locked 必须是布尔值`);
	}
	const lockedFields = requireLockedFields(
		record.lockedFields,
		`${label}.lockedFields`,
	);
	const slots =
		record.slots === undefined
			? emptyVisualSlotGrid()
			: requireSlotGrid(record.slots, `${label}.slots`);
	return {
		character,
		base,
		defaultOutfit,
		outfitPath,
		negative,
		seed,
		backends,
		locked,
		lockedFields,
		slots,
	};
}

/** 同一批档案里的人物不能重复；比较时忽略大小写与标点。 */
export function assertUniqueVisualProfiles(
	profiles: readonly CharacterVisualProfile[],
	label = "视觉档案",
): void {
	const seen = new Map<string, number>();
	profiles.forEach((profile, index) => {
		const key = normalizeEntityName(profile.character);
		const first = seen.get(key);
		if (first !== undefined) {
			throw new Error(
				`${label}[${index}].character 与第 ${first} 条重复：${profile.character}`,
			);
		}
		seen.set(key, index);
	});
}

/**
 * 计算档案实际生效的锁定字段集合：
 * - `locked: true` 等价于全部 7 个字段锁定；
 * - 否则取 `lockedFields`（去重保持顺序）。
 */
export function resolveEffectiveLockedFields(
	profile: Pick<CharacterVisualProfile, "locked" | "lockedFields">,
): VisualLockedField[] {
	if (profile.locked) return [...VISUAL_LOCKED_FIELDS];
	return requireLockedFields(profile.lockedFields, "lockedFields");
}

const HAIR_RE =
	/(\bhair\b|\bbangs\b|\btwins?tails?\b|\bponytail\b|\bbraid(?:s|ed)?\b|\bahoge\b|\bsideburns\b|\bbun\b|头发|发型|发色|刘海|马尾|双马尾|麻花辫|黑长直|长直|长发|短发|卷发|直发|碎发|银发|黑发|金发|白发|红发|蓝发|紫发|粉发|棕发|茶发|绿发|灰发|褐发|呆毛)/i;
const EYES_RE =
	/(\beyes?\b|\bpupils?\b|\bheterochromia\b|\biris\b|瞳色|眼型|双眼|眼眸|瞳孔|异色瞳|银瞳|红瞳|蓝瞳|金瞳|紫瞳|绿瞳|灰瞳|黑瞳|褐瞳|棕瞳|凤眼|杏眼)/i;
const SKIN_RE =
	/(\bskin\b|\btan(?:ned)?\b|\bpale\b|\bfair\b|\bfreckles\b|\bcomplexion\b|肤色|肌肤|白皙|小麦色|冷白皮|雀斑|苍白|黝黑)/i;
const FACE_RE =
	/(\bface\b|\bfacial\b|\blips?\b|\bcheek(?:s|bones?)?\b|\bchin\b|\bjaw(?:line)?\b|\bnose\b|\bforehead\b|\bbrows?\b|\beyebrows?\b|\beyelashes\b|\bear(?:s|lobes?)?\b|\bdimples?\b|\bfangs\b|\b(?:scar|wound|mark|bruise)(?:s)?\s+(?:on|across|over|near)\s+(?:the\s+)?(?:face|cheek|jaw|brow|forehead|nose|chin|lip|ear)\b|\b(?:face|cheek|jaw|brow|forehead|nose|chin|lip|ear)\s+scar(?:s)?\b|脸型|五官|面容|面部|瓜子脸|鹅蛋脸|圆脸|方脸|脸颊|面颊|左颊|右颊|颊|颧骨|下巴|下颌|鼻梁|鼻尖|鼻翼|嘴唇|唇色|眉眼|眉毛|睫毛|酒窝|额头|耳朵|耳垂|尖耳|精灵耳|面疤|脸疤|泪痣)/i;
const BODY_RE =
	/(\btall\b|\bshort\b|\bslender\b|\bpetite\b|\bmuscular\b|\bathletic\b|\bcurvy\b|\bflat chest\b|\bbreasts\b|\bbuild\b|\bfigure\b|\bheight\b|\bphysique\b|身材|体型|身高|高挑|娇小|纤细|修长|壮硕|瘦削|丰满|肌肉)/i;
const OUTFIT_RE =
	/(\bdress\b|\bcoat\b|\bcloak\b|\bjacket\b|\bshirt\b|\bskirt\b|\buniform\b|\bkimono\b|\brobe\b|\bsuit\b|\barmor\b|\barmour\b|\bboots\b|\bshoes\b|\bgloves\b|\bscarf\b|\bhat\b|\bribbon\b|\bpants\b|\btrousers\b|\bhoodie\b|\bvest\b|\bcollar\b|\bstockings\b|\btights\b|\bgown\b|\btunic\b|\bapron\b|\bsleeves?\b|\bsleeveless\b|\bcuffs?\b|\bhem\b|\boutfit\b|\battire\b|\bclothing\b|\bclothes\b|\bblazer\b|\bcape\b|\bovercoat\b|\bsweater\b|\bcardigan\b|\bblouse\b|\bshorts\b|\bbelt\b|\bsocks?\b|\b(?:torn|ripped|shredded|tattered|bloodied|stained).*(?:sleeve|shirt|coat|dress|cloak|robe|skirt|uniform|outfit|attire|garment|clothes|clothing|blazer|jacket|pants|trousers|vest|cape)\b|裙|衣|服|衫|袍|甲|盔甲|斗篷|外套|大衣|衬衫|风衣|校服|制服|靴|鞋|手套|围巾|帽|裤|领结|袜|披风|羽织|襦裙|袖|领口|裙摆|裤腿|腰带|披肩|背心|毛衣|套装|着装|装束|服饰)/i;

/** 将单条自由标签归纳到视觉 DNA 字段；未命中明确类别时返回 null。 */
export function classifyVisualTagField(
	tag: string,
): Exclude<VisualLockedField, "seed"> | null {
	const text = tag.trim();
	if (text.length === 0) return null;
	if (HAIR_RE.test(text)) return "hair";
	if (EYES_RE.test(text)) return "eyes";
	if (SKIN_RE.test(text)) return "skin";
	if (FACE_RE.test(text)) return "face";
	if (BODY_RE.test(text)) return "body";
	if (OUTFIT_RE.test(text)) return "outfit";
	return null;
}

function dedupeTags(tags: readonly string[]): string[] {
	const result: string[] = [];
	const seen = new Set<string>();
	for (const raw of tags) {
		const trimmed = raw.trim();
		if (trimmed.length === 0 || seen.has(trimmed)) continue;
		seen.add(trimmed);
		result.push(trimmed);
	}
	return result;
}

/**
 * 按锁定字段合并视觉档案（用于后台提取或非玩家来源的更新）：
 * - `existing.locked === true` 时整卡保持不变；
 * - 否则对 `lockedFields` 中的字段：保留旧档案对应的 `base` 标签、`defaultOutfit`/`outfitPath`/`slots.*.clothed` 和 `seed`，不写入被锁字段的新值。
 */
export function mergeVisualProfileRespectingLocks(
	existing: CharacterVisualProfile,
	incoming: CharacterVisualProfile,
): CharacterVisualProfile {
	if (existing.locked) return existing;
	const locks = new Set(resolveEffectiveLockedFields(existing));
	if (locks.size === 0) {
		return {
			...incoming,
			locked: existing.locked,
			lockedFields: [...(existing.lockedFields ?? [])],
		};
	}

	const preservedBase = existing.base.filter((tag) => {
		const field = classifyVisualTagField(tag);
		return field !== null && locks.has(field);
	});
	const incomingBase = incoming.base.filter((tag) => {
		const field = classifyVisualTagField(tag);
		return field === null || !locks.has(field);
	});
	const mergedBase = dedupeTags([...preservedBase, ...incomingBase]);

	const nextDefaultOutfit = locks.has("outfit")
		? existing.defaultOutfit
		: incoming.defaultOutfit;
	const nextOutfitPath = locks.has("outfit")
		? existing.outfitPath
		: incoming.outfitPath;
	const nextSeed = locks.has("seed") ? existing.seed : incoming.seed;

	const filterLockedSlotTags = (tags: readonly string[]): string[] =>
		tags.filter((tag) => {
			const field = classifyVisualTagField(tag);
			return field !== null && locks.has(field);
		});
	const filterUnlockedSlotTags = (tags: readonly string[]): string[] =>
		tags.filter((tag) => {
			const field = classifyVisualTagField(tag);
			return field === null || !locks.has(field);
		});

	const mergeSlotCell = (
		prev: readonly string[],
		next: readonly string[],
		dress: "clothed" | "bare",
	): string[] => {
		if (dress === "clothed" && locks.has("outfit")) {
			return [...prev];
		}
		return dedupeTags([
			...filterLockedSlotTags(prev),
			...filterUnlockedSlotTags(next),
		]);
	};

	const mergedSlots: VisualSlotGrid = {
		face: {
			front: {
				clothed: mergeSlotCell(
					existing.slots.face.front.clothed,
					incoming.slots.face.front.clothed,
					"clothed",
				),
				bare: mergeSlotCell(
					existing.slots.face.front.bare,
					incoming.slots.face.front.bare,
					"bare",
				),
			},
			back: {
				clothed: mergeSlotCell(
					existing.slots.face.back.clothed,
					incoming.slots.face.back.clothed,
					"clothed",
				),
				bare: mergeSlotCell(
					existing.slots.face.back.bare,
					incoming.slots.face.back.bare,
					"bare",
				),
			},
		},
		upper: {
			front: {
				clothed: mergeSlotCell(
					existing.slots.upper.front.clothed,
					incoming.slots.upper.front.clothed,
					"clothed",
				),
				bare: mergeSlotCell(
					existing.slots.upper.front.bare,
					incoming.slots.upper.front.bare,
					"bare",
				),
			},
			back: {
				clothed: mergeSlotCell(
					existing.slots.upper.back.clothed,
					incoming.slots.upper.back.clothed,
					"clothed",
				),
				bare: mergeSlotCell(
					existing.slots.upper.back.bare,
					incoming.slots.upper.back.bare,
					"bare",
				),
			},
		},
		full: {
			front: {
				clothed: mergeSlotCell(
					existing.slots.full.front.clothed,
					incoming.slots.full.front.clothed,
					"clothed",
				),
				bare: mergeSlotCell(
					existing.slots.full.front.bare,
					incoming.slots.full.front.bare,
					"bare",
				),
			},
			back: {
				clothed: mergeSlotCell(
					existing.slots.full.back.clothed,
					incoming.slots.full.back.clothed,
					"clothed",
				),
				bare: mergeSlotCell(
					existing.slots.full.back.bare,
					incoming.slots.full.back.bare,
					"bare",
				),
			},
		},
	};

	return {
		character: existing.character,
		base: mergedBase.length > 0 ? mergedBase : [...existing.base],
		defaultOutfit: nextDefaultOutfit,
		outfitPath: nextOutfitPath,
		negative: dedupeTags([...existing.negative, ...incoming.negative]),
		seed: nextSeed,
		backends: {},
		locked: existing.locked,
		lockedFields: [...(existing.lockedFields ?? [])],
		slots: mergedSlots,
	};
}
