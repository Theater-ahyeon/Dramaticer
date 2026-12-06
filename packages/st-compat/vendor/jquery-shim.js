((global) => {
	if (typeof global.jQuery === "function" && typeof global.$ === "function") {
		return;
	}

	function isPlainArrayLike(obj) {
		if (!obj || typeof obj !== "object") return false;
		if (Array.isArray(obj)) return true;
		if (obj === global || obj === global.document || obj.nodeType) return false;
		return typeof obj.length === "number" && obj.length >= 0;
	}

	function toElements(selector, context) {
		if (!selector) return [];
		if (typeof selector === "string") {
			const trimmed = selector.trim();
			if (
				trimmed.charAt(0) === "<" &&
				trimmed.charAt(trimmed.length - 1) === ">"
			) {
				const tpl = document.createElement("template");
				tpl.innerHTML = trimmed;
				return Array.prototype.slice.call(tpl.content.children);
			}
			const root = context?.querySelectorAll ? context : document;
			try {
				return Array.prototype.slice.call(root.querySelectorAll(trimmed));
			} catch (_error) {
				return [];
			}
		}
		if (selector instanceof JQueryCollection) {
			return selector.get();
		}
		if (selector.nodeType || selector === global || selector === document) {
			return [selector];
		}
		if (isPlainArrayLike(selector)) {
			return Array.prototype.slice.call(selector);
		}
		return [];
	}

	const eventRegistry = new WeakMap();
	const triggerDepthRegistry = new WeakMap();

	function addBoundEvent(el, type, handler) {
		let map = eventRegistry.get(el);
		if (!map) {
			map = Object.create(null);
			eventRegistry.set(el, map);
		}
		if (!map[type]) {
			map[type] = [];
		}
		map[type].push(handler);
		el.addEventListener(type, handler);
	}

	function removeBoundEvents(el, type, handler) {
		const map = eventRegistry.get(el);
		if (!map) return;
		const list = map[type];
		if (!list) return;
		if (handler) {
			el.removeEventListener(type, handler);
			map[type] = list.filter((fn) => fn !== handler);
			return;
		}
		for (let i = 0; i < list.length; i += 1) {
			el.removeEventListener(type, list[i]);
		}
		map[type] = [];
	}

	function JQueryCollection(elements) {
		this.length = 0;
		for (let i = 0; i < elements.length; i += 1) {
			this[i] = elements[i];
		}
		this.length = elements.length;
	}

	const proto = {
		jquery: "3.7.1-shim",
		get(index) {
			if (typeof index === "number") {
				return index < 0 ? this[this.length + index] : this[index];
			}
			const out = [];
			for (let i = 0; i < this.length; i += 1) out.push(this[i]);
			return out;
		},
		each(fn) {
			for (let i = 0; i < this.length; i += 1) {
				if (fn.call(this[i], i, this[i]) === false) break;
			}
			return this;
		},
		map(fn) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const res = fn.call(this[i], i, this[i]);
				if (res !== null && res !== undefined) out.push(res);
			}
			return new JQueryCollection(out);
		},
		eq(index) {
			const idx = index < 0 ? this.length + index : index;
			return new JQueryCollection(this[idx] ? [this[idx]] : []);
		},
		first() {
			return this.eq(0);
		},
		last() {
			return this.eq(-1);
		},
		find(selector) {
			const found = [];
			for (let i = 0; i < this.length; i += 1) {
				const el = this[i];
				if (el?.querySelectorAll) {
					const matches = toElements(selector, el);
					for (let j = 0; j < matches.length; j += 1) {
						if (found.indexOf(matches[j]) === -1) found.push(matches[j]);
					}
				}
			}
			return new JQueryCollection(found);
		},
		children(selector) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const kids = this[i]?.children ? this[i].children : [];
				for (let j = 0; j < kids.length; j += 1) {
					if (!selector || kids[j].matches?.(selector)) {
						out.push(kids[j]);
					}
				}
			}
			return new JQueryCollection(out);
		},
		parent() {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const p = this[i]?.parentElement;
				if (p && out.indexOf(p) === -1) out.push(p);
			}
			return new JQueryCollection(out);
		},
		closest(selector) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const c = this[i]?.closest ? this[i].closest(selector) : null;
				if (c && out.indexOf(c) === -1) out.push(c);
			}
			return new JQueryCollection(out);
		},
		filter(selectorOrFn) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const el = this[i];
				if (typeof selectorOrFn === "function") {
					if (selectorOrFn.call(el, i, el)) out.push(el);
				} else if (el?.matches?.(selectorOrFn)) {
					out.push(el);
				}
			}
			return new JQueryCollection(out);
		},
		text(...args) {
			if (args.length === 0) {
				return this[0] ? this[0].textContent || "" : "";
			}
			const value = args[0];
			return this.each(function () {
				this.textContent =
					value === null || value === undefined ? "" : String(value);
			});
		},
		html(...args) {
			if (args.length === 0) {
				return this[0] ? this[0].innerHTML || "" : "";
			}
			const value = args[0];
			return this.each(function () {
				this.innerHTML =
					value === null || value === undefined ? "" : String(value);
			});
		},
		val(...args) {
			if (args.length === 0) {
				return this[0] ? this[0].value : undefined;
			}
			const value = args[0];
			return this.each(function () {
				this.value = value === null || value === undefined ? "" : String(value);
			});
		},
		attr(name, ...rest) {
			if (typeof name === "object" && name !== null) {
				const keys = Object.keys(name);
				return this.each(function () {
					for (let k = 0; k < keys.length; k += 1) {
						this.setAttribute(keys[k], String(name[keys[k]]));
					}
				});
			}
			if (rest.length === 0) {
				return this[0]?.getAttribute ? this[0].getAttribute(name) : undefined;
			}
			const value = rest[0];
			return this.each(function () {
				if (value === null || value === false) this.removeAttribute(name);
				else this.setAttribute(name, String(value));
			});
		},
		removeAttr(name) {
			return this.each(function () {
				this.removeAttribute(name);
			});
		},
		prop(name, ...rest) {
			if (rest.length === 0) {
				return this[0] ? this[0][name] : undefined;
			}
			const value = rest[0];
			return this.each(function () {
				this[name] = value;
			});
		},
		data(key, ...rest) {
			if (!this[0]?.dataset) {
				return rest.length === 0 ? undefined : this;
			}
			if (rest.length === 0) {
				return this[0].dataset[key];
			}
			const value = rest[0];
			return this.each(function () {
				if (this.dataset) this.dataset[key] = String(value);
			});
		},
		addClass(names) {
			const parts = String(names || "")
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			return this.each(function () {
				for (let i = 0; i < parts.length; i += 1) {
					if (this.classList) this.classList.add(parts[i]);
				}
			});
		},
		removeClass(names) {
			const parts = String(names || "")
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			return this.each(function () {
				for (let i = 0; i < parts.length; i += 1) {
					if (this.classList) this.classList.remove(parts[i]);
				}
			});
		},
		toggleClass(names, force) {
			const parts = String(names || "")
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			return this.each(function () {
				for (let i = 0; i < parts.length; i += 1) {
					if (this.classList) {
						if (typeof force === "boolean")
							this.classList.toggle(parts[i], force);
						else this.classList.toggle(parts[i]);
					}
				}
			});
		},
		hasClass(name) {
			for (let i = 0; i < this.length; i += 1) {
				if (this[i]?.classList?.contains(name)) {
					return true;
				}
			}
			return false;
		},
		css(prop, ...rest) {
			if (typeof prop === "object" && prop !== null) {
				const keys = Object.keys(prop);
				return this.each(function () {
					for (let i = 0; i < keys.length; i += 1) {
						if (this.style) this.style[keys[i]] = String(prop[keys[i]]);
					}
				});
			}
			if (rest.length === 0) {
				if (!this[0]) return "";
				return global.getComputedStyle
					? global.getComputedStyle(this[0])[prop] || ""
					: this[0].style?.[prop] || "";
			}
			const value = rest[0];
			return this.each(function () {
				if (this.style) this.style[prop] = String(value);
			});
		},
		show() {
			return this.each(function () {
				if (this.style && this.style.display === "none")
					this.style.display = "";
			});
		},
		hide() {
			return this.each(function () {
				if (this.style) this.style.display = "none";
			});
		},
		toggle(force) {
			return this.each(function () {
				if (!this.style) return;
				const showIt =
					typeof force === "boolean" ? force : this.style.display === "none";
				this.style.display = showIt ? "" : "none";
			});
		},
		append(content) {
			const nodes = toElements(content);
			return this.each(function (index) {
				for (let i = 0; i < nodes.length; i += 1) {
					const node = index === 0 ? nodes[i] : nodes[i].cloneNode(true);
					this.appendChild(node);
				}
			});
		},
		prepend(content) {
			const nodes = toElements(content);
			return this.each(function (index) {
				for (let i = nodes.length - 1; i >= 0; i -= 1) {
					const node = index === 0 ? nodes[i] : nodes[i].cloneNode(true);
					this.insertBefore(node, this.firstChild);
				}
			});
		},
		empty() {
			return this.each(function () {
				this.innerHTML = "";
			});
		},
		remove() {
			return this.each(function () {
				if (this.parentNode) this.parentNode.removeChild(this);
			});
		},
		clone(deep) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				if (this[i]?.cloneNode) out.push(this[i].cloneNode(deep !== false));
			}
			return new JQueryCollection(out);
		},
		on(events, selectorOrFn, maybeFn) {
			const typeList = String(events || "")
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			const delegated = typeof selectorOrFn === "string";
			const handler = delegated ? maybeFn : selectorOrFn;
			if (typeof handler !== "function") return this;
			return this.each(function () {
				for (let i = 0; i < typeList.length; i += 1) {
					const type = typeList[i].split(".")[0];
					const wrapped = delegated
						? (event) => {
								const target = event.target?.closest
									? event.target.closest(selectorOrFn)
									: null;
								if (target && this.contains(target))
									handler.call(target, event);
							}
						: (event) => {
								handler.call(this, event);
							};
					addBoundEvent(this, type, wrapped);
				}
			});
		},
		off(events, handler) {
			const typeList = String(events || "")
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			return this.each(function () {
				for (let i = 0; i < typeList.length; i += 1) {
					removeBoundEvents(this, typeList[i].split(".")[0], handler);
				}
			});
		},
		trigger(type, detail) {
			return this.each(function () {
				const key = String(type || "*");
				let depthMap = triggerDepthRegistry.get(this);
				if (!depthMap) {
					depthMap = Object.create(null);
					triggerDepthRegistry.set(this, depthMap);
				}
				const depth = depthMap[key] || 0;
				if (depth >= 8) return;
				depthMap[key] = depth + 1;
				try {
					const evt =
						typeof CustomEvent === "function"
							? new CustomEvent(type, {
									bubbles: true,
									cancelable: true,
									detail,
								})
							: new Event(type, { bubbles: true, cancelable: true });
					this.dispatchEvent(evt);
				} finally {
					depthMap[key] = depth;
				}
			});
		},
		ready(fn) {
			if (typeof fn === "function") {
				document.addEventListener("DOMContentLoaded", fn);
			}
			return this;
		},
		load(fn) {
			if (typeof fn !== "function") return this;
			return this.each(function () {
				addBoundEvent(this, "load", fn);
				if (
					(this === global || this === global.document) &&
					global.document &&
					global.document.readyState === "complete"
				) {
					Promise.resolve().then(() => {
						try {
							fn.call(this, new Event("load"));
						} catch (error) {
							console.error("[jquery-shim] load 回调失败", error);
						}
					});
				} else if (
					this.tagName === "IMG" &&
					this.complete &&
					this.naturalWidth > 0
				) {
					Promise.resolve().then(() => {
						try {
							fn.call(this, new Event("load"));
						} catch (error) {
							console.error("[jquery-shim] load 回调失败", error);
						}
					});
				}
			});
		},
		one(events, selectorOrFn, maybeFn) {
			const delegated = typeof selectorOrFn === "string";
			const handler = delegated ? maybeFn : selectorOrFn;
			if (typeof handler !== "function") return this;
			let fired = false;
			const onceWrapper = function (event) {
				if (fired) return;
				fired = true;
				return handler.call(this, event);
			};
			return delegated
				? this.on(events, selectorOrFn, onceWrapper)
				: this.on(events, onceWrapper);
		},
	};

	for (const evt of [
		"click",
		"dblclick",
		"change",
		"input",
		"submit",
		"focus",
		"blur",
		"resize",
		"scroll",
		"keydown",
		"keyup",
	]) {
		proto[evt] = function (fn) {
			return typeof fn === "function" ? this.on(evt, fn) : this.trigger(evt);
		};
	}

	JQueryCollection.prototype = proto;

	function jQuery(selector, context) {
		if (typeof selector === "function") {
			document.addEventListener("DOMContentLoaded", selector);
			return new JQueryCollection([document]);
		}
		return new JQueryCollection(toElements(selector, context));
	}

	jQuery.fn = proto;
	jQuery.extend = (...args) => {
		let start = 1;
		let target = args[0];
		if (typeof target === "boolean") {
			target = args[1] || {};
			start = 2;
		}
		target = target || {};
		for (let i = start; i < args.length; i += 1) {
			const src = args[i];
			if (!src || typeof src !== "object") continue;
			const keys = Object.keys(src);
			for (let k = 0; k < keys.length; k += 1) {
				target[keys[k]] = src[keys[k]];
			}
		}
		return target;
	};
	jQuery.each = (collection, fn) => {
		if (Array.isArray(collection) || isPlainArrayLike(collection)) {
			for (let i = 0; i < collection.length; i += 1) {
				if (fn.call(collection[i], i, collection[i]) === false) break;
			}
		} else if (collection && typeof collection === "object") {
			const keys = Object.keys(collection);
			for (let k = 0; k < keys.length; k += 1) {
				const key = keys[k];
				if (fn.call(collection[key], key, collection[key]) === false) break;
			}
		}
		return collection;
	};
	jQuery.isArray = Array.isArray;
	jQuery.Deferred = () => {
		let resolveFn;
		let rejectFn;
		let state = "pending";
		const promise = new Promise((resolve, reject) => {
			resolveFn = resolve;
			rejectFn = reject;
		});
		const deferred = {
			state: () => state,
			resolve: (value) => {
				state = "resolved";
				resolveFn(value);
				return deferred;
			},
			reject: (reason) => {
				state = "rejected";
				rejectFn(reason);
				return deferred;
			},
			promise: () => promise,
			done: (cb) => {
				promise.then(cb);
				return deferred;
			},
			fail: (cb) => {
				promise.catch(cb);
				return deferred;
			},
			always: (cb) => {
				promise.finally(cb);
				return deferred;
			},
		};
		return deferred;
	};
	jQuery.when = (...args) => Promise.all(args);

	global.jQuery = jQuery;
	global.$ = jQuery;
})(window);
