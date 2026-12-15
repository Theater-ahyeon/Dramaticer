import { useState } from "react";

/** 逗号/顿号分隔的标签输入：失焦或回车提交，分隔符在提交时统一规整。 */
export function TagListInput({
	value,
	onCommit,
	placeholder,
	disabled,
}: {
	readonly value: readonly string[];
	readonly onCommit: (items: string[]) => void;
	readonly placeholder?: string;
	readonly disabled?: boolean;
}) {
	const serialized = value.join(", ");
	const [draft, setDraft] = useState(serialized);
	const [tracked, setTracked] = useState(serialized);
	if (tracked !== serialized) {
		setTracked(serialized);
		setDraft(serialized);
	}
	const commit = (raw: string) => {
		if (raw === tracked) return;
		const next = raw
			.split(/[\n,，、]+/)
			.map((item) => item.trim())
			.filter((item) => item.length > 0);
		const joined = next.join(", ");
		setDraft(joined);
		setTracked(joined);
		onCommit(next);
	};
	return (
		<input
			type="text"
			className="ws-tag-input"
			placeholder={placeholder}
			disabled={disabled}
			value={draft}
			onChange={(event) => setDraft(event.target.value)}
			onBlur={(event) => commit(event.currentTarget.value)}
			onKeyDown={(event) => {
				if (event.key !== "Enter") return;
				event.preventDefault();
				commit(event.currentTarget.value);
			}}
		/>
	);
}
