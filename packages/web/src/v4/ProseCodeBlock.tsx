export function ProseCodeBlock({
	code,
	language,
}: {
	readonly code: string;
	readonly language: string;
}) {
	return (
		<div className="prose-code" data-non-prose="true">
			<div className="prose-code-head">
				<span>{language || "文本"}</span>
				<button
					type="button"
					className="btn ghost sm"
					onClick={() => {
						if (navigator.clipboard !== undefined) {
							void navigator.clipboard.writeText(code);
						}
					}}
				>
					复制代码
				</button>
			</div>
			<pre>
				<code className={language === "" ? undefined : `language-${language}`}>
					{code}
				</code>
			</pre>
		</div>
	);
}
