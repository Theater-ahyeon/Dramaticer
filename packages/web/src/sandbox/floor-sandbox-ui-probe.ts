/** 沙箱内部可见 UI 探测、悬浮入口提取与冻结前零 JS 静态快照采集片段。 */
export const FLOOR_SANDBOX_UI_PROBE_SHIM = `	var lastUiMounted = null;
	var lastWidgetsSig = "[]";
	var WIDGET_IGNORED_IDS = { "floor-root": 1, "toast-container": 1, "st-toast-container": 1 };
	var WIDGET_IGNORED_ID_RE = /(?:svg-?filter|lightbox|backdrop|cg-root|mask|overlay-bg|modal-bg|^wxhl\\d+-root$)/i;
	function hasVisibleNonVirtualDescendant(container, ignoredTags) {
		var sub = container.querySelectorAll ? container.querySelectorAll(":not([data-st-virtual-dom='true'])") : [];
		for (var i = 0; i < sub.length; i += 1) {
			var node = sub[i];
			if (!node || ignoredTags[node.tagName]) continue;
			if (node.style && node.style.display === "none") continue;
			return true;
		}
		return false;
	}
	function hasMountedVisibleUi() {
		var ignoredTags = { SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, TEMPLATE: 1 };
		var hostRoot = document.getElementById("st-host-root");
		if (hostRoot) {
			var hostKids = hostRoot.children || [];
			for (var i = 0; i < hostKids.length; i += 1) {
				var el = hostKids[i];
				if (!el || ignoredTags[el.tagName]) continue;
				if (el.getAttribute && el.getAttribute("data-st-virtual-dom") === "true") continue;
				if (el.style && el.style.display === "none") continue;
				return true;
			}
			if (typeof hostRoot.textContent === "string" && hostRoot.textContent.trim().length > 0) {
				return true;
			}
		}
		var bodyKids = document.body ? document.body.children || [] : [];
		for (var j = 0; j < bodyKids.length; j += 1) {
			var child = bodyKids[j];
			if (!child || ignoredTags[child.tagName] || WIDGET_IGNORED_IDS[child.id]) continue;
			if (child.getAttribute && child.getAttribute("data-st-virtual-dom") === "true") {
				if (child.id === "sheld") {
					var sheldKids = child.children || [];
					for (var k = 0; k < sheldKids.length; k += 1) {
						var sk = sheldKids[k];
						if (!sk || ignoredTags[sk.tagName]) continue;
						if (sk.id === "chat" && sk.style && sk.style.display !== "none") {
							if (hasVisibleNonVirtualDescendant(sk, ignoredTags)) return true;
							continue;
						}
						if (sk.id === "form_sheld") {
							if (hasVisibleNonVirtualDescendant(sk, ignoredTags)) return true;
							continue;
						}
						if (sk.getAttribute && sk.getAttribute("data-st-virtual-dom") === "true") continue;
						if (sk.style && sk.style.display === "none") continue;
						return true;
					}
				}
				continue;
			}
			if (child.style && child.style.display === "none") continue;
			return true;
		}
		var htmlKids = document.documentElement ? document.documentElement.children || [] : [];
		for (var h = 0; h < htmlKids.length; h += 1) {
			var hk = htmlKids[h];
			if (!hk || hk.tagName === "HEAD" || hk.tagName === "BODY" || ignoredTags[hk.tagName]) continue;
			if (hk.style && hk.style.display === "none") continue;
			if ((hk.children && hk.children.length > 0) || (typeof hk.textContent === "string" && hk.textContent.trim().length > 0)) {
				return true;
			}
		}
		return false;
	}
	function inferWidgetLabel(el, fallbackId) {
		var raw =
			(el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("data-label"))) ||
			"";
		if (!raw && typeof el.querySelector === "function") {
			var heading = el.querySelector("h1,h2,h3,.title,[class*='title'],[class*='header']");
			if (heading && typeof heading.textContent === "string") raw = heading.textContent;
		}
		if (!raw && typeof el.textContent === "string") {
			raw = el.textContent;
		}
		var cleaned = String(raw || "").replace(/[\\r\\n\\t]+/g, " ").replace(/\\s{2,}/g, " ").trim();
		cleaned = cleaned.replace(/[（(][^）)]{4,}[）)]/g, "").trim();
		if (cleaned.length >= 1 && cleaned.length <= 12) return cleaned;
		if (cleaned.length > 12) {
			var firstToken = cleaned.split(/[|·\\-–—•:：]/)[0].trim();
			if (firstToken.length >= 1 && firstToken.length <= 12) return firstToken;
		}
		var idLower = String(fallbackId || "").toLowerCase();
		if (idLower.indexOf("forum") >= 0) return "论坛";
		if (idLower.indexOf("mobile") >= 0 || idLower.indexOf("phone") >= 0) return "手机";
		if (idLower.indexOf("dock") >= 0) return "扩展面板";
		if (idLower.indexOf("terminal") >= 0 || idLower.indexOf("panel") >= 0) return "控制面板";
		return "原卡浮件";
	}
	function collectFloatingWidgets() {
		var ignoredTags = { SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, TEMPLATE: 1, SVG: 1 };
		var candidates = [];
		var bodyKids = document.body ? document.body.children || [] : [];
		for (var i = 0; i < bodyKids.length; i += 1) {
			var child = bodyKids[i];
			if (!child || ignoredTags[child.tagName] || WIDGET_IGNORED_IDS[child.id]) continue;
			if (child.getAttribute && child.getAttribute("data-st-virtual-dom") === "true") {
				if (child.id === "sheld") {
					var sheldKids = child.children || [];
					for (var k = 0; k < sheldKids.length; k += 1) {
						var sk = sheldKids[k];
						if (!sk || ignoredTags[sk.tagName] || sk.id === "chat" || sk.id === "form_sheld") continue;
						if (sk.getAttribute && sk.getAttribute("data-st-virtual-dom") === "true") continue;
						candidates.push(sk);
					}
				}
				continue;
			}
			candidates.push(child);
		}
		var widgets = [];
		var seen = Object.create(null);
		for (var c = 0; c < candidates.length && widgets.length < 6; c += 1) {
			var node = candidates[c];
			if (node.style && (node.style.display === "none" || node.style.visibility === "hidden" || node.style.opacity === "0")) continue;
			if (typeof window.getComputedStyle === "function") {
				try {
					var cs = window.getComputedStyle(node);
					if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0" || cs.pointerEvents === "none") continue;
				} catch (_ignored) {}
			}
			var wid = node.id || (node.getAttribute && node.getAttribute("data-st-widget-id")) || ("st-widget-" + (c + 1));
			if (WIDGET_IGNORED_ID_RE.test(wid)) continue;
			if (!node.id && node.setAttribute) {
				try { node.setAttribute("data-st-widget-id", wid); } catch (_ignored) {}
			}
			if (seen[wid]) continue;
			seen[wid] = 1;
			var label = inferWidgetLabel(node, wid);
			if (label === "原卡浮件" && !/(?:btn|orb|handle|dock|panel|terminal|mobile|phone|forum)/i.test(wid)) continue;
			var badgeEl = typeof node.querySelector === "function" ? node.querySelector(".badge,[class*='badge'],[class*='count']") : null;
			var badge = badgeEl && typeof badgeEl.textContent === "string" ? badgeEl.textContent.trim().slice(0, 8) : "";
			widgets.push(badge ? { id: wid, label: label, badge: badge } : { id: wid, label: label });
		}
		return widgets;
	}
	function postFrozenSnapshot() {
		try {
			var floorEl = document.getElementById("floor-root");
			if (!floorEl) return;
			var cloneRoot = floorEl.cloneNode(true);
			var scripts = cloneRoot.querySelectorAll ? cloneRoot.querySelectorAll("script,iframe,object,embed") : [];
			for (var s = 0; s < scripts.length; s += 1) {
				if (scripts[s] && scripts[s].parentNode) scripts[s].parentNode.removeChild(scripts[s]);
			}
			var html = String(cloneRoot.innerHTML || "");
			if (html.length === 0 || html.length > 480000) return;
			var rect = typeof floorEl.getBoundingClientRect === "function" ? floorEl.getBoundingClientRect() : null;
			var height = Math.ceil(Math.max(floorEl.scrollHeight || 0, rect ? rect.height : 0, 1));
			post({ type: "floor:snapshot", html: html, height: height });
		} catch (_ignored) {}
	}
	function reportVisibleUi() {
		if (typeof window.__stRevealChatUi === "function") {
			try { window.__stRevealChatUi(); } catch (_ignored) {}
		}
		var mounted = hasMountedVisibleUi();
		if (mounted !== lastUiMounted) {
			lastUiMounted = mounted;
			post({ type: "floor:ui-mounted", mounted: mounted });
		}
		var widgets = collectFloatingWidgets();
		var wSig = JSON.stringify(widgets);
		if (wSig !== lastWidgetsSig) {
			lastWidgetsSig = wSig;
			post({ type: "floor:floating-widgets", widgets: widgets });
		}
	}`;
