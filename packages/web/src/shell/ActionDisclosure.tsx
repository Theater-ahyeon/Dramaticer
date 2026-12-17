import { type ReactNode, useEffect, useRef, useState } from "react";

export function ActionDisclosure({
	label,
	active = true,
	children,
	preview,
}: {
	readonly label: string;
	readonly active?: boolean | undefined;
	readonly children: ReactNode;
	readonly preview?: { readonly title: string; readonly testId: string };
}) {
	const root = useRef<HTMLDetailsElement>(null);
	const [open, setOpen] = useState(false);
	useEffect(() => {
		const panel = root.current;
		if (!panel || !open) return;
		if (!active) {
			panel.open = false;
			return;
		}
		const dismiss = (event: Event) => {
			if (!panel.contains(event.target as Node)) panel.open = false;
		};
		document.addEventListener("pointerdown", dismiss);
		document.addEventListener("focusin", dismiss);
		return () => {
			document.removeEventListener("pointerdown", dismiss);
			document.removeEventListener("focusin", dismiss);
		};
	}, [active, open]);
	return (
		<details
			ref={root}
			className={preview ? "next-new-story" : "next-action-disclosure"}
			aria-label={preview?.title}
			data-testid={preview?.testId}
			onToggle={(e) => setOpen(e.currentTarget.open)}
			onKeyDown={(e) => {
				if (e.key === "Escape" && e.currentTarget.open) {
					e.stopPropagation();
					e.currentTarget.open = false;
					e.currentTarget.querySelector("summary")?.focus();
				}
			}}
			onClick={(e) => {
				if (!preview && (e.target as Element).closest("button"))
					e.currentTarget.open = false;
			}}
		>
			<summary>{label}</summary>
			<div className="next-stack">{children}</div>
		</details>
	);
}
