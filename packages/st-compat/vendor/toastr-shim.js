((global) => {
	if (global.toastr && typeof global.toastr.info === "function") {
		return;
	}

	const options = {
		timeOut: 3200,
		positionClass: "toast-top-right",
	};

	function ensureContainer() {
		const id = "toast-container";
		let el = document.getElementById(id);
		if (!el) {
			el = document.createElement("div");
			el.id = id;
			el.className = options.positionClass || "toast-top-right";
			el.setAttribute("role", "status");
			el.setAttribute("aria-live", "polite");
			(document.body || document.documentElement).appendChild(el);
		}
		return el;
	}

	const MAX_INLINE_TOASTS = 2;
	const MAX_AUTO_DISMISS_MS = 3500;

	function show(kind, message, title, overrideOptions) {
		const titleText = title ? String(title) : "";
		const msgText =
			message === undefined || message === null ? "" : String(message);
		const requestedTtl =
			overrideOptions && typeof overrideOptions.timeOut === "number"
				? overrideOptions.timeOut
				: options.timeOut;
		const effectiveTtl =
			requestedTtl > 0
				? Math.min(requestedTtl, MAX_AUTO_DISMISS_MS)
				: MAX_AUTO_DISMISS_MS;

		// 在 Dramaticer 隔离沙箱内时将通知桥接到宿主轻提示队列，彻底避免 MVU 等脚本通知在卡片内堆积糊脸。
		if (
			typeof global.parent !== "undefined" &&
			global.parent &&
			global.parent !== global &&
			typeof global.parent.postMessage === "function"
		) {
			try {
				global.parent.postMessage(
					{
						type: "floor:toast",
						kind: String(kind || "info"),
						title: titleText.slice(0, 120),
						message: msgText.slice(0, 260),
						timeOut: effectiveTtl,
					},
					"*",
				);
				return document.createElement("div");
			} catch (_ignored) {
				// 降级为框架内受限轻提示
			}
		}

		const container = ensureContainer();
		while (container.children.length >= MAX_INLINE_TOASTS) {
			container.removeChild(container.firstChild);
		}
		const item = document.createElement("div");
		item.className = `toast toast-${kind}`;
		if (titleText) {
			const titleEl = document.createElement("div");
			titleEl.className = "toast-title";
			titleEl.textContent = titleText;
			item.appendChild(titleEl);
		}
		const msgEl = document.createElement("div");
		msgEl.className = "toast-message";
		msgEl.textContent = msgText;
		item.appendChild(msgEl);
		item.addEventListener("click", () => {
			if (item.parentNode) item.parentNode.removeChild(item);
		});
		container.appendChild(item);
		setTimeout(() => {
			if (item.parentNode) item.parentNode.removeChild(item);
		}, effectiveTtl);
		return item;
	}

	global.toastr = {
		options,
		success: (message, title, opts) => show("success", message, title, opts),
		info: (message, title, opts) => show("info", message, title, opts),
		warning: (message, title, opts) => show("warning", message, title, opts),
		error: (message, title, opts) => show("error", message, title, opts),
		clear: () => {
			const el = document.getElementById("toast-container");
			if (el) el.innerHTML = "";
		},
		remove: (toast) => {
			if (toast?.parentNode) toast.parentNode.removeChild(toast);
		},
	};
})(window);
