// Dramaticer 轻量级静态资产缓存 Service Worker：
// - 仅缓存同源 GET 的不可变哈希资源（/assets/*）与静态图标；
// - /manifest.webmanifest 采用 network-first，避免清单长期陈旧；
// - 写入缓存前严格校验 response.ok 与 Content-Type（绝不把 SPA 回退的 text/html 缓存进 /assets/*）；
// - 严格绕过所有 /api/*、/sandbox-assets/*、SSE 事件流与非 GET 请求，绝不截留动态业务数据。
const CACHE_NAME = "dramaticer-assets-v2";
const STATIC_PREFIX = "/assets/";
const MANIFEST_PATH = "/manifest.webmanifest";
const STATIC_EXACT = new Set([
	"/icon.svg",
	"/icon-192.png",
	"/icon-512.png",
	"/apple-touch-icon.png",
]);

function hasValidAssetContentType(pathname, response) {
	if (!response || !response.ok) return false;
	const rawType = response.headers.get("content-type") ?? "";
	const contentType = (rawType.split(";")[0] ?? "").trim().toLowerCase();
	if (contentType === "" || contentType.includes("text/html")) return false;
	const lowerPath = pathname.toLowerCase();
	if (lowerPath.endsWith(".js") || lowerPath.endsWith(".mjs")) {
		return contentType.includes("javascript");
	}
	if (lowerPath.endsWith(".css")) {
		return contentType.includes("text/css");
	}
	if (lowerPath.endsWith(".svg")) {
		return contentType.includes("image/svg+xml");
	}
	if (lowerPath.endsWith(".png")) {
		return contentType.includes("image/png");
	}
	if (lowerPath.endsWith(".webmanifest") || lowerPath.endsWith(".json")) {
		return contentType.includes("json") || contentType.includes("manifest");
	}
	return true;
}

function isCacheableAssetResponse(pathname, response) {
	if (!response || response.type !== "basic") return false;
	return hasValidAssetContentType(pathname, response);
}

self.addEventListener("install", () => {
	self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys
						.filter((key) => key !== CACHE_NAME)
						.map((key) => caches.delete(key)),
				),
			)
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("fetch", (event) => {
	const req = event.request;
	if (req.method !== "GET") return;
	const accept = req.headers.get("accept") ?? "";
	if (accept.includes("text/event-stream")) return;

	const url = new URL(req.url);
	if (url.origin !== self.location.origin) return;
	if (
		url.pathname.startsWith("/api/") ||
		url.pathname.startsWith("/sandbox-assets/")
	) {
		return;
	}

	if (url.pathname === MANIFEST_PATH) {
		event.respondWith(
			caches.open(CACHE_NAME).then(async (cache) => {
				try {
					const response = await fetch(req);
					if (isCacheableAssetResponse(url.pathname, response)) {
						await cache.put(req, response.clone());
					}
					return response;
				} catch (error) {
					const cached = await cache.match(req);
					if (
						cached !== undefined &&
						hasValidAssetContentType(url.pathname, cached)
					) {
						return cached;
					}
					throw error;
				}
			}),
		);
		return;
	}

	const isImmutableAsset =
		url.pathname.startsWith(STATIC_PREFIX) || STATIC_EXACT.has(url.pathname);
	if (!isImmutableAsset) return;

	event.respondWith(
		caches.open(CACHE_NAME).then(async (cache) => {
			const cached = await cache.match(req);
			if (
				cached !== undefined &&
				hasValidAssetContentType(url.pathname, cached)
			) {
				return cached;
			}
			if (cached !== undefined) {
				await cache.delete(req);
			}
			const response = await fetch(req);
			if (isCacheableAssetResponse(url.pathname, response)) {
				await cache.put(req, response.clone());
			}
			return response;
		}),
	);
});
