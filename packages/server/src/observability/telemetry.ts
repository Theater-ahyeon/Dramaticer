import { randomBytes } from "node:crypto";

export type TelemetryLevel = "debug" | "info" | "warn" | "error";
export type SpanStatus = "ok" | "error" | "unset";

export type TelemetryAttributes = Readonly<Record<string, unknown>>;

export interface Span {
	readonly traceId: string;
	readonly spanId: string;
	readonly name: string;
	readonly startTime: number;
	endTime?: number;
	status: SpanStatus;
	attributes: Record<string, unknown>;
	setAttribute(key: string, value: unknown): void;
	end(status?: SpanStatus, attributes?: TelemetryAttributes): void;
}

export interface Telemetry {
	startSpan(name: string, attributes?: TelemetryAttributes): Span;
	recordHttp(input: {
		readonly method: string;
		readonly route: string;
		readonly status: number;
		readonly durationMs: number;
	}): void;
	recordCounter(
		name: string,
		value?: number,
		labels?: Readonly<Record<string, string>>,
	): void;
	setGauge(
		name: string,
		value: number,
		labels?: Readonly<Record<string, string>>,
	): void;
	log(
		level: TelemetryLevel,
		message: string,
		fields?: TelemetryAttributes,
	): void;
	metricsText(): string;
	flush(): Promise<void>;
	close(): Promise<void>;
}

interface MetricSeries {
	readonly type: "counter" | "gauge";
	readonly help: string;
	readonly values: Map<string, number>;
}

interface ExportedSpan {
	readonly traceId: string;
	readonly spanId: string;
	readonly name: string;
	readonly startTime: number;
	readonly endTime: number;
	readonly status: SpanStatus;
	readonly attributes: Readonly<Record<string, unknown>>;
}

const SENSITIVE_KEY =
	/pass(word)?|secret|token|authorization|cookie|credential|api[-_]?key|private[-_]?key/i;
const MAX_SPANS = 5_000;
const MAX_LOGS = 5_000;

function newId(bytes: number): string {
	return randomBytes(bytes).toString("hex");
}

export function redactTelemetryValue(
	value: unknown,
	seen: WeakSet<object> = new WeakSet(),
	depth = 0,
): unknown {
	if (value === null || typeof value !== "object") return value;
	if (depth > 6) return "[truncated]";
	if (seen.has(value)) return "[circular]";
	seen.add(value);
	if (Array.isArray(value)) {
		return value.map((item) => redactTelemetryValue(item, seen, depth + 1));
	}
	const record = value as Record<string, unknown>;
	const output: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(record)) {
		output[key] = SENSITIVE_KEY.test(key)
			? "[redacted]"
			: redactTelemetryValue(item, seen, depth + 1);
	}
	return output;
}

function escapeLabel(value: string): string {
	return value
		.replaceAll("\\", "\\\\")
		.replaceAll("\n", "\\n")
		.replaceAll('"', '\\"');
}

function seriesKey(
	labels: Readonly<Record<string, string>> | undefined,
): string {
	if (labels === undefined) return "";
	return Object.keys(labels)
		.sort()
		.map((key) => `${key}="${escapeLabel(labels[key] ?? "")}"`)
		.join(",");
}

function otlpValue(value: unknown): Record<string, unknown> {
	if (typeof value === "string") return { stringValue: value };
	if (typeof value === "boolean") return { boolValue: value };
	if (typeof value === "number" && Number.isFinite(value)) {
		return Number.isInteger(value)
			? { intValue: String(value) }
			: { doubleValue: value };
	}
	return { stringValue: String(value) };
}

function otlpAttributes(
	attributes: Readonly<Record<string, unknown>>,
): readonly {
	readonly key: string;
	readonly value: Record<string, unknown>;
}[] {
	return Object.entries(attributes).map(([key, value]) => ({
		key,
		value: otlpValue(value),
	}));
}

function sanitizeMetricName(name: string): string {
	return name.replace(/[^A-Za-z0-9_:]/g, "_");
}

function parseSeriesLabels(key: string): Record<string, string> {
	const labels: Record<string, string> = {};
	if (key.length === 0) return labels;
	const pattern = /([A-Za-z0-9_]+)="((?:[^"\\]|\\.)*)"/g;
	for (const match of key.matchAll(pattern)) {
		const name = match[1];
		const raw = match[2] ?? "";
		if (name === undefined) continue;
		labels[name] = raw
			.replaceAll('\\"', '"')
			.replaceAll("\\\\", "\\")
			.replaceAll("\\n", "\n");
	}
	return labels;
}

export interface TelemetryOptions {
	readonly serviceName?: string;
	readonly serviceVersion?: string;
	readonly environment?: string;
	readonly log?: (line: string) => void;
	readonly fetchImpl?: typeof fetch;
	readonly now?: () => number;
	/** OTLP/HTTP 收集器根地址，例如 http://collector:4318。 */
	readonly otlpEndpoint?: string | null;
	readonly otlpHeaders?: Readonly<Record<string, string>>;
	readonly flushIntervalMs?: number;
}

/** 进程内遥测实现：结构化日志、trace、Prometheus 文本与 OTLP/HTTP 导出。 */
export class InMemoryTelemetry implements Telemetry {
	readonly #serviceName: string;
	readonly #serviceVersion: string;
	readonly #environment: string;
	readonly #logLine: (line: string) => void;
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	readonly #otlpEndpoint: string | null;
	readonly #otlpHeaders: Readonly<Record<string, string>>;
	readonly #metrics = new Map<string, MetricSeries>();
	readonly #spans: ExportedSpan[] = [];
	readonly #logs: {
		readonly time: number;
		readonly level: TelemetryLevel;
		readonly message: string;
		readonly fields: Readonly<Record<string, unknown>>;
	}[] = [];
	#closed = false;

	constructor(options: TelemetryOptions = {}) {
		this.#serviceName = options.serviceName ?? "dramaticer";
		this.#serviceVersion = options.serviceVersion ?? "0.0.0";
		this.#environment =
			options.environment ?? process.env.NODE_ENV ?? "development";
		this.#logLine =
			options.log ?? ((line) => process.stdout.write(`${line}\n`));
		this.#fetch = options.fetchImpl ?? fetch;
		this.#now = options.now ?? (() => Date.now());
		const endpoint = options.otlpEndpoint;
		this.#otlpEndpoint =
			endpoint === undefined || endpoint === null || endpoint === ""
				? null
				: endpoint.replace(/\/$/, "");
		this.#otlpHeaders = options.otlpHeaders ?? {};
	}

	startSpan(name: string, attributes: TelemetryAttributes = {}): Span {
		const telemetry = this;
		const startTime = this.#now();
		const span: Span = {
			traceId: newId(16),
			spanId: newId(8),
			name,
			startTime,
			status: "unset",
			attributes: { ...(redactTelemetryValue(attributes) as object) },
			setAttribute(key, value) {
				span.attributes[key] = redactTelemetryValue(value);
			},
			end(status = "ok", extra = {}) {
				if (span.endTime !== undefined) return;
				span.endTime = telemetry.nowForSpan();
				span.status = status;
				const redactedExtra = redactTelemetryValue(extra);
				if (typeof redactedExtra === "object" && redactedExtra !== null) {
					Object.assign(span.attributes, redactedExtra);
				}
				telemetry.recordSpan({
					traceId: span.traceId,
					spanId: span.spanId,
					name: span.name,
					startTime: span.startTime,
					endTime: span.endTime,
					status: span.status,
					attributes: span.attributes,
				});
			},
		};
		return span;
	}

	nowForSpan(): number {
		return this.#now();
	}

	recordSpan(span: ExportedSpan): void {
		this.#spans.push(span);
		if (this.#spans.length > MAX_SPANS) this.#spans.shift();
		this.recordCounter("otel_span_total", 1, { status: span.status });
		this.recordCounter(
			"otel_span_duration_ms_sum",
			Math.max(0, span.endTime - span.startTime),
			{ name: span.name },
		);
	}

	recordHttp(input: {
		readonly method: string;
		readonly route: string;
		readonly status: number;
		readonly durationMs: number;
	}): void {
		this.recordCounter("http_requests_total", 1, {
			method: input.method,
			route: input.route,
			status: String(input.status),
		});
		this.recordCounter("http_request_duration_ms_sum", input.durationMs, {
			method: input.method,
			route: input.route,
		});
		this.recordCounter("http_request_duration_ms_count", 1, {
			method: input.method,
			route: input.route,
		});
	}

	recordCounter(
		name: string,
		value = 1,
		labels?: Readonly<Record<string, string>>,
	): void {
		const metric = this.#metric(name, "counter", "counter");
		const key = seriesKey(labels);
		metric.values.set(key, (metric.values.get(key) ?? 0) + value);
	}

	setGauge(
		name: string,
		value: number,
		labels?: Readonly<Record<string, string>>,
	): void {
		this.#metric(name, "gauge", "gauge").values.set(seriesKey(labels), value);
	}

	#metric(
		name: string,
		type: MetricSeries["type"],
		help: string,
	): MetricSeries {
		const key = sanitizeMetricName(name);
		let metric = this.#metrics.get(key);
		if (metric === undefined) {
			metric = { type, help, values: new Map() };
			this.#metrics.set(key, metric);
		}
		return metric;
	}

	log(
		level: TelemetryLevel,
		message: string,
		fields: TelemetryAttributes = {},
	): void {
		const time = this.#now();
		const redacted = redactTelemetryValue(fields) as Record<string, unknown>;
		this.#logs.push({ time, level, message, fields: redacted });
		if (this.#logs.length > MAX_LOGS) this.#logs.shift();
		if (this.#closed) return;
		this.#logLine(
			JSON.stringify({
				ts: new Date(time).toISOString(),
				level,
				service: this.#serviceName,
				environment: this.#environment,
				msg: message,
				...redacted,
			}),
		);
	}

	metricsText(): string {
		const lines: string[] = [];
		for (const [name, metric] of [...this.#metrics.entries()].sort(([a], [b]) =>
			a.localeCompare(b),
		)) {
			lines.push(`# HELP ${name} ${metric.help}`);
			lines.push(`# TYPE ${name} ${metric.type}`);
			for (const [labels, value] of [...metric.values.entries()].sort(
				([a], [b]) => a.localeCompare(b),
			)) {
				lines.push(
					labels.length === 0
						? `${name} ${value}`
						: `${name}{${labels}} ${value}`,
				);
			}
		}
		return `${lines.join("\n")}\n`;
	}

	async flush(): Promise<void> {
		if (this.#otlpEndpoint === null) return;
		await Promise.allSettled([
			this.#exportSpans(),
			this.#exportMetrics(),
			this.#exportLogs(),
		]);
	}

	async #post(path: string, body: unknown): Promise<void> {
		if (this.#otlpEndpoint === null) return;
		const response = await this.#fetch(`${this.#otlpEndpoint}${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...this.#otlpHeaders,
			},
			body: JSON.stringify(body),
		});
		if (!response.ok) {
			this.log("warn", "OTLP 导出失败", {
				path,
				status: response.status,
			});
		}
	}

	async #exportSpans(): Promise<void> {
		if (this.#spans.length === 0) return;
		const batch = this.#spans.splice(0, this.#spans.length);
		await this.#post("/v1/traces", {
			resourceSpans: [
				{
					resource: {
						attributes: otlpAttributes({
							"service.name": this.#serviceName,
							"service.version": this.#serviceVersion,
							"deployment.environment": this.#environment,
						}),
					},
					scopeSpans: [
						{
							scope: { name: "dramaticer.v1" },
							spans: batch.map((span) => ({
								traceId: span.traceId,
								spanId: span.spanId,
								name: span.name,
								kind: 1,
								startTimeUnixNano: String(span.startTime * 1_000_000),
								endTimeUnixNano: String(span.endTime * 1_000_000),
								attributes: otlpAttributes(span.attributes),
								status: {
									code: span.status === "error" ? 2 : 1,
								},
							})),
						},
					],
				},
			],
		});
	}

	async #exportMetrics(): Promise<void> {
		if (this.#metrics.size === 0) return;
		const nowNano = String(this.#now() * 1_000_000);
		await this.#post("/v1/metrics", {
			resourceMetrics: [
				{
					resource: {
						attributes: otlpAttributes({
							"service.name": this.#serviceName,
							"service.version": this.#serviceVersion,
						}),
					},
					scopeMetrics: [
						{
							scope: { name: "dramaticer.v1" },
							metrics: [...this.#metrics.entries()].map(([name, metric]) => ({
								name,
								...(metric.type === "counter"
									? {
											sum: {
												aggregationTemporality: 2,
												isMonotonic: true,
												dataPoints: [...metric.values.entries()].map(
													([labels, value]) => ({
														asInt: String(value),
														timeUnixNano: nowNano,
														attributes: otlpAttributes(
															parseSeriesLabels(labels),
														),
													}),
												),
											},
										}
									: {
											gauge: {
												dataPoints: [...metric.values.entries()].map(
													([labels, value]) => ({
														asDouble: value,
														timeUnixNano: nowNano,
														attributes: otlpAttributes(
															parseSeriesLabels(labels),
														),
													}),
												),
											},
										}),
							})),
						},
					],
				},
			],
		});
	}

	async #exportLogs(): Promise<void> {
		if (this.#logs.length === 0) return;
		const batch = this.#logs.splice(0, this.#logs.length);
		await this.#post("/v1/logs", {
			resourceLogs: [
				{
					resource: {
						attributes: otlpAttributes({
							"service.name": this.#serviceName,
							"service.version": this.#serviceVersion,
						}),
					},
					scopeLogs: [
						{
							scope: { name: "dramaticer.v1" },
							logRecords: batch.map((entry) => ({
								timeUnixNano: String(entry.time * 1_000_000),
								severityText: entry.level.toUpperCase(),
								severityNumber:
									entry.level === "error"
										? 17
										: entry.level === "warn"
											? 13
											: entry.level === "debug"
												? 5
												: 9,
								body: { stringValue: entry.message },
								attributes: otlpAttributes(entry.fields),
							})),
						},
					],
				},
			],
		});
	}

	async close(): Promise<void> {
		await this.flush();
		this.#closed = true;
	}
}

/** 从标准 OTEL 环境变量初始化遥测；未配置导出端点时只保留进程内数据。 */
export function initTelemetryFromEnv(
	env: Readonly<Record<string, string | undefined>> = process.env,
	options: TelemetryOptions = {},
): InMemoryTelemetry {
	return new InMemoryTelemetry({
		...options,
		serviceName: env.OTEL_SERVICE_NAME ?? options.serviceName,
		serviceVersion: env.DRAMATICER_VERSION ?? options.serviceVersion ?? "0.0.0",
		otlpEndpoint:
			env.OTEL_EXPORTER_OTLP_ENDPOINT ?? options.otlpEndpoint ?? null,
	});
}
