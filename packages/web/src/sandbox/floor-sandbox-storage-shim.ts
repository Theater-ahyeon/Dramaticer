import { FLOOR_SANDBOX_IDB_STORE_SHIM } from "./floor-sandbox-idb-store-shim";

/**
 * 隔离沙箱下的同步预水合 `Proxy localStorage` / `sessionStorage`
 * 与轻量异步 `IndexedDB` 代理垫片脚本。
 */
export const FLOOR_SANDBOX_STORAGE_SHIM = `	// 隔离沙箱下的同步预水合 Proxy localStorage / sessionStorage 与轻量异步 IndexedDB 代理
	var IDB_STORAGE_PREFIX = "__st_idb_v1__:";
	function createStorageProxy(scopeName, initialObj) {
		var store = new Map();
		if (initialObj && typeof initialObj === "object") {
			var keys = Object.keys(initialObj);
			for (var i = 0; i < keys.length; i += 1) {
				var initKey = String(keys[i]);
				if (scopeName === "local" && initKey.indexOf(IDB_STORAGE_PREFIX) === 0) {
					continue;
				}
				store.set(initKey, String(initialObj[keys[i]]));
			}
		}
		var emitOp = function (op, key, value) {
			post({
				type: "floor:storage",
				scope: scopeName,
				op: op,
				key: key,
				value: value
			});
		};
		var methods = {
			getItem: function (key) {
				var k = String(key);
				return store.has(k) ? store.get(k) : null;
			},
			setItem: function (key, value) {
				var k = String(key);
				var v = String(value);
				store.set(k, v);
				emitOp("set", k, v);
			},
			removeItem: function (key) {
				var k = String(key);
				store.delete(k);
				emitOp("remove", k);
			},
			clear: function () {
				if (scopeName === "local") {
					var toDelete = Array.from(store.keys());
					store.clear();
					for (var idx = 0; idx < toDelete.length; idx += 1) {
						emitOp("remove", toDelete[idx]);
					}
					return;
				}
				store.clear();
				emitOp("clear");
			},
			key: function (index) {
				var idx = Number(index);
				if (!Number.isInteger(idx) || idx < 0 || idx >= store.size) return null;
				return Array.from(store.keys())[idx] || null;
			}
		};
		var target = Object.create(null);
		var proxy = new Proxy(target, {
			get: function (_t, prop) {
				if (prop === "length") return store.size;
				if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(methods, prop)) {
					return methods[prop];
				}
				if (typeof prop === "string") {
					return store.has(prop) ? store.get(prop) : undefined;
				}
				return undefined;
			},
			set: function (_t, prop, value) {
				if (typeof prop === "string") {
					if (prop === "length" || Object.prototype.hasOwnProperty.call(methods, prop)) {
						return false;
					}
					var v = String(value);
					store.set(prop, v);
					emitOp("set", prop, v);
					return true;
				}
				return false;
			},
			deleteProperty: function (_t, prop) {
				if (typeof prop === "string" && store.has(prop)) {
					store.delete(prop);
					emitOp("remove", prop);
				}
				return true;
			},
			has: function (_t, prop) {
				return typeof prop === "string" && (store.has(prop) || prop === "length" || Object.prototype.hasOwnProperty.call(methods, prop));
			},
			ownKeys: function () {
				return Array.from(store.keys());
			},
			getOwnPropertyDescriptor: function (_t, prop) {
				if (typeof prop === "string" && store.has(prop)) {
					return {
						enumerable: true,
						configurable: true,
						writable: true,
						value: store.get(prop)
					};
				}
				return undefined;
			}
		});
		return { proxy: proxy, store: store };
	}

	function createIndexedDbProxy(initialObj) {
		var dbs = new Map();
		var IDB_META_PREFIX = IDB_STORAGE_PREFIX + "meta:";
		var IDB_STORE_PREFIX = IDB_STORAGE_PREFIX + "store:";

		function idbMetaKey(dbName) {
			return IDB_META_PREFIX + encodeURIComponent(dbName);
		}
		function idbStoreKey(dbName, storeName) {
			return IDB_STORE_PREFIX + encodeURIComponent(dbName) + ":" + encodeURIComponent(storeName);
		}
		function makeDomError(name, message) {
			var err = new Error(message || name);
			err.name = name;
			return err;
		}
		function cloneVal(value) {
			if (value === undefined) return undefined;
			try {
				if (typeof structuredClone === "function") return structuredClone(value);
			} catch (_ignored) {}
			return JSON.parse(JSON.stringify(value));
		}
		function keyTypeRank(k) {
			if (typeof k === "number") return 0;
			if (k instanceof Date) return 1;
			if (typeof k === "string") return 2;
			if (Array.isArray(k)) return 3;
			return 4;
		}
		function cmpKeys(a, b) {
			var ra = keyTypeRank(a);
			var rb = keyTypeRank(b);
			if (ra !== rb) return ra < rb ? -1 : 1;
			if (ra === 0) return a === b ? 0 : (a < b ? -1 : 1);
			if (ra === 1) {
				var ta = a.getTime();
				var tb = b.getTime();
				return ta === tb ? 0 : (ta < tb ? -1 : 1);
			}
			if (ra === 2) return a === b ? 0 : (a < b ? -1 : 1);
			if (ra === 3) {
				var len = Math.min(a.length, b.length);
				for (var i = 0; i < len; i += 1) {
					var d = cmpKeys(a[i], b[i]);
					if (d !== 0) return d;
				}
				return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
			}
			var sa = String(a);
			var sb = String(b);
			return sa === sb ? 0 : (sa < sb ? -1 : 1);
		}
		function readKeyPath(obj, keyPath) {
			if (keyPath === null || keyPath === undefined || obj === null || typeof obj !== "object") {
				return undefined;
			}
			if (Array.isArray(keyPath)) {
				var out = [];
				for (var i = 0; i < keyPath.length; i += 1) {
					var v = readKeyPath(obj, keyPath[i]);
					if (v === undefined) return undefined;
					out.push(v);
				}
				return out;
			}
			var parts = String(keyPath).split(".");
			var cur = obj;
			for (var p = 0; p < parts.length; p += 1) {
				if (cur === null || typeof cur !== "object") return undefined;
				cur = cur[parts[p]];
			}
			return cur;
		}
		function writeKeyPath(obj, keyPath, value) {
			if (typeof keyPath !== "string" || obj === null || typeof obj !== "object") return;
			var parts = keyPath.split(".");
			var cur = obj;
			for (var p = 0; p < parts.length - 1; p += 1) {
				var seg = parts[p];
				if (cur[seg] === null || typeof cur[seg] !== "object") cur[seg] = {};
				cur = cur[seg];
			}
			cur[parts[parts.length - 1]] = value;
		}
		function makeKeyRange(lower, upper, lowerOpen, upperOpen) {
			return {
				__isIdbKeyRange: true,
				lower: lower,
				upper: upper,
				lowerOpen: Boolean(lowerOpen),
				upperOpen: Boolean(upperOpen),
				includes: function (key) {
					if (lower !== undefined) {
						var cLow = cmpKeys(key, lower);
						if (cLow < 0 || (lowerOpen && cLow === 0)) return false;
					}
					if (upper !== undefined) {
						var cUp = cmpKeys(key, upper);
						if (cUp > 0 || (upperOpen && cUp === 0)) return false;
					}
					return true;
				}
			};
		}
		var KeyRangeCtor = {
			only: function (val) { return makeKeyRange(val, val, false, false); },
			lowerBound: function (lower, open) { return makeKeyRange(lower, undefined, Boolean(open), true); },
			upperBound: function (upper, open) { return makeKeyRange(undefined, upper, true, Boolean(open)); },
			bound: function (lower, upper, lowerOpen, upperOpen) {
				return makeKeyRange(lower, upper, Boolean(lowerOpen), Boolean(upperOpen));
			}
		};
		function matchesQuery(key, query) {
			if (query === undefined || query === null) return true;
			if (typeof query === "object" && (query.__isIdbKeyRange || typeof query.includes === "function")) {
				return Boolean(query.includes(key));
			}
			return cmpKeys(key, query) === 0;
		}
		function persistMeta(dbRecord) {
			var storesMeta = Object.create(null);
			dbRecord.stores.forEach(function (st, name) {
				storesMeta[name] = {
					keyPath: st.keyPath,
					autoIncrement: st.autoIncrement,
					nextKey: st.nextKey,
					indexes: st.indexes
				};
			});
			post({
				type: "floor:storage",
				scope: "local",
				op: "set",
				key: idbMetaKey(dbRecord.name),
				value: JSON.stringify({
					name: dbRecord.name,
					version: dbRecord.version,
					stores: storesMeta
				})
			});
		}
		function persistStore(dbName, storeRecord) {
			var payload = storeRecord.entries.map(function (entry) {
				return [entry.key, entry.value];
			});
			var serialized = JSON.stringify(payload);
			// 超出桥载荷安全阈值（480 KB）的大型缓存（如云端代码包）仅保留在当前会话内存，避免跨帧反复拷贝大字符串。
			if (serialized.length > 480000) return;
			post({
				type: "floor:storage",
				scope: "local",
				op: "set",
				key: idbStoreKey(dbName, storeRecord.name),
				value: serialized
			});
		}
		function hydrateStoreEntries(storeRecord, rawJson) {
			storeRecord.entries = [];
			try {
				var parsed = JSON.parse(rawJson);
				if (Array.isArray(parsed)) {
					for (var i = 0; i < parsed.length; i += 1) {
						var pair = parsed[i];
						if (Array.isArray(pair) && pair.length >= 2) {
							storeRecord.entries.push({ key: pair[0], value: pair[1] });
						}
					}
					storeRecord.entries.sort(function (a, b) { return cmpKeys(a.key, b.key); });
				}
			} catch (_ignored) {}
		}
		function ensureDbRecord(name) {
			var existing = dbs.get(name);
			if (existing) return existing;
			var rec = { name: name, version: 0, stores: new Map() };
			dbs.set(name, rec);
			return rec;
		}
		function hydrateFromSnapshot(snapshot) {
			if (!snapshot || typeof snapshot !== "object") return;
			var keys = Object.keys(snapshot);
			for (var i = 0; i < keys.length; i += 1) {
				var k = keys[i];
				if (k.indexOf(IDB_META_PREFIX) === 0) {
					try {
						var meta = JSON.parse(String(snapshot[k]));
						if (!meta || typeof meta.name !== "string") continue;
						var rec = ensureDbRecord(meta.name);
						rec.version = typeof meta.version === "number" ? meta.version : 1;
						var sMap = meta.stores && typeof meta.stores === "object" ? meta.stores : {};
						Object.keys(sMap).forEach(function (sName) {
							var info = sMap[sName] || {};
							var st = rec.stores.get(sName) || {
								name: sName,
								keyPath: info.keyPath !== undefined ? info.keyPath : null,
								autoIncrement: Boolean(info.autoIncrement),
								nextKey: typeof info.nextKey === "number" ? info.nextKey : 1,
								indexes: info.indexes && typeof info.indexes === "object" ? info.indexes : Object.create(null),
								entries: []
							};
							st.keyPath = info.keyPath !== undefined ? info.keyPath : null;
							st.autoIncrement = Boolean(info.autoIncrement);
							st.nextKey = typeof info.nextKey === "number" ? info.nextKey : st.nextKey;
							st.indexes = info.indexes && typeof info.indexes === "object" ? info.indexes : Object.create(null);
							rec.stores.set(sName, st);
						});
					} catch (_ignored) {}
				}
			}
			for (var j = 0; j < keys.length; j += 1) {
				var sk = keys[j];
				if (sk.indexOf(IDB_STORE_PREFIX) === 0) {
					var rest = sk.slice(IDB_STORE_PREFIX.length);
					var sep = rest.indexOf(":");
					if (sep < 0) continue;
					var dbName = decodeURIComponent(rest.slice(0, sep));
					var storeName = decodeURIComponent(rest.slice(sep + 1));
					var dbRec = ensureDbRecord(dbName);
					var stRec = dbRec.stores.get(storeName);
					if (!stRec) {
						stRec = {
							name: storeName,
							keyPath: null,
							autoIncrement: false,
							nextKey: 1,
							indexes: Object.create(null),
							entries: []
						};
						dbRec.stores.set(storeName, stRec);
					}
					hydrateStoreEntries(stRec, String(snapshot[sk]));
				}
			}
		}
		hydrateFromSnapshot(initialObj);

${FLOOR_SANDBOX_IDB_STORE_SHIM}

		var factory = {
			open: function (name, version) {
				var dbName = String(name);
				var req = makeRequest(null, null);
				req.onupgradeneeded = null;
				req.onblocked = null;
				Promise.resolve().then(function () {
					var existing = dbs.get(dbName);
					var oldVersion = existing ? existing.version : 0;
					var targetVersion = version === undefined
						? (oldVersion > 0 ? oldVersion : 1)
						: Math.floor(Number(version));
					if (!Number.isFinite(targetVersion) || targetVersion < 1) {
						req.readyState = "done";
						req.error = makeDomError("TypeError", "数据库版本号必须是正整数");
						req.dispatchEvent({ type: "error", target: req });
						return;
					}
					if (oldVersion > 0 && targetVersion < oldVersion) {
						req.readyState = "done";
						req.error = makeDomError("VersionError", "请求版本低于当前数据库版本");
						req.dispatchEvent({ type: "error", target: req });
						return;
					}
					var dbRecord = existing || { name: dbName, version: 0, stores: new Map() };
					dbs.set(dbName, dbRecord);
					var dbHandle = makeDbHandle(dbRecord);
					if (targetVersion > oldVersion) {
						dbRecord.version = targetVersion;
						persistMeta(dbRecord);
						var upgradeTx = makeTransaction(
							dbRecord,
							dbHandle,
							Array.from(dbRecord.stores.keys()),
							"versionchange"
						);
						req.result = dbHandle;
						req.transaction = upgradeTx;
						try {
							req.dispatchEvent({
								type: "upgradeneeded",
								oldVersion: oldVersion,
								newVersion: targetVersion,
								target: req
							});
							persistMeta(dbRecord);
							upgradeTx.commit();
						} catch (error) {
							req.readyState = "done";
							req.error = error;
							req.transaction = null;
							req.dispatchEvent({ type: "error", target: req });
							return;
						}
					}
					req.readyState = "done";
					req.result = dbHandle;
					req.transaction = null;
					req.dispatchEvent({ type: "success", target: req });
				});
				return req;
			},
			deleteDatabase: function (name) {
				var dbName = String(name);
				var req = makeRequest(null, null);
				req.onupgradeneeded = null;
				req.onblocked = null;
				Promise.resolve().then(function () {
					var existing = dbs.get(dbName);
					var oldVersion = existing ? existing.version : 0;
					if (existing) {
						existing.stores.forEach(function (_st, sName) {
							post({
								type: "floor:storage",
								scope: "local",
								op: "remove",
								key: idbStoreKey(dbName, sName)
							});
						});
						dbs.delete(dbName);
					}
					post({
						type: "floor:storage",
						scope: "local",
						op: "remove",
						key: idbMetaKey(dbName)
					});
					req.readyState = "done";
					req.result = undefined;
					req.dispatchEvent({
						type: "success",
						oldVersion: oldVersion,
						newVersion: null,
						target: req
					});
				});
				return req;
			},
			databases: function () {
				var out = [];
				dbs.forEach(function (rec) {
					out.push({ name: rec.name, version: rec.version });
				});
				return Promise.resolve(out);
			},
			cmp: cmpKeys
		};

		function applyExternalOp(payload) {
			if (!payload || typeof payload.key !== "string") return;
			if (payload.key.indexOf(IDB_STORAGE_PREFIX) !== 0) return;
			if (payload.op === "set") {
				var patch = Object.create(null);
				patch[payload.key] = String(payload.value || "");
				hydrateFromSnapshot(patch);
			} else if (payload.op === "remove") {
				if (payload.key.indexOf(IDB_META_PREFIX) === 0) {
					var dbName = decodeURIComponent(payload.key.slice(IDB_META_PREFIX.length));
					dbs.delete(dbName);
				} else if (payload.key.indexOf(IDB_STORE_PREFIX) === 0) {
					var rest = payload.key.slice(IDB_STORE_PREFIX.length);
					var sep = rest.indexOf(":");
					if (sep >= 0) {
						var dName = decodeURIComponent(rest.slice(0, sep));
						var sName = decodeURIComponent(rest.slice(sep + 1));
						var rec = dbs.get(dName);
						if (rec) rec.stores.delete(sName);
					}
				}
			}
		}

		return { factory: factory, KeyRangeCtor: KeyRangeCtor, applyExternalOp: applyExternalOp };
	}

	var localStorageBox = createStorageProxy("local", config.storageSnapshot && config.storageSnapshot.local);
	var sessionStorageBox = createStorageProxy("session", config.storageSnapshot && config.storageSnapshot.session);
	var indexedDbBox = createIndexedDbProxy(config.storageSnapshot && config.storageSnapshot.local);
	try {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			get: function () { return localStorageBox.proxy; }
		});
	} catch (_ignored) {}
	try {
		Object.defineProperty(window, "sessionStorage", {
			configurable: true,
			get: function () { return sessionStorageBox.proxy; }
		});
	} catch (_ignored) {}
	try {
		Object.defineProperty(window, "indexedDB", {
			configurable: true,
			get: function () { return indexedDbBox.factory; }
		});
	} catch (_ignored) {}
	if (typeof window.IDBKeyRange === "undefined") {
		try {
			window.IDBKeyRange = indexedDbBox.KeyRangeCtor;
		} catch (_ignored) {}
	}

	window.addEventListener("pagehide", function () {
		post({ type: "floor:storage-flush" });
	});`;
