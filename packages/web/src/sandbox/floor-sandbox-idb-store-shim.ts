/** 沙箱 IndexedDB 代理的事务、对象存储、索引与游标实现片段（供 `floor-sandbox-storage-shim.ts` 装配）。 */
export const FLOOR_SANDBOX_IDB_STORE_SHIM = `		function makeStringList(items) {
			var list = items.slice();
			list.contains = function (name) { return list.indexOf(name) >= 0; };
			list.item = function (index) { return index >= 0 && index < list.length ? list[index] : null; };
			return list;
		}
		function attachEventTarget(target) {
			var map = Object.create(null);
			target.addEventListener = function (type, listener) {
				if (typeof listener !== "function") return;
				var arr = map[type] || (map[type] = []);
				if (arr.indexOf(listener) < 0) arr.push(listener);
			};
			target.removeEventListener = function (type, listener) {
				var arr = map[type];
				if (!arr) return;
				var idx = arr.indexOf(listener);
				if (idx >= 0) arr.splice(idx, 1);
			};
			target.dispatchEvent = function (event) {
				var evt = event && typeof event === "object" ? event : { type: String(event) };
				if (!evt.target) evt.target = target;
				var direct = target["on" + evt.type];
				if (typeof direct === "function") direct.call(target, evt);
				var arr = (map[evt.type] || []).slice();
				for (var i = 0; i < arr.length; i += 1) {
					arr[i].call(target, evt);
				}
				return true;
			};
			return target;
		}
		function makeRequest(source, tx) {
			return attachEventTarget({
				result: undefined,
				error: null,
				source: source || null,
				transaction: tx || null,
				readyState: "pending",
				onsuccess: null,
				onerror: null
			});
		}

		function makeTransaction(dbRecord, dbHandle, storeNames, mode) {
			var names = Array.isArray(storeNames) ? storeNames.slice() : [String(storeNames)];
			var pendingCount = 0;
			var finished = false;
			var aborted = false;
			var tx = attachEventTarget({
				db: dbHandle,
				mode: mode || "readonly",
				error: null,
				objectStoreNames: makeStringList(names),
				oncomplete: null,
				onerror: null,
				onabort: null,
				commit: function () { scheduleFinish(); },
				abort: function () {
					if (finished) return;
					aborted = true;
					finished = true;
					Promise.resolve().then(function () {
						tx.dispatchEvent({ type: "abort", target: tx });
					});
				},
				objectStore: function (storeName) {
					if (tx.mode !== "versionchange" && names.indexOf(storeName) < 0) {
						throw makeDomError("NotFoundError", "事务不包含存储对象：" + storeName);
					}
					var stRec = dbRecord.stores.get(storeName);
					if (!stRec) {
						throw makeDomError("NotFoundError", "对象存储不存在：" + storeName);
					}
					return makeObjectStore(dbRecord, stRec, tx);
				}
			});
			function scheduleFinish() {
				if (finished || aborted) return;
				Promise.resolve().then(function () {
					if (finished || aborted || pendingCount > 0) return;
					finished = true;
					tx.dispatchEvent({ type: "complete", target: tx });
				});
			}
			tx.__runOp = function (source, fn) {
				var req = makeRequest(source, tx);
				pendingCount += 1;
				Promise.resolve().then(function () {
					if (aborted) {
						pendingCount -= 1;
						req.readyState = "done";
						req.error = makeDomError("AbortError", "事务已中止");
						req.dispatchEvent({ type: "error", target: req });
						return;
					}
					try {
						var result = fn();
						req.readyState = "done";
						req.result = result;
						req.dispatchEvent({ type: "success", target: req });
					} catch (error) {
						req.readyState = "done";
						req.error = error;
						tx.error = error;
						req.dispatchEvent({ type: "error", target: req });
						tx.dispatchEvent({ type: "error", target: tx });
					} finally {
						pendingCount -= 1;
						if (pendingCount === 0) scheduleFinish();
					}
				});
				return req;
			};
			if (tx.mode !== "versionchange") scheduleFinish();
			return tx;
		}

		function makeObjectStore(dbRecord, stRec, tx) {
			function ensureWritable() {
				if (tx.mode === "readonly") {
					throw makeDomError("ReadOnlyError", "只读事务禁止写入");
				}
			}
			function resolveEntryKey(val, explicitKey) {
				var key = explicitKey;
				if (key === undefined && stRec.keyPath !== null && stRec.keyPath !== undefined) {
					key = readKeyPath(val, stRec.keyPath);
				}
				if (key === undefined && stRec.autoIncrement) {
					key = stRec.nextKey;
					stRec.nextKey += 1;
					if (typeof stRec.keyPath === "string") {
						writeKeyPath(val, stRec.keyPath, key);
					}
					persistMeta(dbRecord);
				} else if (typeof key === "number" && Number.isFinite(key) && key >= stRec.nextKey) {
					stRec.nextKey = Math.floor(key) + 1;
				}
				if (key === undefined) {
					throw makeDomError("DataError", "缺少主键");
				}
				return key;
			}
			function writeRecord(value, explicitKey, failIfExists) {
				ensureWritable();
				var cloned = cloneVal(value);
				var key = resolveEntryKey(cloned, explicitKey);
				var idx = -1;
				for (var i = 0; i < stRec.entries.length; i += 1) {
					if (cmpKeys(stRec.entries[i].key, key) === 0) {
						idx = i;
						break;
					}
				}
				if (idx >= 0) {
					if (failIfExists) {
						throw makeDomError("ConstraintError", "主键已存在");
					}
					stRec.entries[idx] = { key: key, value: cloned };
				} else {
					stRec.entries.push({ key: key, value: cloned });
					stRec.entries.sort(function (a, b) { return cmpKeys(a.key, b.key); });
				}
				persistStore(dbRecord.name, stRec);
				return key;
			}
			function runCursor(sourceObj, items, keysOnly) {
				var req = makeRequest(sourceObj, tx);
				var pos = 0;
				function emitCurrent() {
					Promise.resolve().then(function () {
						if (pos >= items.length) {
							req.readyState = "done";
							req.result = null;
							req.dispatchEvent({ type: "success", target: req });
							return;
						}
						var current = items[pos];
						var cursor = {
							source: sourceObj,
							direction: "next",
							key: current.indexKey !== undefined ? current.indexKey : current.key,
							primaryKey: current.key,
							continue: function () {
								pos += 1;
								emitCurrent();
							},
							advance: function (count) {
								pos += Math.max(1, Number(count) || 1);
								emitCurrent();
							},
							update: function (newVal) {
								return tx.__runOp(sourceObj, function () {
									return writeRecord(newVal, current.key, false);
								});
							},
							delete: function () {
								return tx.__runOp(sourceObj, function () {
									ensureWritable();
									stRec.entries = stRec.entries.filter(function (e) {
										return cmpKeys(e.key, current.key) !== 0;
									});
									persistStore(dbRecord.name, stRec);
									return undefined;
								});
							}
						};
						if (!keysOnly) cursor.value = cloneVal(current.value);
						req.readyState = "done";
						req.result = cursor;
						req.dispatchEvent({ type: "success", target: req });
					});
				}
				emitCurrent();
				return req;
			}
			var storeObj = {
				name: stRec.name,
				keyPath: stRec.keyPath,
				autoIncrement: stRec.autoIncrement,
				transaction: tx,
				get indexNames() { return makeStringList(Object.keys(stRec.indexes)); },
				put: function (value, key) {
					return tx.__runOp(storeObj, function () { return writeRecord(value, key, false); });
				},
				add: function (value, key) {
					return tx.__runOp(storeObj, function () { return writeRecord(value, key, true); });
				},
				get: function (query) {
					return tx.__runOp(storeObj, function () {
						for (var i = 0; i < stRec.entries.length; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) {
								return cloneVal(stRec.entries[i].value);
							}
						}
						return undefined;
					});
				},
				getKey: function (query) {
					return tx.__runOp(storeObj, function () {
						for (var i = 0; i < stRec.entries.length; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) {
								return cloneVal(stRec.entries[i].key);
							}
						}
						return undefined;
					});
				},
				getAll: function (query, count) {
					return tx.__runOp(storeObj, function () {
						var out = [];
						var limit = typeof count === "number" && count >= 0 ? count : Infinity;
						for (var i = 0; i < stRec.entries.length && out.length < limit; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) {
								out.push(cloneVal(stRec.entries[i].value));
							}
						}
						return out;
					});
				},
				getAllKeys: function (query, count) {
					return tx.__runOp(storeObj, function () {
						var out = [];
						var limit = typeof count === "number" && count >= 0 ? count : Infinity;
						for (var i = 0; i < stRec.entries.length && out.length < limit; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) {
								out.push(cloneVal(stRec.entries[i].key));
							}
						}
						return out;
					});
				},
				delete: function (query) {
					return tx.__runOp(storeObj, function () {
						ensureWritable();
						stRec.entries = stRec.entries.filter(function (e) {
							return !matchesQuery(e.key, query);
						});
						persistStore(dbRecord.name, stRec);
						return undefined;
					});
				},
				clear: function () {
					return tx.__runOp(storeObj, function () {
						ensureWritable();
						stRec.entries = [];
						persistStore(dbRecord.name, stRec);
						return undefined;
					});
				},
				count: function (query) {
					return tx.__runOp(storeObj, function () {
						var n = 0;
						for (var i = 0; i < stRec.entries.length; i += 1) {
							if (matchesQuery(stRec.entries[i].key, query)) n += 1;
						}
						return n;
					});
				},
				openCursor: function (query, direction) {
					var matched = stRec.entries.filter(function (e) { return matchesQuery(e.key, query); });
					if (direction === "prev" || direction === "prevunique") matched = matched.slice().reverse();
					return runCursor(storeObj, matched, false);
				},
				openKeyCursor: function (query, direction) {
					var matched = stRec.entries.filter(function (e) { return matchesQuery(e.key, query); });
					if (direction === "prev" || direction === "prevunique") matched = matched.slice().reverse();
					return runCursor(storeObj, matched, true);
				},
				createIndex: function (name, keyPath, options) {
					stRec.indexes[String(name)] = {
						keyPath: keyPath,
						unique: Boolean(options && options.unique),
						multiEntry: Boolean(options && options.multiEntry)
					};
					persistMeta(dbRecord);
					return storeObj.index(String(name));
				},
				deleteIndex: function (name) {
					delete stRec.indexes[String(name)];
					persistMeta(dbRecord);
				},
				index: function (name) {
					var def = stRec.indexes[String(name)];
					if (!def) throw makeDomError("NotFoundError", "索引不存在：" + name);
					function collectIndexItems(query) {
						var out = [];
						for (var i = 0; i < stRec.entries.length; i += 1) {
							var entry = stRec.entries[i];
							var kVal = readKeyPath(entry.value, def.keyPath);
							if (kVal === undefined) continue;
							if (matchesQuery(kVal, query)) {
								out.push({ key: entry.key, indexKey: kVal, value: entry.value });
							}
						}
						out.sort(function (a, b) { return cmpKeys(a.indexKey, b.indexKey); });
						return out;
					}
					var idxObj = {
						name: String(name),
						objectStore: storeObj,
						keyPath: def.keyPath,
						unique: def.unique,
						multiEntry: def.multiEntry,
						get: function (query) {
							return tx.__runOp(idxObj, function () {
								var list = collectIndexItems(query);
								return list.length > 0 ? cloneVal(list[0].value) : undefined;
							});
						},
						getAll: function (query, count) {
							return tx.__runOp(idxObj, function () {
								var list = collectIndexItems(query);
								var limit = typeof count === "number" && count >= 0 ? count : list.length;
								return list.slice(0, limit).map(function (item) { return cloneVal(item.value); });
							});
						},
						getAllKeys: function (query, count) {
							return tx.__runOp(idxObj, function () {
								var list = collectIndexItems(query);
								var limit = typeof count === "number" && count >= 0 ? count : list.length;
								return list.slice(0, limit).map(function (item) { return cloneVal(item.key); });
							});
						},
						count: function (query) {
							return tx.__runOp(idxObj, function () {
								return collectIndexItems(query).length;
							});
						},
						openCursor: function (query, direction) {
							var list = collectIndexItems(query);
							if (direction === "prev" || direction === "prevunique") list = list.slice().reverse();
							return runCursor(idxObj, list, false);
						}
					};
					return idxObj;
				}
			};
			return storeObj;
		}

		function makeDbHandle(dbRecord) {
			var dbHandle = attachEventTarget({
				name: dbRecord.name,
				get version() { return dbRecord.version; },
				get objectStoreNames() { return makeStringList(Array.from(dbRecord.stores.keys())); },
				createObjectStore: function (name, options) {
					var sName = String(name);
					if (dbRecord.stores.has(sName)) {
						throw makeDomError("ConstraintError", "对象存储已存在：" + sName);
					}
					var stRec = {
						name: sName,
						keyPath: options && options.keyPath !== undefined ? options.keyPath : null,
						autoIncrement: Boolean(options && options.autoIncrement),
						nextKey: 1,
						indexes: Object.create(null),
						entries: []
					};
					dbRecord.stores.set(sName, stRec);
					persistMeta(dbRecord);
					persistStore(dbRecord.name, stRec);
					var tx = makeTransaction(dbRecord, dbHandle, [sName], "versionchange");
					return makeObjectStore(dbRecord, stRec, tx);
				},
				deleteObjectStore: function (name) {
					var sName = String(name);
					if (!dbRecord.stores.has(sName)) {
						throw makeDomError("NotFoundError", "对象存储不存在：" + sName);
					}
					dbRecord.stores.delete(sName);
					persistMeta(dbRecord);
					post({
						type: "floor:storage",
						scope: "local",
						op: "remove",
						key: idbStoreKey(dbRecord.name, sName)
					});
				},
				transaction: function (storeNames, mode) {
					return makeTransaction(dbRecord, dbHandle, storeNames, mode || "readonly");
				},
				close: function () {},
				onversionchange: null,
				onabort: null,
				onerror: null,
				onclose: null
			});
			return dbHandle;
		}`;
