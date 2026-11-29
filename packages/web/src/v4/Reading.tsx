import { useEffect, useState } from "react";
import {
	READING_LEADINGS,
	READING_SIZES,
	type Reading,
	type ReadingLeading,
	type ReadingSize,
	onReadingChange,
	setReading,
	storedReading,
} from "./reading";
import { Seg } from "./ui";

/** 阅读排版的两行设置：字号与行距。全局设置和故事设置共用。 */
export function ReadingControls() {
	const [reading, setReadingState] = useState<Reading>(storedReading);
	useEffect(() => onReadingChange(setReadingState), []);

	const change = (next: Reading) => {
		setReadingState(next);
		setReading(next);
	};

	return (
		<>
			<div className="dial">
				<div>
					<h3>正文字号</h3>
					<p>只影响正文与原著</p>
				</div>
				<Seg<ReadingSize>
					label="正文字号"
					value={reading.size}
					options={READING_SIZES.map((option) => ({
						v: option.v,
						label: option.label,
					}))}
					onChange={(size) => change({ ...reading, size })}
				/>
			</div>
			<div className="dial">
				<div>
					<h3>行距</h3>
					<p>段落之间的疏密</p>
				</div>
				<Seg<ReadingLeading>
					label="行距"
					value={reading.leading}
					options={READING_LEADINGS.map((option) => ({
						v: option.v,
						label: option.label,
					}))}
					onChange={(leading) => change({ ...reading, leading })}
				/>
			</div>
			{/* 样例直接用正文的变量，选完不用翻回故事页就能看出效果。 */}
			<div className="readsample" aria-hidden="true">
				<p>雨停之前，他没打算开口。</p>
				<p>“进来吧。”她侧身让开半步，檐下的光扫过门槛。</p>
			</div>
		</>
	);
}
