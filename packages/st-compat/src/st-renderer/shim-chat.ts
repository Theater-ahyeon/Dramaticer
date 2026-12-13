// 酒馆沙箱垫片：聊天楼层窗口查询、虚拟酒馆 DOM 镜像（#sheld/#chat/.mes）与楼层写回桥接。

export function buildShimChatRuntime(): string {
	return String.raw`	function resolveIndex(index, len) {
		return index < 0 ? len + index : index;
	}
	function resolveRange(range, len) {
		if (len === 0) return [0, -1];
		if (range === undefined || range === null) return [0, len - 1];
		if (typeof range === "number") {
			if (range <= 0) return [0, -1];
			return [Math.max(0, len - range), len - 1];
		}
		if (typeof range === "string") {
			var text = range.trim();
			if (text === "latest") return [len - 1, len - 1];
			var match = /^(-?\d+)-(-?\d+|latest)$/.exec(text);
			if (match !== null) {
				var start = resolveIndex(Number(match[1]), len);
				var end = match[2] === "latest" ? len - 1 : resolveIndex(Number(match[2]), len);
				return [Math.max(0, start), Math.min(len - 1, end)];
			}
			var single = Number(text);
			if (Number.isInteger(single)) {
				var idx = resolveIndex(single, len);
				return [idx, idx];
			}
		}
		if (isObject(range)) {
			var s = range.start === undefined ? 0 : resolveIndex(range.start, len);
			var e = range.end === undefined ? len - 1 : resolveIndex(range.end, len);
			return [Math.max(0, s), Math.min(len - 1, e)];
		}
		return [0, len - 1];
	}
	var messageExtrasCache = Object.create(null);
	var messageVarsCache = Object.create(null);
	function ensureMessageExtras(messageId) {
		var key = String(messageId);
		if (!isObject(messageExtrasCache[key])) {
			messageExtrasCache[key] = {};
		}
		return messageExtrasCache[key];
	}
	function toStChatMessage(item) {
		var isUser = item.role === "user";
		var isSystem = item.role === "system";
		var msgId = item.message_id;
		var key = String(msgId);
		var msgObj = {
			message_id: msgId,
			nodeId: item.nodeId || "",
			role: item.role,
			name: item.name,
			message: item.message,
			mes: item.message,
			is_user: isUser,
			is_system: isSystem,
			is_hidden: Boolean(item.is_hidden),
			swipe_id: item.swipe_id || 0,
			swipes: Array.isArray(item.swipes) ? clone(item.swipes) : [item.message],
			send_date: ""
		};
		Object.defineProperty(msgObj, "extra", {
			enumerable: true,
			configurable: true,
			get: function () { return ensureMessageExtras(msgId); },
			set: function (val) {
				messageExtrasCache[key] = isObject(val) ? val : {};
			}
		});
		Object.defineProperty(msgObj, "variables", {
			enumerable: true,
			configurable: true,
			get: function () {
				var swipeIdx = item.swipe_id || 0;
				var slotVars = getVariables({
					type: "message",
					message_id: msgId,
					swipe_id: swipeIdx,
					node_id: item.nodeId || ""
				});
				if (!Array.isArray(messageVarsCache[key])) {
					messageVarsCache[key] = [];
				}
				messageVarsCache[key][swipeIdx] = slotVars;
				return messageVarsCache[key];
			},
			set: function (val) {
				if (Array.isArray(val)) {
					messageVarsCache[key] = val;
					var swipeIdx = item.swipe_id || 0;
					if (isObject(val[swipeIdx])) {
						replaceVariables(val[swipeIdx], {
							type: "message",
							message_id: msgId,
							swipe_id: swipeIdx,
							node_id: item.nodeId || ""
						});
					}
				}
			}
		});
		return msgObj;
	}
	function getChatMessages(range, options) {
		var bounds = resolveRange(range, floorsCache.length);
		var out = [];
		for (var i = bounds[0]; i <= bounds[1]; i += 1) {
			var item = floorsCache[i];
			if (!item) continue;
			if (options && options.role && options.role !== "all" && item.role !== options.role) continue;
			if (options && options.hide_state && options.hide_state !== "all") {
				if (item.is_hidden !== (options.hide_state === "hidden")) continue;
			}
			out.push(toStChatMessage(item));
		}
		return out;
	}
	function getChatMessage(messageId) {
		var idx = resolveIndex(Number(messageId), floorsCache.length);
		var target = floorsCache[idx];
		if (!target) return null;
		return toStChatMessage(target);
	}
	function getLastMessageId() {
		return floorsCache.length > 0 ? floorsCache.length - 1 : 0;
	}
	function getCurrentMessageId() {
		return getLastMessageId();
	}
	function ensureVirtualStDom() {
		if (typeof document === "undefined" || !document.body) return null;
		var chatEl = document.getElementById("chat");
		if (chatEl) return chatEl;
		var sheld = document.getElementById("sheld");
		if (!sheld) {
			sheld = document.createElement("div");
			sheld.id = "sheld";
			sheld.setAttribute("data-st-virtual-dom", "true");
			document.body.appendChild(sheld);
		}
		chatEl = document.createElement("div");
		chatEl.id = "chat";
		chatEl.setAttribute("data-st-virtual-dom", "true");
		chatEl.setAttribute("aria-hidden", "true");
		chatEl.style.display = "none";
		sheld.appendChild(chatEl);
		if (!document.getElementById("form_sheld")) {
			var formSheld = document.createElement("div");
			formSheld.id = "form_sheld";
			formSheld.setAttribute("data-st-virtual-dom", "true");
			sheld.appendChild(formSheld);
		}
		var formContainer = document.getElementById("form_sheld") || sheld;
		if (!document.getElementById("send_form")) {
			var form = document.createElement("form");
			form.id = "send_form";
			form.setAttribute("data-st-virtual-dom", "true");
			form.setAttribute("aria-hidden", "true");
			form.style.display = "none";
			var textarea = document.createElement("textarea");
			textarea.id = "send_textarea";
			var submitBtn = document.createElement("button");
			submitBtn.id = "send_but";
			submitBtn.type = "submit";
			form.appendChild(textarea);
			form.appendChild(submitBtn);
			var sendingVirtualForm = false;
			var dispatchVirtualSend = function (event) {
				if (event && typeof event.preventDefault === "function") {
					event.preventDefault();
				}
				if (sendingVirtualForm) return;
				var value = String(textarea.value || "").trim();
				if (value.length === 0) return;
				sendingVirtualForm = true;
				callBridge("sendMessage", value).then(function () {
					textarea.value = "";
				}).catch(function (err) {
					report(err);
				}).finally(function () {
					sendingVirtualForm = false;
				});
			};
			form.addEventListener("submit", dispatchVirtualSend);
			// 许多酒馆卡片直接调用 $("#send_but").trigger("click") 或 send_but.click()，隐藏按钮不会触发 form submit，需同步监听 click。
			submitBtn.addEventListener("click", dispatchVirtualSend);
			formContainer.appendChild(form);
		}
		if (!document.getElementById("world_info_sort_order")) {
			var sortSelect = document.createElement("select");
			sortSelect.id = "world_info_sort_order";
			sortSelect.setAttribute("data-st-virtual-dom", "true");
			sortSelect.setAttribute("aria-hidden", "true");
			sortSelect.style.display = "none";
			var defaultOpt = document.createElement("option");
			defaultOpt.value = "0";
			defaultOpt.textContent = "0";
			sortSelect.appendChild(defaultOpt);
			sheld.appendChild(sortSelect);
		}
		return chatEl;
	}
	function createVirtualMesNode(item) {
		var mes = document.createElement("div");
		mes.className = "mes";
		mes.setAttribute("data-st-virtual-dom", "true");
		var block = document.createElement("div");
		block.className = "mes_block";
		block.setAttribute("data-st-virtual-dom", "true");
		var chName = document.createElement("div");
		chName.className = "ch_name";
		chName.setAttribute("data-st-virtual-dom", "true");
		chName.style.display = "none";
		var nameSpan = document.createElement("span");
		nameSpan.className = "name_text";
		nameSpan.setAttribute("data-st-virtual-dom", "true");
		chName.appendChild(nameSpan);
		var mesText = document.createElement("div");
		mesText.className = "mes_text";
		mesText.setAttribute("data-st-virtual-dom", "true");
		block.appendChild(chName);
		block.appendChild(mesText);
		mes.appendChild(block);
		updateVirtualMesNode(mes, item);
		return mes;
	}
	function isNonVirtualElement(node) {
		if (!node || node.nodeType !== 1) return false;
		var tag = String(node.tagName || "").toUpperCase();
		if (tag === "SCRIPT" || tag === "STYLE" || tag === "LINK" || tag === "META" || tag === "TEMPLATE") {
			return false;
		}
		if (typeof node.getAttribute === "function" && node.getAttribute("data-st-virtual-dom") === "true") {
			return false;
		}
		return true;
	}
	function hasCardMountedChildren(container) {
		var kids = container && (container.children || container.childNodes) ? (container.children || container.childNodes) : [];
		for (var i = 0; i < kids.length; i += 1) {
			if (isNonVirtualElement(kids[i])) return true;
		}
		return false;
	}
	var revealingChatUi = false;
	var lastChatSlotsSig = "[]";
	var chatSlotResizeObserver = null;
	function measureMountedMesHeight(mesEl, mesText) {
		var h = 0;
		var hasFixedOrOverlay = false;
		try {
			var rect = mesEl && typeof mesEl.getBoundingClientRect === "function" ? mesEl.getBoundingClientRect() : null;
			var baseTop = rect ? rect.top : 0;
			if (rect && rect.height > h) h = Math.ceil(rect.height);
			if (mesEl && typeof mesEl.scrollHeight === "number" && mesEl.scrollHeight > h) h = Math.ceil(mesEl.scrollHeight);
			if (mesText && typeof mesText.scrollHeight === "number" && mesText.scrollHeight > h) h = Math.ceil(mesText.scrollHeight);
			var scan = mesText && typeof mesText.querySelectorAll === "function"
				? mesText.querySelectorAll("*")
				: (mesText && mesText.children ? mesText.children : []);
			var limit = Math.min(scan.length, 48);
			for (var i = 0; i < limit; i += 1) {
				var k = scan[i];
				if (!k || (k.getAttribute && k.getAttribute("data-st-virtual-dom") === "true")) continue;
				if (k.tagName === "STYLE" || k.tagName === "SCRIPT" || k.tagName === "LINK") continue;
				if (typeof k.scrollHeight === "number" && k.scrollHeight > h) h = Math.ceil(k.scrollHeight);
				var kr = typeof k.getBoundingClientRect === "function" ? k.getBoundingClientRect() : null;
				if (kr) {
					if (kr.height > h) h = Math.ceil(kr.height);
					var relBottom = Math.ceil(kr.bottom - baseTop);
					if (relBottom > h && relBottom < 4000) h = relBottom;
				}
				if (typeof window.getComputedStyle === "function") {
					var cs = window.getComputedStyle(k);
					if (cs.position === "fixed" || cs.position === "absolute") hasFixedOrOverlay = true;
				}
			}
			if (hasFixedOrOverlay) {
				if (document.body && typeof document.body.scrollHeight === "number" && document.body.scrollHeight > h) {
					h = Math.ceil(document.body.scrollHeight);
				}
				if (h < 620) h = 620;
			}
			// 宿主 iframe 处于隐藏/极矮态时，依赖 vh 的内嵌向导会塌陷成仅剩标题高度（如 218px）；首帧保底 620px 打破 vh 反馈锁死。
			if (typeof window !== "undefined" && typeof window.innerHeight === "number" && window.innerHeight < 420 && h < 620) {
				h = 620;
			}
		} catch (_ignored) {}
		return Math.max(h < 120 ? 560 : h, 160);
	}
	function postChatSlots(slots) {
		try {
			if (typeof parent === "undefined" || !parent || parent === window || typeof parent.postMessage !== "function") return;
			var sig = JSON.stringify(slots);
			if (sig === lastChatSlotsSig) return;
			lastChatSlotsSig = sig;
			parent.postMessage({ type: "floor:chat-slot", slots: slots }, "*");
		} catch (_ignored) {}
	}
	function observeMountedSlot(mesEl) {
		if (!mesEl || mesEl.__stSlotObserved || typeof ResizeObserver !== "function") return;
		mesEl.__stSlotObserved = true;
		if (chatSlotResizeObserver === null) {
			chatSlotResizeObserver = new ResizeObserver(function () {
				revealCardMountedChatUi();
			});
		}
		try {
			chatSlotResizeObserver.observe(mesEl);
		} catch (_ignored) {}
	}
	function revealCardMountedChatUi() {
		if (revealingChatUi || typeof document === "undefined") return;
		var chatEl = document.getElementById("chat");
		if (!chatEl) return;
		revealingChatUi = true;
		try {
			var anyMounted = false;
			var mountedSlots = [];
			var chatKids = chatEl.children || chatEl.childNodes || [];
			for (var i = 0; i < chatKids.length; i += 1) {
				var child = chatKids[i];
				if (!child || child.nodeType !== 1) continue;
				if (isNonVirtualElement(child)) {
					anyMounted = true;
					continue;
				}
				var mesText = typeof child.querySelector === "function" ? child.querySelector(".mes_text") : null;
				var hasUi = Boolean(mesText && hasCardMountedChildren(mesText));
				if (hasUi) {
					anyMounted = true;
					if (child.style && child.style.display === "none") child.style.display = "";
					observeMountedSlot(child);
					var rawMesId = typeof child.getAttribute === "function" ? Number(child.getAttribute("mesid")) : -1;
					var nodeId = typeof child.getAttribute === "function" ? String(child.getAttribute("data-node-id") || "") : "";
					if (Number.isInteger(rawMesId) && rawMesId >= 0) {
						mountedSlots.push({
							messageId: rawMesId,
							nodeId: nodeId,
							height: measureMountedMesHeight(child, mesText)
						});
					}
					// 若卡片把 UI 追加到含有虚拟文本节点的 .mes_text，把裸文本节点包进隐藏镜像，避免原文重复外露
					if (mesText && mesText.childNodes) {
						var nodes = Array.prototype.slice.call(mesText.childNodes);
						for (var n = 0; n < nodes.length; n += 1) {
							var tn = nodes[n];
							if (tn && tn.nodeType === 3 && String(tn.nodeValue || "").trim().length > 0) {
								var wrap = document.createElement("span");
								wrap.className = "st-virtual-raw-mirror";
								wrap.setAttribute("data-st-virtual-dom", "true");
								wrap.setAttribute("aria-hidden", "true");
								wrap.style.display = "none";
								wrap.textContent = tn.nodeValue;
								mesText.insertBefore(wrap, tn);
								mesText.removeChild(tn);
							}
						}
					}
				} else if (child.style && child.style.display !== "none") {
					child.style.display = "none";
				}
			}
			if (anyMounted) {
				if (chatEl.style.display === "none") chatEl.style.display = "";
				if (
					typeof chatEl.removeAttribute === "function" &&
					(typeof chatEl.getAttribute !== "function" || chatEl.getAttribute("aria-hidden") !== null)
				) {
					chatEl.removeAttribute("aria-hidden");
				}
			} else {
				if (chatEl.style.display !== "none") chatEl.style.display = "none";
				if (
					typeof chatEl.setAttribute === "function" &&
					(typeof chatEl.getAttribute !== "function" || chatEl.getAttribute("aria-hidden") !== "true")
				) {
					chatEl.setAttribute("aria-hidden", "true");
				}
			}
			postChatSlots(mountedSlots);
		} finally {
			revealingChatUi = false;
		}
	}
	window.__stRevealChatUi = revealCardMountedChatUi;
	var chatUiObserverInstalled = false;
	function ensureChatUiObserver() {
		if (chatUiObserverInstalled || typeof MutationObserver !== "function" || typeof document === "undefined") {
			return;
		}
		var chatEl = document.getElementById("chat");
		if (!chatEl) return;
		chatUiObserverInstalled = true;
		var scheduled = false;
		var flush = function () {
			scheduled = false;
			revealCardMountedChatUi();
		};
		try {
			new MutationObserver(function () {
				if (revealingChatUi || scheduled) return;
				scheduled = true;
				Promise.resolve().then(flush);
			}).observe(chatEl, { childList: true, subtree: true });
		} catch (_ignored) {}
	}
	function updateVirtualMesNode(mes, item) {
		var msgId = String(item.message_id);
		var isUser = item.role === "user" ? "true" : "false";
		var isSystem = item.role === "system" ? "true" : "false";
		var name = String(item.name || "");
		var nodeId = String(item.nodeId || "");
		var isHidden = item.is_hidden ? "true" : "false";
		var text = String(item.message || "");
		var textChanged = mes.__stLastRawText !== text;
		if (mes.getAttribute("mesid") !== msgId) mes.setAttribute("mesid", msgId);
		if (mes.getAttribute("is_user") !== isUser) mes.setAttribute("is_user", isUser);
		if (mes.getAttribute("is_system") !== isSystem) mes.setAttribute("is_system", isSystem);
		if (mes.getAttribute("ch_name") !== name) mes.setAttribute("ch_name", name);
		if (mes.getAttribute("data-node-id") !== nodeId) mes.setAttribute("data-node-id", nodeId);
		if (mes.getAttribute("data-hidden") !== isHidden) mes.setAttribute("data-hidden", isHidden);
		var nameSpan = mes.querySelector(".name_text");
		if (nameSpan && nameSpan.textContent !== name) {
			nameSpan.textContent = name;
		}
		var mesText = mes.querySelector(".mes_text");
		if (mesText && textChanged) {
			if (hasCardMountedChildren(mesText)) {
				var rawMirror = typeof mesText.querySelector === "function" ? mesText.querySelector(".st-virtual-raw-mirror") : null;
				if (rawMirror && rawMirror.textContent !== text) {
					rawMirror.textContent = text;
				}
			} else if (mesText.textContent !== text) {
				mesText.textContent = text;
			}
		}
		mes.__stLastRawText = text;
	}
	var syncingVirtualDom = false;
	function syncVirtualStDom() {
		if (syncingVirtualDom) return;
		syncingVirtualDom = true;
		try {
			var chatEl = ensureVirtualStDom();
			if (!chatEl) return;
			var existing = [];
			var children = chatEl.children || chatEl.childNodes || [];
			for (var c = 0; c < children.length; c += 1) {
				var child = children[c];
				if (!child || child.nodeType !== 1) continue;
				var cls = String(child.className || "");
				if (cls === "mes" || cls.indexOf("mes ") === 0 || cls.indexOf(" mes") >= 0) {
					existing.push(child);
				}
			}
			for (var i = 0; i < floorsCache.length; i += 1) {
				var item = floorsCache[i];
				var node = existing[i];
				if (node) {
					updateVirtualMesNode(node, item);
				} else {
					chatEl.appendChild(createVirtualMesNode(item));
				}
			}
			for (var j = existing.length - 1; j >= floorsCache.length; j -= 1) {
				if (existing[j] && existing[j].parentNode === chatEl) {
					chatEl.removeChild(existing[j]);
				}
			}
			ensureChatUiObserver();
			revealCardMountedChatUi();
		} finally {
			syncingVirtualDom = false;
		}
	}

	function refreshChatMessages(query) {
		return callBridge("readFloors", query || {}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
				syncVirtualStDom();
			}
			return getChatMessages();
		});
	}
	function setChatMessages(updates) {
		if (!Array.isArray(updates)) {
			return Promise.reject(new Error("setChatMessages 的参数必须是数组"));
		}
		var operations = updates.map(function (item) {
			var op = {
				op: "set",
				message_id: item.message_id
			};
			if (item.message !== undefined) op.message = item.message;
			else if (item.mes !== undefined) op.message = item.mes;
			if (item.is_hidden !== undefined) op.is_hidden = Boolean(item.is_hidden);
			if (item.swipe_id !== undefined) op.swipe_id = item.swipe_id;
			return op;
		});
		return callBridge("mutateFloors", {
			renderer: boot.rendererId,
			operations: operations
		}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
				syncVirtualStDom();
			}
			return result;
		});
	}
	function createChatMessages(messages) {
		if (!Array.isArray(messages)) {
			return Promise.reject(new Error("createChatMessages 的参数必须是数组"));
		}
		var operations = messages.map(function (item) {
			return {
				op: "create",
				role: item.role || (item.is_user ? "user" : (item.is_system ? "system" : "assistant")),
				message: String(item.message !== undefined ? item.message : (item.mes || ""))
			};
		});
		return callBridge("mutateFloors", {
			renderer: boot.rendererId,
			operations: operations
		}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
				syncVirtualStDom();
			}
			return result;
		});
	}
	function deleteChatMessages(messageIds, options) {
		var mode = options && options.branch ? "branch" : "hide";
		var targets = [];
		if (typeof messageIds === "number") {
			targets = [resolveIndex(messageIds, floorsCache.length)];
		} else if (typeof messageIds === "string") {
			var bounds = resolveRange(messageIds, floorsCache.length);
			for (var i = bounds[0]; i <= bounds[1]; i += 1) targets.push(i);
		} else if (Array.isArray(messageIds)) {
			for (var j = 0; j < messageIds.length; j += 1) {
				var rawId = messageIds[j];
				var idNum = typeof rawId === "object" && rawId !== null ? Number(rawId.message_id) : Number(rawId);
				if (Number.isInteger(idNum)) targets.push(resolveIndex(idNum, floorsCache.length));
			}
		} else {
			return Promise.reject(new Error("deleteChatMessages 需要楼层下标或下标数组"));
		}
		var operations = targets
			.filter(function (id) { return Number.isInteger(id) && id >= 0; })
			.map(function (id) {
				return { op: "delete", message_id: id, mode: mode };
			});
		if (operations.length === 0) return Promise.resolve({ messages: getChatMessages() });
		return callBridge("mutateFloors", {
			renderer: boot.rendererId,
			operations: operations
		}).then(function (result) {
			if (result && Array.isArray(result.messages)) {
				floorsCache = clone(result.messages);
				syncVirtualStDom();
			}
			return result;
		});
	}`;
}
