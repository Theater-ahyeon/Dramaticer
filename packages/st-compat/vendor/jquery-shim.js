((global) => {
	if (typeof global.jQuery === "function" && typeof global.$ === "function") {
		return;
	}

	const realParent = (() => {
		try {
			return global.parent;
		} catch (_err) {
			return null;
		}
	})();
	const realTop = (() => {
		try {
			return global.top;
		} catch (_err) {
			return null;
		}
	})();

	function isWindowLike(obj) {
		if (!obj || typeof obj !== "object") return false;
		if (obj === global || obj === realParent || obj === realTop) return true;
		if (global.__stParentShim && obj === global.__stParentShim) return true;
		try {
			return Boolean(obj.isVirtualParent);
		} catch (_err) {
			return false;
		}
	}

	function normalizeWindowTarget(obj) {
		if (obj === realParent || obj === realTop) {
			return global.__stParentShim || global;
		}
		return obj;
	}

	function isPlainArrayLike(obj) {
		if (!obj || typeof obj !== "object") return false;
		if (Array.isArray(obj)) return true;
		if (isWindowLike(obj) || obj === global.document || obj.nodeType)
			return false;
		return typeof obj.length === "number" && obj.length >= 0;
	}

	function isPlainPropsObject(obj) {
		if (!obj || typeof obj !== "object") return false;
		if (
			Array.isArray(obj) ||
			obj instanceof JQueryCollection ||
			obj === document ||
			isWindowLike(obj) ||
			obj.nodeType ||
			typeof obj.querySelectorAll === "function"
		) {
			return false;
		}
		return true;
	}

	const BOOL_PROPS = {
		checked: 1,
		disabled: 1,
		selected: 1,
		readOnly: 1,
		readonly: 1,
		multiple: 1,
		hidden: 1,
	};

	const DIRECT_PROP_METHODS = {
		html: 1,
		text: 1,
		val: 1,
		css: 1,
		data: 1,
		addClass: 1,
		click: 1,
		dblclick: 1,
		change: 1,
		input: 1,
		submit: 1,
		focus: 1,
		blur: 1,
		keydown: 1,
		keyup: 1,
		mousedown: 1,
		mouseup: 1,
		mousemove: 1,
		mouseenter: 1,
		mouseleave: 1,
	};

	function applyElementProps(nodes, props) {
		if (!nodes.length || !isPlainPropsObject(props)) return;
		const $nodes = new JQueryCollection(nodes);
		const keys = Object.keys(props);
		for (let i = 0; i < keys.length; i += 1) {
			const key = keys[i];
			const val = props[key];
			if (key === "class" || key === "className") {
				$nodes.attr("class", val);
			} else if (key === "attr" && isPlainPropsObject(val)) {
				$nodes.attr(val);
			} else if (key === "on" && isPlainPropsObject(val)) {
				const evtKeys = Object.keys(val);
				for (let k = 0; k < evtKeys.length; k += 1) {
					$nodes.on(evtKeys[k], val[evtKeys[k]]);
				}
			} else if (
				DIRECT_PROP_METHODS[key] &&
				typeof $nodes[key] === "function"
			) {
				$nodes[key](val);
			} else if (BOOL_PROPS[key]) {
				const propName = key === "readonly" ? "readOnly" : key;
				$nodes.prop(propName, Boolean(val));
				if (val) $nodes.attr(key.toLowerCase(), "");
				else $nodes.removeAttr(key.toLowerCase());
			} else {
				$nodes.attr(key, val);
			}
		}
	}

	function queryInContext(selector, context) {
		if (context instanceof JQueryCollection) {
			const out = [];
			for (let i = 0; i < context.length; i += 1) {
				const root = context[i];
				if (!root?.querySelectorAll) continue;
				try {
					const found = root.querySelectorAll(selector);
					for (let j = 0; j < found.length; j += 1) {
						if (out.indexOf(found[j]) === -1) out.push(found[j]);
					}
				} catch (_err) {}
			}
			return out;
		}
		const root = context?.querySelectorAll ? context : document;
		try {
			return Array.prototype.slice.call(root.querySelectorAll(selector));
		} catch (_error) {
			return [];
		}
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
				const created = Array.prototype.slice.call(tpl.content.children);
				if (isPlainPropsObject(context)) {
					applyElementProps(created, context);
				}
				return created;
			}
			return queryInContext(trimmed, context);
		}
		if (selector instanceof JQueryCollection) {
			return selector.get();
		}
		if (isWindowLike(selector)) {
			return [normalizeWindowTarget(selector)];
		}
		if (selector.nodeType || selector === document) {
			return [selector];
		}
		if (isPlainArrayLike(selector)) {
			return Array.prototype.slice.call(selector);
		}
		return [];
	}

	function toDomNodes(content) {
		if (content === null || content === undefined || content === false) {
			return [];
		}
		if (typeof content === "string") {
			if (content.length === 0) return [];
			if (content.indexOf("<") !== -1 && content.indexOf(">") !== -1) {
				const tpl = document.createElement("template");
				tpl.innerHTML = content;
				return Array.prototype.slice.call(tpl.content.childNodes);
			}
			return [document.createTextNode(content)];
		}
		if (typeof content === "number") {
			return [document.createTextNode(String(content))];
		}
		if (content instanceof JQueryCollection) {
			return content.get().filter((n) => n?.nodeType);
		}
		if (content.nodeType) {
			return [content];
		}
		if (Array.isArray(content) || isPlainArrayLike(content)) {
			const out = [];
			for (let i = 0; i < content.length; i += 1) {
				const sub = toDomNodes(content[i]);
				for (let j = 0; j < sub.length; j += 1) out.push(sub[j]);
			}
			return out;
		}
		return [];
	}

	function collectArgNodes(args) {
		const out = [];
		for (let i = 0; i < args.length; i += 1) {
			const sub = toDomNodes(args[i]);
			for (let j = 0; j < sub.length; j += 1) out.push(sub[j]);
		}
		return out;
	}

	function parseEventSpec(spec) {
		const parts = String(spec || "").split(".");
		const type = parts[0] || "";
		const namespaces = parts.slice(1).filter(Boolean);
		return { type, namespaces };
	}

	const eventRegistry = new WeakMap();
	const triggerDepthRegistry = new WeakMap();

	function addBoundEvent(el, type, namespaces, origHandler, wrapped) {
		if (!el || typeof el.addEventListener !== "function") return;
		let list = eventRegistry.get(el);
		if (!list) {
			list = [];
			eventRegistry.set(el, list);
		}
		list.push({ type, namespaces, origHandler, wrapped });
		el.addEventListener(type, wrapped);
	}

	function removeBoundEvents(el, type, namespaces, handler) {
		if (!el || typeof el.removeEventListener !== "function") return;
		const list = eventRegistry.get(el);
		if (!list || list.length === 0) return;
		const kept = [];
		for (let i = 0; i < list.length; i += 1) {
			const entry = list[i];
			const typeMatch = !type || entry.type === type;
			let nsMatch = true;
			if (namespaces && namespaces.length > 0) {
				for (let n = 0; n < namespaces.length; n += 1) {
					if (entry.namespaces.indexOf(namespaces[n]) === -1) {
						nsMatch = false;
						break;
					}
				}
			}
			const handlerMatch =
				!handler || entry.origHandler === handler || entry.wrapped === handler;
			if (typeMatch && nsMatch && handlerMatch) {
				el.removeEventListener(entry.type, entry.wrapped);
			} else {
				kept.push(entry);
			}
		}
		eventRegistry.set(el, kept);
	}

	function toCssUnit(val) {
		if (typeof val === "number") return `${val}px`;
		const s = String(val);
		return /^-?\d+(?:\.\d+)?$/.test(s.trim()) ? `${s.trim()}px` : s;
	}

	function measureDimension(el, dim, mode) {
		if (!el) return 0;
		if (isWindowLike(el)) {
			return dim === "width" ? global.innerWidth || 0 : global.innerHeight || 0;
		}
		if (el === document) {
			const de = document.documentElement;
			return dim === "width"
				? Math.max(de?.scrollWidth || 0, global.innerWidth || 0)
				: Math.max(de?.scrollHeight || 0, global.innerHeight || 0);
		}
		const rect =
			typeof el.getBoundingClientRect === "function"
				? el.getBoundingClientRect()
				: null;
		let base = rect
			? dim === "width"
				? rect.width
				: rect.height
			: dim === "width"
				? el.offsetWidth || 0
				: el.offsetHeight || 0;
		const cs =
			typeof global.getComputedStyle === "function" && el.nodeType === 1
				? global.getComputedStyle(el)
				: null;
		if (mode === "outerMargin" && cs) {
			const m1 =
				Number.parseFloat(dim === "width" ? cs.marginLeft : cs.marginTop) || 0;
			const m2 =
				Number.parseFloat(dim === "width" ? cs.marginRight : cs.marginBottom) ||
				0;
			return base + m1 + m2;
		}
		if (mode === "inner" && cs) {
			const b1 =
				Number.parseFloat(
					dim === "width" ? cs.borderLeftWidth : cs.borderTopWidth,
				) || 0;
			const b2 =
				Number.parseFloat(
					dim === "width" ? cs.borderRightWidth : cs.borderBottomWidth,
				) || 0;
			return Math.max(0, base - b1 - b2);
		}
		if (mode === "content" && cs) {
			const b1 =
				Number.parseFloat(
					dim === "width" ? cs.borderLeftWidth : cs.borderTopWidth,
				) || 0;
			const b2 =
				Number.parseFloat(
					dim === "width" ? cs.borderRightWidth : cs.borderBottomWidth,
				) || 0;
			const p1 =
				Number.parseFloat(dim === "width" ? cs.paddingLeft : cs.paddingTop) ||
				0;
			const p2 =
				Number.parseFloat(
					dim === "width" ? cs.paddingRight : cs.paddingBottom,
				) || 0;
			base = Math.max(0, base - b1 - b2 - p1 - p2);
		}
		return base;
	}

	function matchesSelector(el, selectorOrFn, index) {
		if (!el) return false;
		if (typeof selectorOrFn === "function") {
			return Boolean(selectorOrFn.call(el, index || 0, el));
		}
		if (selectorOrFn instanceof JQueryCollection) {
			return selectorOrFn.get().indexOf(el) !== -1;
		}
		if (selectorOrFn?.nodeType) {
			return el === selectorOrFn;
		}
		if (typeof selectorOrFn === "string") {
			if (selectorOrFn === ":visible") {
				if (el.nodeType !== 1) return false;
				const cs = global.getComputedStyle
					? global.getComputedStyle(el)
					: el.style;
				return cs?.display !== "none" && cs?.visibility !== "hidden";
			}
			if (selectorOrFn === ":hidden") {
				return !matchesSelector(el, ":visible", index);
			}
			if (selectorOrFn === ":checked") return Boolean(el.checked);
			if (selectorOrFn === ":disabled") return Boolean(el.disabled);
			try {
				return Boolean(el.matches?.(selectorOrFn));
			} catch (_err) {
				return false;
			}
		}
		return false;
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
		toArray() {
			return this.get();
		},
		slice(...args) {
			return new JQueryCollection(this.get().slice(...args));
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
		index(selector) {
			if (!this[0]) return -1;
			if (selector === undefined) {
				const p = this[0].parentElement;
				if (!p) return -1;
				return Array.prototype.indexOf.call(p.children, this[0]);
			}
			if (typeof selector === "string") {
				return toElements(selector).indexOf(this[0]);
			}
			const target =
				selector instanceof JQueryCollection ? selector[0] : selector;
			return this.get().indexOf(target);
		},
		add(selector, context) {
			const out = this.get();
			const extra = toElements(selector, context);
			for (let i = 0; i < extra.length; i += 1) {
				if (out.indexOf(extra[i]) === -1) out.push(extra[i]);
			}
			return new JQueryCollection(out);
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
					if (!selector || matchesSelector(kids[j], selector, j)) {
						out.push(kids[j]);
					}
				}
			}
			return new JQueryCollection(out);
		},
		contents() {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const el = this[i];
				if (el?.tagName === "IFRAME" && el.contentDocument) {
					out.push(el.contentDocument);
				} else if (el?.childNodes) {
					for (let j = 0; j < el.childNodes.length; j += 1) {
						out.push(el.childNodes[j]);
					}
				}
			}
			return new JQueryCollection(out);
		},
		parent(selector) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const p = this[i]?.parentElement;
				if (
					p &&
					(!selector || matchesSelector(p, selector, i)) &&
					out.indexOf(p) === -1
				) {
					out.push(p);
				}
			}
			return new JQueryCollection(out);
		},
		parents(selector) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				let cur = this[i]?.parentElement;
				while (cur) {
					if (
						(!selector || matchesSelector(cur, selector, 0)) &&
						out.indexOf(cur) === -1
					) {
						out.push(cur);
					}
					cur = cur.parentElement;
				}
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
		siblings(selector) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const el = this[i];
				const p = el?.parentElement;
				if (!p) continue;
				for (let j = 0; j < p.children.length; j += 1) {
					const sib = p.children[j];
					if (
						sib !== el &&
						(!selector || matchesSelector(sib, selector, j)) &&
						out.indexOf(sib) === -1
					) {
						out.push(sib);
					}
				}
			}
			return new JQueryCollection(out);
		},
		next(selector) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const n = this[i]?.nextElementSibling;
				if (
					n &&
					(!selector || matchesSelector(n, selector, i)) &&
					out.indexOf(n) === -1
				) {
					out.push(n);
				}
			}
			return new JQueryCollection(out);
		},
		prev(selector) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const p = this[i]?.previousElementSibling;
				if (
					p &&
					(!selector || matchesSelector(p, selector, i)) &&
					out.indexOf(p) === -1
				) {
					out.push(p);
				}
			}
			return new JQueryCollection(out);
		},
		filter(selectorOrFn) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				if (matchesSelector(this[i], selectorOrFn, i)) out.push(this[i]);
			}
			return new JQueryCollection(out);
		},
		not(selectorOrFn) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				if (!matchesSelector(this[i], selectorOrFn, i)) out.push(this[i]);
			}
			return new JQueryCollection(out);
		},
		has(selector) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				const el = this[i];
				if (typeof selector === "string") {
					if (el?.querySelector?.(selector)) out.push(el);
				} else if (selector?.nodeType && el?.contains?.(selector)) {
					out.push(el);
				}
			}
			return new JQueryCollection(out);
		},
		is(selectorOrFn) {
			for (let i = 0; i < this.length; i += 1) {
				if (matchesSelector(this[i], selectorOrFn, i)) return true;
			}
			return false;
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
						const v = name[keys[k]];
						if (v === null || v === undefined || v === false) {
							this.removeAttribute?.(keys[k]);
						} else {
							this.setAttribute?.(keys[k], String(v));
						}
					}
				});
			}
			if (rest.length === 0) {
				return this[0]?.getAttribute ? this[0].getAttribute(name) : undefined;
			}
			const value = rest[0];
			return this.each(function () {
				if (value === null || value === undefined || value === false)
					this.removeAttribute?.(name);
				else this.setAttribute?.(name, String(value));
			});
		},
		removeAttr(name) {
			const parts = String(name || "")
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			return this.each(function () {
				for (let i = 0; i < parts.length; i += 1) {
					this.removeAttribute?.(parts[i]);
				}
			});
		},
		prop(name, ...rest) {
			if (typeof name === "object" && name !== null) {
				const keys = Object.keys(name);
				return this.each(function () {
					for (let k = 0; k < keys.length; k += 1) {
						this[keys[k]] = name[keys[k]];
					}
				});
			}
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
			if (key === undefined) {
				return Object.assign({}, this[0].dataset);
			}
			if (typeof key === "object" && key !== null) {
				const keys = Object.keys(key);
				return this.each(function () {
					if (!this.dataset) return;
					for (let k = 0; k < keys.length; k += 1) {
						this.dataset[keys[k]] = String(key[keys[k]]);
					}
				});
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
			if (names === undefined) {
				return this.each(function () {
					if (typeof this.className === "string") this.className = "";
				});
			}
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
			const setOne = (el, key, val) => {
				if (!el?.style) return;
				const str = val === null || val === undefined ? "" : String(val);
				if (key.indexOf("--") === 0 || key.indexOf("-") !== -1) {
					if (str === "") el.style.removeProperty(key);
					else el.style.setProperty(key, str);
				} else {
					el.style[key] = str;
				}
			};
			if (typeof prop === "object" && prop !== null) {
				const keys = Object.keys(prop);
				return this.each(function () {
					for (let i = 0; i < keys.length; i += 1) {
						setOne(this, keys[i], prop[keys[i]]);
					}
				});
			}
			if (rest.length === 0) {
				if (!this[0]) return "";
				const cs = global.getComputedStyle
					? global.getComputedStyle(this[0])
					: this[0].style;
				if (!cs) return "";
				if (typeof prop === "string" && prop.indexOf("-") !== -1) {
					return cs.getPropertyValue ? cs.getPropertyValue(prop) || "" : "";
				}
				return cs[prop] || "";
			}
			const value = rest[0];
			return this.each(function () {
				setOne(this, prop, value);
			});
		},
		width(...args) {
			if (args.length === 0)
				return measureDimension(this[0], "width", "content");
			const val = toCssUnit(args[0]);
			return this.each(function () {
				if (this.style) this.style.width = val;
			});
		},
		height(...args) {
			if (args.length === 0)
				return measureDimension(this[0], "height", "content");
			const val = toCssUnit(args[0]);
			return this.each(function () {
				if (this.style) this.style.height = val;
			});
		},
		innerWidth() {
			return measureDimension(this[0], "width", "inner");
		},
		innerHeight() {
			return measureDimension(this[0], "height", "inner");
		},
		outerWidth(includeMargin) {
			return measureDimension(
				this[0],
				"width",
				includeMargin ? "outerMargin" : "outer",
			);
		},
		outerHeight(includeMargin) {
			return measureDimension(
				this[0],
				"height",
				includeMargin ? "outerMargin" : "outer",
			);
		},
		offset() {
			if (!this[0]?.getBoundingClientRect) return { top: 0, left: 0 };
			const r = this[0].getBoundingClientRect();
			return {
				top: r.top + (global.scrollY || 0),
				left: r.left + (global.scrollX || 0),
			};
		},
		position() {
			if (!this[0]) return { top: 0, left: 0 };
			return {
				top: this[0].offsetTop || 0,
				left: this[0].offsetLeft || 0,
			};
		},
		scrollTop(...args) {
			if (args.length === 0) {
				if (!this[0]) return 0;
				if (isWindowLike(this[0]) || this[0] === document) {
					return global.scrollY || document.documentElement?.scrollTop || 0;
				}
				return this[0].scrollTop || 0;
			}
			const val = Number(args[0]) || 0;
			return this.each(function () {
				if (isWindowLike(this) || this === document) {
					global.scrollTo?.(global.scrollX || 0, val);
				} else {
					this.scrollTop = val;
				}
			});
		},
		scrollLeft(...args) {
			if (args.length === 0) {
				if (!this[0]) return 0;
				if (isWindowLike(this[0]) || this[0] === document) {
					return global.scrollX || document.documentElement?.scrollLeft || 0;
				}
				return this[0].scrollLeft || 0;
			}
			const val = Number(args[0]) || 0;
			return this.each(function () {
				if (isWindowLike(this) || this === document) {
					global.scrollTo?.(val, global.scrollY || 0);
				} else {
					this.scrollLeft = val;
				}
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
		fadeIn(dur, easing, cb) {
			const done =
				typeof dur === "function"
					? dur
					: dur && typeof dur === "object" && typeof dur.complete === "function"
						? dur.complete
						: typeof easing === "function"
							? easing
							: cb;
			this.show();
			if (typeof done === "function")
				this.each(function () {
					done.call(this);
				});
			return this;
		},
		fadeOut(dur, easing, cb) {
			const done =
				typeof dur === "function"
					? dur
					: dur && typeof dur === "object" && typeof dur.complete === "function"
						? dur.complete
						: typeof easing === "function"
							? easing
							: cb;
			this.hide();
			if (typeof done === "function")
				this.each(function () {
					done.call(this);
				});
			return this;
		},
		slideDown(dur, easing, cb) {
			return this.fadeIn(dur, easing, cb);
		},
		slideUp(dur, easing, cb) {
			return this.fadeOut(dur, easing, cb);
		},
		animate(props, dur, easing, cb) {
			const done =
				typeof dur === "function"
					? dur
					: dur && typeof dur === "object" && typeof dur.complete === "function"
						? dur.complete
						: typeof easing === "function"
							? easing
							: cb;
			if (isPlainPropsObject(props)) {
				this.css(props);
			}
			if (typeof done === "function")
				this.each(function () {
					done.call(this);
				});
			return this;
		},
		stop() {
			return this;
		},
		append(...args) {
			const nodes = collectArgNodes(args);
			return this.each(function (index) {
				for (let i = 0; i < nodes.length; i += 1) {
					const node = index === 0 ? nodes[i] : nodes[i].cloneNode(true);
					this.appendChild?.(node);
				}
			});
		},
		prepend(...args) {
			const nodes = collectArgNodes(args);
			return this.each(function (index) {
				for (let i = nodes.length - 1; i >= 0; i -= 1) {
					const node = index === 0 ? nodes[i] : nodes[i].cloneNode(true);
					this.insertBefore?.(node, this.firstChild);
				}
			});
		},
		appendTo(target) {
			jQuery(target).append(this);
			return this;
		},
		prependTo(target) {
			jQuery(target).prepend(this);
			return this;
		},
		after(...args) {
			const nodes = collectArgNodes(args);
			return this.each(function (index) {
				const p = this.parentNode;
				if (!p) return;
				const next = this.nextSibling;
				for (let i = 0; i < nodes.length; i += 1) {
					const node = index === 0 ? nodes[i] : nodes[i].cloneNode(true);
					p.insertBefore(node, next);
				}
			});
		},
		before(...args) {
			const nodes = collectArgNodes(args);
			return this.each(function (index) {
				const p = this.parentNode;
				if (!p) return;
				for (let i = 0; i < nodes.length; i += 1) {
					const node = index === 0 ? nodes[i] : nodes[i].cloneNode(true);
					p.insertBefore(node, this);
				}
			});
		},
		insertAfter(target) {
			jQuery(target).after(this);
			return this;
		},
		insertBefore(target) {
			jQuery(target).before(this);
			return this;
		},
		replaceWith(content) {
			const nodes = toDomNodes(content);
			return this.each(function (index) {
				const p = this.parentNode;
				if (!p) return;
				for (let i = 0; i < nodes.length; i += 1) {
					const node = index === 0 ? nodes[i] : nodes[i].cloneNode(true);
					p.insertBefore(node, this);
				}
				p.removeChild(this);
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
		detach() {
			return this.remove();
		},
		clone(deep) {
			const out = [];
			for (let i = 0; i < this.length; i += 1) {
				if (this[i]?.cloneNode) out.push(this[i].cloneNode(deep !== false));
			}
			return new JQueryCollection(out);
		},
		on(events, selectorOrFn, maybeFn) {
			if (typeof events === "object" && events !== null) {
				const keys = Object.keys(events);
				for (let k = 0; k < keys.length; k += 1) {
					this.on(keys[k], selectorOrFn, events[keys[k]]);
				}
				return this;
			}
			const typeList = String(events || "")
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			const delegated = typeof selectorOrFn === "string";
			const handler = delegated ? maybeFn : selectorOrFn;
			if (typeof handler !== "function") return this;
			return this.each(function () {
				for (let i = 0; i < typeList.length; i += 1) {
					const { type, namespaces } = parseEventSpec(typeList[i]);
					if (!type) continue;
					const wrapped = delegated
						? (event) => {
								const target = event.target?.closest
									? event.target.closest(selectorOrFn)
									: null;
								if (target && this.contains?.(target))
									handler.call(target, event);
							}
						: (event) => {
								handler.call(this, event);
							};
					addBoundEvent(this, type, namespaces, handler, wrapped);
				}
			});
		},
		off(events, selectorOrFn, maybeFn) {
			if (events === undefined) {
				return this.each(function () {
					removeBoundEvents(this, "", [], null);
				});
			}
			const handler =
				typeof selectorOrFn === "function" ? selectorOrFn : maybeFn;
			const typeList = String(events || "")
				.trim()
				.split(/\s+/)
				.filter(Boolean);
			return this.each(function () {
				for (let i = 0; i < typeList.length; i += 1) {
					const { type, namespaces } = parseEventSpec(typeList[i]);
					removeBoundEvents(this, type, namespaces, handler || null);
				}
			});
		},
		hover(fnOver, fnOut) {
			if (typeof fnOver === "function") this.on("mouseenter", fnOver);
			if (typeof fnOut === "function") this.on("mouseleave", fnOut);
			else if (typeof fnOver === "function") this.on("mouseleave", fnOver);
			return this;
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
					this.dispatchEvent?.(evt);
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
				addBoundEvent(this, "load", [], fn, fn);
				if (
					(isWindowLike(this) || this === global.document) &&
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
		"mousedown",
		"mouseup",
		"mousemove",
		"mouseenter",
		"mouseleave",
		"touchstart",
		"touchmove",
		"touchend",
		"contextmenu",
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
	jQuery.fn.extend = (obj) => {
		if (obj && typeof obj === "object") {
			Object.assign(proto, obj);
		}
		return proto;
	};
	jQuery.noop = () => {};
	jQuery.trim = (str) =>
		str === null || str === undefined ? "" : String(str).trim();
	jQuery.isFunction = (fn) => typeof fn === "function";
	jQuery.isPlainObject = (obj) => {
		if (!obj || typeof obj !== "object") return false;
		const p = Object.getPrototypeOf(obj);
		return p === null || p === Object.prototype;
	};
	jQuery.inArray = (val, arr, fromIndex) =>
		Array.isArray(arr) ? arr.indexOf(val, fromIndex) : -1;
	jQuery.grep = (arr, fn, invert) => {
		if (!Array.isArray(arr)) return [];
		const out = [];
		for (let i = 0; i < arr.length; i += 1) {
			const match = Boolean(fn(arr[i], i));
			if (invert ? !match : match) out.push(arr[i]);
		}
		return out;
	};
	jQuery.map = (collection, fn) => {
		const out = [];
		if (Array.isArray(collection) || isPlainArrayLike(collection)) {
			for (let i = 0; i < collection.length; i += 1) {
				const res = fn(collection[i], i);
				if (res !== null && res !== undefined) {
					if (Array.isArray(res)) out.push(...res);
					else out.push(res);
				}
			}
		} else if (collection && typeof collection === "object") {
			const keys = Object.keys(collection);
			for (let k = 0; k < keys.length; k += 1) {
				const res = fn(collection[keys[k]], keys[k]);
				if (res !== null && res !== undefined) {
					if (Array.isArray(res)) out.push(...res);
					else out.push(res);
				}
			}
		}
		return out;
	};
	jQuery.parseHTML = (html) => toDomNodes(String(html || ""));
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
