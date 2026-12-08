// Dramaticer 轻量级静态资产缓存 Service Worker：
// - 仅缓存同源 GET 的不可变哈希资源（/assets/*）与静态图标/清单；
// - 严格绕过所有 /api/*、/sandbox-assets/*、SSE 事件流与非 GET 请求，绝不截留动态业务数据。
const CACHE_NAME = "dramaticer-assets-v1";
const STATIC_PREFIX = "/assets/";
const STATIC_EXACT = new Set(["/icon.svg", "/manifest.webmanifest"]);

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

	const isImmutableAsset =
		url.pathname.startsWith(STATIC_PREFIX) || STATIC_EXACT.has(url.pathname);
	if (!isImmutableAsset) return;

	event.respondWith(
		caches.open(CACHE_NAME).then(async (cache) => {
			const cached = await cache.match(req);
			if (cached !== undefined) return cached;
			const response = await fetch(req);
			if (response.ok && response.type === "basic") {
				void cache.put(req, response.clone());
			}
			return response;
		}),
	);
});
