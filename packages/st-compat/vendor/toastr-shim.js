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

	function show(kind, message, title, overrideOptions) {
		const container = ensureContainer();
		const item = document.createElement("div");
		item.className = `toast toast-${kind}`;
		if (title) {
			const titleEl = document.createElement("div");
			titleEl.className = "toast-title";
			titleEl.textContent = String(title);
			item.appendChild(titleEl);
		}
		const msgEl = document.createElement("div");
		msgEl.className = "toast-message";
		msgEl.textContent =
			message === undefined || message === null ? "" : String(message);
		item.appendChild(msgEl);
		item.addEventListener("click", () => {
			if (item.parentNode) item.parentNode.removeChild(item);
		});
		container.appendChild(item);
		const ttl =
			overrideOptions && typeof overrideOptions.timeOut === "number"
				? overrideOptions.timeOut
				: options.timeOut;
		if (ttl > 0) {
			setTimeout(() => {
				if (item.parentNode) item.parentNode.removeChild(item);
			}, ttl);
		}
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
