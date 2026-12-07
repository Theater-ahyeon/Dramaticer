// 纯零依赖轻量 SVG 缓存命中率 / 前缀稳定率趋势折线组件（复用于用量诊断与检视器）。

export interface CacheSparklinePoint {
	readonly id: string;
	readonly label: string;
	/** 0..1 之间的比例值；null 表示当前点无实测数据。 */
	readonly value: number | null;
	readonly detail?: string;
	/** 标记发生断缓存或前缀重建的采样点，以醒目圆环提示。 */
	readonly highlightBreak?: boolean;
}

export interface CacheSparklineProps {
	readonly points: readonly CacheSparklinePoint[];
	readonly ariaLabel: string;
	readonly emptyText?: string;
	readonly height?: number;
	readonly colorVar?: string;
	readonly showAxisLabels?: boolean;
	readonly testId?: string;
}

function clampUnit(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.min(1, Math.max(0, value));
}

function formatPct(value: number): string {
	return `${Math.round(clampUnit(value) * 1000) / 10}%`;
}

interface PlottedPoint {
	readonly point: CacheSparklinePoint;
	readonly x: number;
	readonly y: number;
	readonly value: number;
}

export function CacheSparkline({
	points,
	ariaLabel,
	emptyText = "暂无可绘制的缓存采样数据。",
	height = 76,
	colorVar = "--teal",
	showAxisLabels = true,
	testId,
}: CacheSparklineProps) {
	const measuredCount = points.filter(
		(point) => point.value !== null && Number.isFinite(point.value),
	).length;

	if (measuredCount === 0) {
		return (
			<p
				className="muted"
				data-testid={testId}
				style={{ margin: 0, fontSize: "12px" }}
			>
				{emptyText}
			</p>
		);
	}

	const width = 320;
	const padLeft = showAxisLabels ? 30 : 8;
	const padRight = 8;
	const padTop = 8;
	const padBottom = 10;
	const plotW = Math.max(1, width - padLeft - padRight);
	const plotH = Math.max(1, height - padTop - padBottom);
	const total = points.length;

	const xOf = (index: number): number => {
		if (total <= 1) return padLeft + plotW / 2;
		return padLeft + (index / (total - 1)) * plotW;
	};
	const yOf = (value: number): number =>
		padTop + (1 - clampUnit(value)) * plotH;

	const segments: PlottedPoint[][] = [];
	let currentSegment: PlottedPoint[] = [];
	const allPlotted: PlottedPoint[] = [];

	points.forEach((point, index) => {
		if (point.value === null || !Number.isFinite(point.value)) {
			if (currentSegment.length > 0) {
				segments.push(currentSegment);
				currentSegment = [];
			}
			return;
		}
		const val = clampUnit(point.value);
		const plotted: PlottedPoint = {
			point,
			x: Math.round(xOf(index) * 10) / 10,
			y: Math.round(yOf(val) * 10) / 10,
			value: val,
		};
		currentSegment.push(plotted);
		allPlotted.push(plotted);
	});
	if (currentSegment.length > 0) segments.push(currentSegment);

	const baselineY = padTop + plotH;
	const strokeColor = `var(${colorVar}, #1e7a6d)`;
	const firstLabel = points[0]?.label ?? "";
	const lastLabel = points.at(-1)?.label ?? "";

	return (
		<div
			data-testid={testId}
			style={{ display: "flex", flexDirection: "column", gap: "4px" }}
		>
			<svg
				viewBox={`0 0 ${width} ${height}`}
				width="100%"
				height={height}
				role="img"
				aria-label={ariaLabel}
				style={{ display: "block", overflow: "visible" }}
			>
				{[1, 0.5, 0].map((tick) => {
					const y = Math.round(yOf(tick) * 10) / 10;
					return (
						<g key={tick}>
							<line
								x1={padLeft}
								y1={y}
								x2={width - padRight}
								y2={y}
								stroke="var(--line, #d8d3ca)"
								strokeWidth="1"
								strokeDasharray={tick === 0 ? undefined : "2 3"}
							/>
							{showAxisLabels ? (
								<text
									x={padLeft - 4}
									y={y + 3}
									textAnchor="end"
									fontSize="9"
									fill="var(--muted, #767067)"
								>
									{Math.round(tick * 100)}%
								</text>
							) : null}
						</g>
					);
				})}

				{segments.map((segment) => {
					if (segment.length < 2) return null;
					const first = segment[0];
					const last = segment[segment.length - 1];
					if (first === undefined || last === undefined) return null;
					const lineCoords = segment.map((pt) => `${pt.x},${pt.y}`).join(" ");
					const areaPath = `M ${first.x} ${baselineY} L ${segment
						.map((pt) => `${pt.x} ${pt.y}`)
						.join(" L ")} L ${last.x} ${baselineY} Z`;
					return (
						<g key={first.point.id}>
							<path d={areaPath} fill={strokeColor} fillOpacity={0.14} />
							<polyline
								fill="none"
								stroke={strokeColor}
								strokeWidth="1.8"
								strokeLinejoin="round"
								strokeLinecap="round"
								points={lineCoords}
							/>
						</g>
					);
				})}

				{allPlotted.map((pt) => {
					const isBreak = pt.point.highlightBreak === true;
					const tip = [
						`${pt.point.label}：${formatPct(pt.value)}`,
						pt.point.detail,
					]
						.filter((part): part is string => Boolean(part))
						.join(" · ");
					return (
						<circle
							key={pt.point.id}
							cx={pt.x}
							cy={pt.y}
							r={isBreak ? 3.5 : 2.6}
							fill={isBreak ? "var(--sheet, #fff)" : strokeColor}
							stroke={isBreak ? "var(--bad, #b42318)" : "var(--sheet, #fff)"}
							strokeWidth={isBreak ? 1.8 : 1}
						>
							<title>{tip}</title>
						</circle>
					);
				})}
			</svg>
			{points.length > 1 ? (
				<div
					className="muted"
					style={{
						display: "flex",
						justifyContent: "space-between",
						fontSize: "11px",
						paddingLeft: showAxisLabels ? "28px" : "0",
					}}
				>
					<span>{firstLabel}</span>
					<span>{lastLabel}</span>
				</div>
			) : null}
		</div>
	);
}

export default CacheSparkline;
