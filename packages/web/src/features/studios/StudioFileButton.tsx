import { useRef } from "react";

/** 使用原生按钮，保证文件选择器既能点击，也能通过 Tab、Enter 和空格打开。 */
export function StudioFileButton({
	onFile,
	testId,
	disabled,
	avatar = false,
	title,
}: {
	readonly onFile: (file: File) => void;
	readonly testId?: string;
	readonly disabled: boolean;
	readonly avatar?: boolean;
	readonly title?: string;
}) {
	const input = useRef<HTMLInputElement>(null);
	return (
		<>
			<button
				type="button"
				className="studio-btn"
				disabled={disabled}
				title={title}
				onClick={() => input.current?.click()}
			>
				{avatar ? "上传头像" : "导入 JSON"}
			</button>
			<input
				ref={input}
				type="file"
				accept={
					avatar
						? "image/png,image/jpeg,image/webp,image/gif"
						: "application/json,.json"
				}
				hidden
				disabled={disabled}
				data-testid={testId}
				onChange={(e) => {
					const file = e.target.files?.[0];
					e.target.value = "";
					if (file) onFile(file);
				}}
			/>
		</>
	);
}
