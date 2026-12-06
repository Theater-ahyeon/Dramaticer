((global) => {
	if (typeof global.z === "object" && global.z !== null) {
		if (typeof global.Zod === "undefined") {
			global.Zod = global.z;
		}
		return;
	}

	function clonePlain(value) {
		if (value === null || typeof value !== "object") return value;
		if (value instanceof Date) return new Date(value.getTime());
		if (Array.isArray(value)) return value.map(clonePlain);
		const out = {};
		for (const key of Object.keys(value)) {
			out[key] = clonePlain(value[key]);
		}
		return out;
	}

	function isPlainObject(value) {
		return value !== null && typeof value === "object" && !Array.isArray(value);
	}

	class ZodError extends Error {
		constructor(issues) {
			const list = Array.isArray(issues) ? issues : [];
			const summary = list
				.map((issue) => {
					const path =
						Array.isArray(issue.path) && issue.path.length > 0
							? `${issue.path.join(".")}: `
							: "";
					return `${path}${issue.message}`;
				})
				.join("; ");
			super(summary || "Schema validation failed");
			this.name = "ZodError";
			this.issues = list;
			this.errors = list;
		}

		format() {
			const root = { _errors: [] };
			for (const issue of this.issues) {
				let cursor = root;
				for (const segment of issue.path || []) {
					const key = String(segment);
					if (!cursor[key]) cursor[key] = { _errors: [] };
					cursor = cursor[key];
				}
				cursor._errors.push(issue.message);
			}
			return root;
		}

		flatten() {
			const formErrors = [];
			const fieldErrors = {};
			for (const issue of this.issues) {
				if (!issue.path || issue.path.length === 0) {
					formErrors.push(issue.message);
				} else {
					const key = String(issue.path[0]);
					if (!fieldErrors[key]) fieldErrors[key] = [];
					fieldErrors[key].push(issue.message);
				}
			}
			return { formErrors, fieldErrors };
		}
	}

	function ok(data) {
		return { success: true, data };
	}

	function fail(path, message, code = "custom") {
		return {
			success: false,
			issues: [{ code, path: [...path], message }],
		};
	}

	function failIssues(issues) {
		return { success: false, issues };
	}

	function extractMessage(msg, fallback) {
		if (typeof msg === "string" && msg.length > 0) return msg;
		if (isPlainObject(msg) && typeof msg.message === "string") {
			return msg.message;
		}
		return fallback;
	}

	class ZodType {
		constructor(typeName, runFn, extra) {
			const shortType = String(typeName || "custom")
				.replace(/^Zod/, "")
				.toLowerCase();
			this._typeName = typeName;
			this._run = runFn;
			this._def = { typeName, type: shortType, ...(extra || {}) };
			this.def = this._def;
			this._zod = { def: this._def };
			this.type = shortType;
			this.description = undefined;
		}

		_parse(input, path) {
			return this._run(input, path);
		}

		safeParse(input) {
			const res = this._parse(input, []);
			if (res.success) return { success: true, data: res.data };
			return { success: false, error: new ZodError(res.issues) };
		}

		parse(input) {
			const res = this.safeParse(input);
			if (!res.success) throw res.error;
			return res.data;
		}

		async safeParseAsync(input) {
			return this.safeParse(input);
		}

		async parseAsync(input) {
			return this.parse(input);
		}

		optional() {
			const schema = new ZodType(
				"ZodOptional",
				(input, path) =>
					input === undefined ? ok(undefined) : this._parse(input, path),
				{ innerType: this },
			);
			schema.unwrap = () => this;
			return schema;
		}

		nullable() {
			const schema = new ZodType(
				"ZodNullable",
				(input, path) => (input === null ? ok(null) : this._parse(input, path)),
				{ innerType: this },
			);
			schema.unwrap = () => this;
			return schema;
		}

		nullish() {
			return this.optional().nullable();
		}

		default(defaultValue) {
			const schema = new ZodType(
				"ZodDefault",
				(input, path) => {
					if (input === undefined) {
						const val =
							typeof defaultValue === "function"
								? defaultValue()
								: clonePlain(defaultValue);
						return ok(val);
					}
					return this._parse(input, path);
				},
				{ innerType: this, defaultValue },
			);
			schema.unwrap = () => this;
			schema.removeDefault = () => this;
			return schema;
		}

		prefault(defaultValue) {
			const schema = new ZodType(
				"ZodPrefault",
				(input, path) => {
					const target =
						input === undefined
							? typeof defaultValue === "function"
								? defaultValue()
								: clonePlain(defaultValue)
							: input;
					return this._parse(target, path);
				},
				{ innerType: this, defaultValue },
			);
			schema.unwrap = () => this;
			return schema;
		}

		catch(catchValue) {
			const schema = new ZodType(
				"ZodCatch",
				(input, path) => {
					const res = this._parse(input, path);
					if (res.success) return res;
					const val =
						typeof catchValue === "function"
							? catchValue({ error: new ZodError(res.issues), input })
							: clonePlain(catchValue);
					return ok(val);
				},
				{ innerType: this },
			);
			schema.unwrap = () => this;
			schema.removeCatch = () => this;
			return schema;
		}

		readonly() {
			const schema = new ZodType(
				"ZodReadonly",
				(input, path) => {
					const res = this._parse(input, path);
					if (!res.success) return res;
					if (res.data !== null && typeof res.data === "object") {
						return ok(Object.freeze(res.data));
					}
					return res;
				},
				{ innerType: this },
			);
			schema.unwrap = () => this;
			return schema;
		}

		describe(text) {
			const nextDef = { ...this._def, description: text };
			const next = Object.assign(
				Object.create(Object.getPrototypeOf(this)),
				this,
				{
					_def: nextDef,
					def: nextDef,
					_zod: { def: nextDef },
					description: text,
				},
			);
			return next;
		}

		meta(metadata) {
			const nextDef = { ...this._def, meta: metadata };
			const next = Object.assign(
				Object.create(Object.getPrototypeOf(this)),
				this,
				{
					_def: nextDef,
					def: nextDef,
					_zod: { def: nextDef },
					description: this.description,
				},
			);
			return next;
		}

		brand() {
			return this;
		}

		transform(fn) {
			return new ZodType(
				"ZodEffects",
				(input, path) => {
					const res = this._parse(input, path);
					if (!res.success) return res;
					const issues = [];
					const ctx = {
						path: [...path],
						addIssue(issue) {
							issues.push({
								code: issue.code || "custom",
								path: [...path, ...(issue.path || [])],
								message: issue.message || "Transform failed",
							});
						},
					};
					try {
						const out = fn(res.data, ctx);
						if (issues.length > 0) return failIssues(issues);
						return ok(out);
					} catch (error) {
						return fail(path, error?.message ? error.message : String(error));
					}
				},
				{ schema: this },
			);
		}

		refine(check, messageOrOptions) {
			return new ZodType(
				"ZodEffects",
				(input, path) => {
					const res = this._parse(input, path);
					if (!res.success) return res;
					let passed = false;
					try {
						passed = Boolean(check(res.data));
					} catch (error) {
						return fail(path, error?.message ? error.message : String(error));
					}
					if (passed) return res;
					const extraPath =
						isPlainObject(messageOrOptions) &&
						Array.isArray(messageOrOptions.path)
							? messageOrOptions.path
							: [];
					return fail(
						[...path, ...extraPath],
						extractMessage(messageOrOptions, "Invalid input"),
					);
				},
				{ schema: this },
			);
		}

		superRefine(fn) {
			return new ZodType(
				"ZodEffects",
				(input, path) => {
					const res = this._parse(input, path);
					if (!res.success) return res;
					const issues = [];
					const ctx = {
						path: [...path],
						addIssue(issue) {
							issues.push({
								code: issue.code || "custom",
								path: [...path, ...(issue.path || [])],
								message: issue.message || "Invalid input",
							});
						},
					};
					fn(res.data, ctx);
					return issues.length > 0 ? failIssues(issues) : res;
				},
				{ schema: this },
			);
		}

		pipe(target) {
			return new ZodType(
				"ZodPipeline",
				(input, path) => {
					const first = this._parse(input, path);
					if (!first.success) return first;
					return target._parse(first.data, path);
				},
				{ in: this, out: target },
			);
		}

		or(other) {
			return zUnion([this, other]);
		}

		and(other) {
			return zIntersection(this, other);
		}

		array() {
			return zArray(this);
		}
	}

	function createStringSchema(checks = [], coerce = false) {
		const schema = new ZodType(
			"ZodString",
			(input, path) => {
				let val = input;
				if (coerce) {
					val = String(input);
				}
				if (typeof val !== "string") {
					return fail(
						path,
						`Expected string, received ${val === null ? "null" : typeof val}`,
						"invalid_type",
					);
				}
				for (const check of checks) {
					if (check.kind === "transform") {
						val = check.fn(val);
					} else if (!check.fn(val)) {
						return fail(path, check.message, check.code || "invalid_string");
					}
				}
				return ok(val);
			},
			{ checks: [...checks], coerce },
		);

		const addCheck = (entry) => createStringSchema([...checks, entry], coerce);
		schema.min = (n, msg) =>
			addCheck({
				code: "too_small",
				fn: (v) => v.length >= n,
				message: extractMessage(
					msg,
					`String must contain at least ${n} character(s)`,
				),
			});
		schema.max = (n, msg) =>
			addCheck({
				code: "too_big",
				fn: (v) => v.length <= n,
				message: extractMessage(
					msg,
					`String must contain at most ${n} character(s)`,
				),
			});
		schema.length = (n, msg) =>
			addCheck({
				fn: (v) => v.length === n,
				message: extractMessage(
					msg,
					`String must contain exactly ${n} character(s)`,
				),
			});
		schema.nonempty = (msg) => schema.min(1, msg);
		schema.regex = (re, msg) =>
			addCheck({
				fn: (v) => {
					re.lastIndex = 0;
					return re.test(v);
				},
				message: extractMessage(msg, "Invalid string format"),
			});
		schema.email = (msg) =>
			schema.regex(
				/^[^\s@]+@[^\s@]+\.[^\s@]+$/,
				extractMessage(msg, "Invalid email"),
			);
		schema.url = (msg) =>
			addCheck({
				fn: (v) => {
					try {
						new URL(v);
						return true;
					} catch {
						return false;
					}
				},
				message: extractMessage(msg, "Invalid url"),
			});
		schema.uuid = (msg) =>
			schema.regex(
				/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
				extractMessage(msg, "Invalid uuid"),
			);
		schema.startsWith = (prefix, msg) =>
			addCheck({
				fn: (v) => v.startsWith(prefix),
				message: extractMessage(
					msg,
					`Invalid input: must start with "${prefix}"`,
				),
			});
		schema.endsWith = (suffix, msg) =>
			addCheck({
				fn: (v) => v.endsWith(suffix),
				message: extractMessage(
					msg,
					`Invalid input: must end with "${suffix}"`,
				),
			});
		schema.includes = (sub, msg) =>
			addCheck({
				fn: (v) => v.includes(sub),
				message: extractMessage(msg, `Invalid input: must include "${sub}"`),
			});
		schema.trim = () => addCheck({ kind: "transform", fn: (v) => v.trim() });
		schema.toLowerCase = () =>
			addCheck({ kind: "transform", fn: (v) => v.toLowerCase() });
		schema.toUpperCase = () =>
			addCheck({ kind: "transform", fn: (v) => v.toUpperCase() });
		return schema;
	}

	function createNumberSchema(checks = [], coerce = false) {
		const schema = new ZodType(
			"ZodNumber",
			(input, path) => {
				let val = input;
				if (coerce) {
					val = Number(input);
				}
				if (typeof val !== "number" || Number.isNaN(val)) {
					return fail(
						path,
						`Expected number, received ${val === null ? "null" : typeof val}`,
						"invalid_type",
					);
				}
				for (const check of checks) {
					if (!check.fn(val)) {
						return fail(path, check.message, check.code || "custom");
					}
				}
				return ok(val);
			},
			{ checks: [...checks], coerce },
		);

		const addCheck = (entry) => createNumberSchema([...checks, entry], coerce);
		schema.min = (n, msg) =>
			addCheck({
				code: "too_small",
				fn: (v) => v >= n,
				message: extractMessage(
					msg,
					`Number must be greater than or equal to ${n}`,
				),
			});
		schema.gte = schema.min;
		schema.gt = (n, msg) =>
			addCheck({
				code: "too_small",
				fn: (v) => v > n,
				message: extractMessage(msg, `Number must be greater than ${n}`),
			});
		schema.max = (n, msg) =>
			addCheck({
				code: "too_big",
				fn: (v) => v <= n,
				message: extractMessage(
					msg,
					`Number must be less than or equal to ${n}`,
				),
			});
		schema.lte = schema.max;
		schema.lt = (n, msg) =>
			addCheck({
				code: "too_big",
				fn: (v) => v < n,
				message: extractMessage(msg, `Number must be less than ${n}`),
			});
		schema.int = (msg) =>
			addCheck({
				fn: (v) => Number.isInteger(v),
				message: extractMessage(msg, "Expected integer, received float"),
			});
		schema.positive = (msg) => schema.gt(0, msg);
		schema.nonnegative = (msg) => schema.gte(0, msg);
		schema.negative = (msg) => schema.lt(0, msg);
		schema.nonpositive = (msg) => schema.lte(0, msg);
		schema.finite = (msg) =>
			addCheck({
				fn: (v) => Number.isFinite(v),
				message: extractMessage(msg, "Number must be finite"),
			});
		schema.safe = (msg) =>
			addCheck({
				fn: (v) => Number.isSafeInteger(v),
				message: extractMessage(msg, "Number must be a safe integer"),
			});
		schema.multipleOf = (step, msg) =>
			addCheck({
				fn: (v) => step !== 0 && Math.abs(v % step) < 1e-9,
				message: extractMessage(msg, `Number must be a multiple of ${step}`),
			});
		return schema;
	}

	function zBoolean(coerce = false) {
		return new ZodType("ZodBoolean", (input, path) => {
			const val = coerce ? Boolean(input) : input;
			if (typeof val !== "boolean") {
				return fail(
					path,
					`Expected boolean, received ${val === null ? "null" : typeof val}`,
					"invalid_type",
				);
			}
			return ok(val);
		});
	}

	function zBigInt(coerce = false) {
		return new ZodType("ZodBigInt", (input, path) => {
			let val = input;
			if (coerce) {
				try {
					val = BigInt(input);
				} catch {
					return fail(path, "Expected bigint", "invalid_type");
				}
			}
			if (typeof val !== "bigint") {
				return fail(
					path,
					`Expected bigint, received ${typeof val}`,
					"invalid_type",
				);
			}
			return ok(val);
		});
	}

	function zDate(coerce = false) {
		return new ZodType("ZodDate", (input, path) => {
			const val = coerce && !(input instanceof Date) ? new Date(input) : input;
			if (!(val instanceof Date) || Number.isNaN(val.getTime())) {
				return fail(path, "Invalid date", "invalid_date");
			}
			return ok(val);
		});
	}

	function zLiteral(expected) {
		const values = Array.isArray(expected) ? expected : [expected];
		return new ZodType(
			"ZodLiteral",
			(input, path) => {
				for (const item of values) {
					if (Object.is(input, item)) return ok(input);
				}
				return fail(
					path,
					`Invalid literal value, expected ${values.map((v) => JSON.stringify(v)).join(" | ")}`,
					"invalid_literal",
				);
			},
			{ value: values[0], values: [...values] },
		);
	}

	function zEnum(values) {
		const options = Array.isArray(values) ? [...values] : [];
		const enumMap = Object.create(null);
		for (const v of options) enumMap[v] = v;
		const schema = new ZodType(
			"ZodEnum",
			(input, path) => {
				if (typeof input === "string" && options.includes(input)) {
					return ok(input);
				}
				return fail(
					path,
					`Invalid enum value. Expected ${options.map((v) => JSON.stringify(v)).join(" | ")}`,
					"invalid_enum_value",
				);
			},
			{ values: options },
		);
		schema.options = options;
		schema.enum = enumMap;
		schema.Values = enumMap;
		schema.extract = (subset) =>
			zEnum(options.filter((v) => subset.includes(v)));
		schema.exclude = (subset) =>
			zEnum(options.filter((v) => !subset.includes(v)));
		return schema;
	}

	function zNativeEnum(enumObj) {
		const validValues = Object.keys(enumObj)
			.filter((k) => typeof enumObj[enumObj[k]] !== "number")
			.map((k) => enumObj[k]);
		const schema = new ZodType(
			"ZodNativeEnum",
			(input, path) => {
				if (validValues.includes(input)) return ok(input);
				return fail(path, "Invalid enum value", "invalid_enum_value");
			},
			{ values: enumObj },
		);
		schema.enum = enumObj;
		return schema;
	}

	function zArray(element, checks = []) {
		const schema = new ZodType(
			"ZodArray",
			(input, path) => {
				if (!Array.isArray(input)) {
					return fail(
						path,
						`Expected array, received ${input === null ? "null" : typeof input}`,
						"invalid_type",
					);
				}
				for (const check of checks) {
					if (!check.fn(input)) {
						return fail(path, check.message, check.code || "custom");
					}
				}
				const out = [];
				const issues = [];
				for (let i = 0; i < input.length; i += 1) {
					const itemRes = element._parse(input[i], [...path, i]);
					if (itemRes.success) out.push(itemRes.data);
					else issues.push(...itemRes.issues);
				}
				return issues.length > 0 ? failIssues(issues) : ok(out);
			},
			{ type: element },
		);
		schema.element = element;
		const addCheck = (entry) => zArray(element, [...checks, entry]);
		schema.min = (n, msg) =>
			addCheck({
				code: "too_small",
				fn: (arr) => arr.length >= n,
				message: extractMessage(
					msg,
					`Array must contain at least ${n} element(s)`,
				),
			});
		schema.max = (n, msg) =>
			addCheck({
				code: "too_big",
				fn: (arr) => arr.length <= n,
				message: extractMessage(
					msg,
					`Array must contain at most ${n} element(s)`,
				),
			});
		schema.length = (n, msg) =>
			addCheck({
				fn: (arr) => arr.length === n,
				message: extractMessage(
					msg,
					`Array must contain exactly ${n} element(s)`,
				),
			});
		schema.nonempty = (msg) => schema.min(1, msg);
		return schema;
	}

	function createObjectSchema(shape, options = {}) {
		const unknownKeys = options.unknownKeys || "strip";
		const catchallSchema = options.catchall || null;
		const keys = Object.keys(shape);
		const keySet = new Set(keys);

		const schema = new ZodType(
			"ZodObject",
			(input, path) => {
				if (!isPlainObject(input)) {
					return fail(
						path,
						`Expected object, received ${input === null ? "null" : Array.isArray(input) ? "array" : typeof input}`,
						"invalid_type",
					);
				}
				const out = {};
				const issues = [];
				for (const key of keys) {
					const fieldSchema = shape[key];
					const hasProp = Object.prototype.hasOwnProperty.call(input, key);
					const fieldRes = fieldSchema._parse(
						hasProp ? input[key] : undefined,
						[...path, key],
					);
					if (fieldRes.success) {
						if (fieldRes.data !== undefined || hasProp) {
							out[key] = fieldRes.data;
						}
					} else {
						issues.push(...fieldRes.issues);
					}
				}
				const extraKeys = Object.keys(input).filter((k) => !keySet.has(k));
				if (extraKeys.length > 0) {
					if (catchallSchema !== null) {
						for (const key of extraKeys) {
							const extraRes = catchallSchema._parse(input[key], [
								...path,
								key,
							]);
							if (extraRes.success) out[key] = extraRes.data;
							else issues.push(...extraRes.issues);
						}
					} else if (unknownKeys === "strict") {
						issues.push({
							code: "unrecognized_keys",
							path: [...path],
							message: `Unrecognized key(s) in object: ${extraKeys.join(", ")}`,
						});
					} else if (unknownKeys === "passthrough") {
						for (const key of extraKeys) {
							out[key] = input[key];
						}
					}
				}
				return issues.length > 0 ? failIssues(issues) : ok(out);
			},
			{ shape, unknownKeys, catchall: catchallSchema },
		);

		schema.shape = shape;
		schema.extend = (augmentation) =>
			createObjectSchema({ ...shape, ...augmentation }, options);
		schema.safeExtend = schema.extend;
		schema.merge = (other) =>
			createObjectSchema({ ...shape, ...(other.shape || {}) }, options);
		schema.pick = (mask) => {
			const picked = {};
			for (const k of keys) {
				if (mask[k]) picked[k] = shape[k];
			}
			return createObjectSchema(picked, options);
		};
		schema.omit = (mask) => {
			const kept = {};
			for (const k of keys) {
				if (!mask[k]) kept[k] = shape[k];
			}
			return createObjectSchema(kept, options);
		};
		schema.partial = (mask) => {
			const next = {};
			for (const k of keys) {
				next[k] = !mask || mask[k] ? shape[k].optional() : shape[k];
			}
			return createObjectSchema(next, options);
		};
		schema.deepPartial = () => {
			const next = {};
			for (const k of keys) {
				const child = shape[k];
				next[k] =
					typeof child.deepPartial === "function"
						? child.deepPartial().optional()
						: child.optional();
			}
			return createObjectSchema(next, options);
		};
		schema.required = (mask) => {
			const next = {};
			for (const k of keys) {
				const child = shape[k];
				const shouldUnwrap = !mask || mask[k];
				next[k] =
					shouldUnwrap &&
					child._typeName === "ZodOptional" &&
					child._def.innerType
						? child._def.innerType
						: child;
			}
			return createObjectSchema(next, options);
		};
		schema.passthrough = () =>
			createObjectSchema(shape, { ...options, unknownKeys: "passthrough" });
		schema.loose = schema.passthrough;
		schema.strict = () =>
			createObjectSchema(shape, { ...options, unknownKeys: "strict" });
		schema.strip = () =>
			createObjectSchema(shape, { ...options, unknownKeys: "strip" });
		schema.catchall = (extraSchema) =>
			createObjectSchema(shape, { ...options, catchall: extraSchema });
		schema.keyof = () => zEnum(keys);
		return schema;
	}

	function zRecord(first, second) {
		const keySchema = second !== undefined ? first : createStringSchema();
		const valueSchema = second !== undefined ? second : first;
		return new ZodType(
			"ZodRecord",
			(input, path) => {
				if (!isPlainObject(input)) {
					return fail(path, "Expected object", "invalid_type");
				}
				const out = {};
				const issues = [];
				for (const key of Object.keys(input)) {
					const kRes = keySchema._parse(key, [...path, key]);
					if (!kRes.success) issues.push(...kRes.issues);
					const vRes = valueSchema._parse(input[key], [...path, key]);
					if (vRes.success) out[kRes.success ? kRes.data : key] = vRes.data;
					else issues.push(...vRes.issues);
				}
				return issues.length > 0 ? failIssues(issues) : ok(out);
			},
			{ keyType: keySchema, valueType: valueSchema },
		);
	}

	function zTuple(items, restSchema = null) {
		const schema = new ZodType(
			"ZodTuple",
			(input, path) => {
				if (!Array.isArray(input)) {
					return fail(path, "Expected array", "invalid_type");
				}
				if (input.length < items.length) {
					return fail(
						path,
						`Array must contain at least ${items.length} element(s)`,
						"too_small",
					);
				}
				if (restSchema === null && input.length > items.length) {
					return fail(
						path,
						`Array must contain at most ${items.length} element(s)`,
						"too_big",
					);
				}
				const out = [];
				const issues = [];
				for (let i = 0; i < input.length; i += 1) {
					const target = i < items.length ? items[i] : restSchema;
					const res = target._parse(input[i], [...path, i]);
					if (res.success) out.push(res.data);
					else issues.push(...res.issues);
				}
				return issues.length > 0 ? failIssues(issues) : ok(out);
			},
			{ items, rest: restSchema },
		);
		schema.rest = (r) => zTuple(items, r);
		return schema;
	}

	function zUnion(options) {
		return new ZodType(
			"ZodUnion",
			(input, path) => {
				const allIssues = [];
				for (const option of options) {
					const res = option._parse(input, path);
					if (res.success) return res;
					allIssues.push(...res.issues);
				}
				return fail(
					path,
					allIssues[0]?.message || "Invalid union input",
					"invalid_union",
				);
			},
			{ options },
		);
	}

	function zDiscriminatedUnion(discriminator, options) {
		return new ZodType(
			"ZodDiscriminatedUnion",
			(input, path) => {
				if (!isPlainObject(input)) {
					return fail(path, "Expected object", "invalid_type");
				}
				const discVal = input[discriminator];
				for (const option of options) {
					const field = option.shape?.[discriminator];
					if (field?._parse(discVal, [...path, discriminator]).success) {
						return option._parse(input, path);
					}
				}
				return fail(
					[...path, discriminator],
					`Invalid discriminator value for "${discriminator}"`,
					"invalid_union_discriminator",
				);
			},
			{ discriminator, options },
		);
	}

	function zIntersection(left, right) {
		return new ZodType(
			"ZodIntersection",
			(input, path) => {
				const lRes = left._parse(input, path);
				const rRes = right._parse(input, path);
				if (!lRes.success || !rRes.success) {
					return failIssues([
						...(lRes.success ? [] : lRes.issues),
						...(rRes.success ? [] : rRes.issues),
					]);
				}
				if (isPlainObject(lRes.data) && isPlainObject(rRes.data)) {
					return ok({ ...lRes.data, ...rRes.data });
				}
				return ok(rRes.data);
			},
			{ left, right },
		);
	}

	function makeZodSubclass(name) {
		class NamedZodType extends ZodType {
			static [Symbol.hasInstance](instance) {
				return instance instanceof ZodType && instance._typeName === name;
			}
		}
		Object.defineProperty(NamedZodType, "name", { value: name });
		return NamedZodType;
	}

	const ZodString = makeZodSubclass("ZodString");
	const ZodNumber = makeZodSubclass("ZodNumber");
	const ZodBoolean = makeZodSubclass("ZodBoolean");
	const ZodBigInt = makeZodSubclass("ZodBigInt");
	const ZodDate = makeZodSubclass("ZodDate");
	const ZodNull = makeZodSubclass("ZodNull");
	const ZodUndefined = makeZodSubclass("ZodUndefined");
	const ZodVoid = makeZodSubclass("ZodVoid");
	const ZodAny = makeZodSubclass("ZodAny");
	const ZodUnknown = makeZodSubclass("ZodUnknown");
	const ZodNever = makeZodSubclass("ZodNever");
	const ZodNaN = makeZodSubclass("ZodNaN");
	const ZodLiteral = makeZodSubclass("ZodLiteral");
	const ZodEnum = makeZodSubclass("ZodEnum");
	const ZodNativeEnum = makeZodSubclass("ZodNativeEnum");
	const ZodArray = makeZodSubclass("ZodArray");
	const ZodObject = makeZodSubclass("ZodObject");
	const ZodRecord = makeZodSubclass("ZodRecord");
	const ZodTuple = makeZodSubclass("ZodTuple");
	const ZodUnion = makeZodSubclass("ZodUnion");
	const ZodDiscriminatedUnion = makeZodSubclass("ZodDiscriminatedUnion");
	const ZodIntersection = makeZodSubclass("ZodIntersection");
	const ZodOptional = makeZodSubclass("ZodOptional");
	const ZodNullable = makeZodSubclass("ZodNullable");
	const ZodDefault = makeZodSubclass("ZodDefault");
	const ZodPrefault = makeZodSubclass("ZodPrefault");
	const ZodEffects = makeZodSubclass("ZodEffects");
	const ZodCatch = makeZodSubclass("ZodCatch");
	const ZodPipeline = makeZodSubclass("ZodPipeline");
	const ZodReadonly = makeZodSubclass("ZodReadonly");
	const ZodCustom = makeZodSubclass("ZodCustom");
	const ZodLazy = makeZodSubclass("ZodLazy");

	const zodCore = {
		ZodError,
		ZodType,
		$ZodType: ZodType,
		ZodString,
		$ZodString: ZodString,
		ZodNumber,
		$ZodNumber: ZodNumber,
		ZodBoolean,
		$ZodBoolean: ZodBoolean,
		ZodBigInt,
		$ZodBigInt: ZodBigInt,
		ZodDate,
		$ZodDate: ZodDate,
		ZodNull,
		$ZodNull: ZodNull,
		ZodUndefined,
		$ZodUndefined: ZodUndefined,
		ZodVoid,
		$ZodVoid: ZodVoid,
		ZodAny,
		$ZodAny: ZodAny,
		ZodUnknown,
		$ZodUnknown: ZodUnknown,
		ZodNever,
		$ZodNever: ZodNever,
		ZodNaN,
		$ZodNaN: ZodNaN,
		ZodLiteral,
		$ZodLiteral: ZodLiteral,
		ZodEnum,
		$ZodEnum: ZodEnum,
		ZodNativeEnum,
		$ZodNativeEnum: ZodNativeEnum,
		ZodArray,
		$ZodArray: ZodArray,
		ZodObject,
		$ZodObject: ZodObject,
		ZodRecord,
		$ZodRecord: ZodRecord,
		ZodTuple,
		$ZodTuple: ZodTuple,
		ZodUnion,
		$ZodUnion: ZodUnion,
		ZodDiscriminatedUnion,
		$ZodDiscriminatedUnion: ZodDiscriminatedUnion,
		ZodIntersection,
		$ZodIntersection: ZodIntersection,
		ZodOptional,
		$ZodOptional: ZodOptional,
		ZodNullable,
		$ZodNullable: ZodNullable,
		ZodDefault,
		$ZodDefault: ZodDefault,
		ZodPrefault,
		$ZodPrefault: ZodPrefault,
		ZodEffects,
		$ZodEffects: ZodEffects,
		ZodCatch,
		$ZodCatch: ZodCatch,
		ZodPipeline,
		$ZodPipe: ZodPipeline,
		ZodReadonly,
		$ZodReadonly: ZodReadonly,
		ZodCustom,
		$ZodCustom: ZodCustom,
		ZodLazy,
		$ZodLazy: ZodLazy,
	};

	const z = {
		__dramaticerShim: true,
		ZodError,
		ZodType,
		ZodString,
		ZodNumber,
		ZodBoolean,
		ZodBigInt,
		ZodDate,
		ZodNull,
		ZodUndefined,
		ZodVoid,
		ZodAny,
		ZodUnknown,
		ZodNever,
		ZodNaN,
		ZodLiteral,
		ZodEnum,
		ZodNativeEnum,
		ZodArray,
		ZodObject,
		ZodRecord,
		ZodTuple,
		ZodUnion,
		ZodDiscriminatedUnion,
		ZodIntersection,
		ZodOptional,
		ZodNullable,
		ZodDefault,
		ZodPrefault,
		ZodEffects,
		ZodCatch,
		ZodPipeline,
		ZodReadonly,
		ZodCustom,
		ZodLazy,
		core: zodCore,
		ZodFirstPartyTypeKind: {
			ZodString: "ZodString",
			ZodNumber: "ZodNumber",
			ZodBoolean: "ZodBoolean",
			ZodBigInt: "ZodBigInt",
			ZodDate: "ZodDate",
			ZodNull: "ZodNull",
			ZodUndefined: "ZodUndefined",
			ZodVoid: "ZodVoid",
			ZodAny: "ZodAny",
			ZodUnknown: "ZodUnknown",
			ZodNever: "ZodNever",
			ZodNaN: "ZodNaN",
			ZodLiteral: "ZodLiteral",
			ZodEnum: "ZodEnum",
			ZodNativeEnum: "ZodNativeEnum",
			ZodArray: "ZodArray",
			ZodObject: "ZodObject",
			ZodRecord: "ZodRecord",
			ZodTuple: "ZodTuple",
			ZodUnion: "ZodUnion",
			ZodDiscriminatedUnion: "ZodDiscriminatedUnion",
			ZodIntersection: "ZodIntersection",
			ZodOptional: "ZodOptional",
			ZodNullable: "ZodNullable",
			ZodDefault: "ZodDefault",
			ZodEffects: "ZodEffects",
			ZodCatch: "ZodCatch",
			ZodPipeline: "ZodPipeline",
			ZodReadonly: "ZodReadonly",
		},
		string: () => createStringSchema([], false),
		number: () => createNumberSchema([], false),
		boolean: () => zBoolean(false),
		bigint: () => zBigInt(false),
		date: () => zDate(false),
		null: () =>
			new ZodType("ZodNull", (v, p) =>
				v === null ? ok(null) : fail(p, "Expected null", "invalid_type"),
			),
		undefined: () =>
			new ZodType("ZodUndefined", (v, p) =>
				v === undefined
					? ok(undefined)
					: fail(p, "Expected undefined", "invalid_type"),
			),
		void: () =>
			new ZodType("ZodVoid", (v, p) =>
				v === undefined
					? ok(undefined)
					: fail(p, "Expected void", "invalid_type"),
			),
		any: () => new ZodType("ZodAny", (v) => ok(v)),
		unknown: () => new ZodType("ZodUnknown", (v) => ok(v)),
		never: () =>
			new ZodType("ZodNever", (_v, p) =>
				fail(p, "Expected never", "invalid_type"),
			),
		nan: () =>
			new ZodType("ZodNaN", (v, p) =>
				typeof v === "number" && Number.isNaN(v)
					? ok(v)
					: fail(p, "Expected NaN", "invalid_type"),
			),
		literal: zLiteral,
		enum: zEnum,
		nativeEnum: zNativeEnum,
		array: zArray,
		object: (shape) => createObjectSchema(shape || {}, {}),
		strictObject: (shape) =>
			createObjectSchema(shape || {}, { unknownKeys: "strict" }),
		looseObject: (shape) =>
			createObjectSchema(shape || {}, { unknownKeys: "passthrough" }),
		record: zRecord,
		tuple: zTuple,
		union: zUnion,
		discriminatedUnion: zDiscriminatedUnion,
		intersection: zIntersection,
		preprocess: (fn, schema) =>
			new ZodType("ZodEffects", (input, path) =>
				schema._parse(fn(input), path),
			),
		custom: (check, msg) =>
			new ZodType("ZodCustom", (input, path) =>
				!check || check(input)
					? ok(input)
					: fail(path, extractMessage(msg, "Invalid input")),
			),
		lazy: (getter) =>
			new ZodType("ZodLazy", (input, path) => getter()._parse(input, path)),
		instanceof: (ctor, msg) =>
			new ZodType("ZodCustom", (input, path) =>
				input instanceof ctor
					? ok(input)
					: fail(
							path,
							extractMessage(
								msg,
								`Input not instance of ${ctor?.name || "class"}`,
							),
						),
			),
		coerce: {
			string: () => createStringSchema([], true),
			number: () => createNumberSchema([], true),
			boolean: () => zBoolean(true),
			bigint: () => zBigInt(true),
			date: () => zDate(true),
		},
	};
	z.z = z;
	z.default = z;

	global.z = z;
	if (typeof global.Zod === "undefined") {
		global.Zod = z;
	}
})(typeof globalThis !== "undefined" ? globalThis : window);
