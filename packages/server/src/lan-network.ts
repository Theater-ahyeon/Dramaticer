import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";

const VIRTUAL_NIC_PATTERN =
	/(?:^|[\s_-])(vethernet|wsl|hyper-v|docker|br-|virbr|vmnet|vboxnet|virtualbox|vmware|utun|tun\d*|tap\d*|tailscale|zerotier|zt[a-z0-9]*|wg\d*|hamachi|loopback|npcap)/i;

/** 判断网卡名是否属于常见虚拟/隧道/容器适配器（配对二维码应优先选物理 Wi-Fi / 有线局域网地址）。 */
export function isVirtualNetworkInterface(name: string): boolean {
	return VIRTUAL_NIC_PATTERN.test(name);
}

/** 按「物理局域网私有地址 → 虚拟局域网私有地址 → 其他非回环 IPv4」排序并去重。 */
export function rankLanIpv4Interfaces(
	interfaces: Readonly<
		Record<string, readonly os.NetworkInterfaceInfo[] | undefined>
	>,
): readonly string[] {
	const physicalPrivate: string[] = [];
	const virtualPrivate: string[] = [];
	const otherIps: string[] = [];
	const seen = new Set<string>();
	for (const [name, entries] of Object.entries(interfaces)) {
		if (entries === undefined) continue;
		const isVirtual = isVirtualNetworkInterface(name);
		for (const item of entries) {
			if (item.family !== "IPv4" || item.internal) continue;
			if (seen.has(item.address)) continue;
			seen.add(item.address);
			if (isPrivateIpv4(item.address)) {
				if (isVirtual) virtualPrivate.push(item.address);
				else physicalPrivate.push(item.address);
			} else {
				otherIps.push(item.address);
			}
		}
	}
	return [...physicalPrivate, ...virtualPrivate, ...otherIps];
}

export function discoverLanIpv4s(): readonly string[] {
	return rankLanIpv4Interfaces(os.networkInterfaces());
}

function isPrivateIpv4(ip: string): boolean {
	if (ip.startsWith("192.168.") || ip.startsWith("10.")) return true;
	const parts = ip.split(".").map(Number);
	return parts[0] === 172 && (parts[1] ?? 0) >= 16 && (parts[1] ?? 0) <= 31;
}

export function buildLanUrls(
	ips: readonly string[],
	port: number,
): readonly string[] {
	return ips.map((ip) => `http://${ip}:${port}`);
}

export async function bindLanServer(params: {
	readonly createListener: () => http.RequestListener;
	readonly targetPort: number;
	readonly fallbackOnConflict: boolean;
	readonly mainPort: number | null;
	readonly log: (line: string) => void;
}): Promise<{ readonly server: http.Server; readonly boundPort: number }> {
	const { createListener, targetPort, fallbackOnConflict, mainPort, log } =
		params;
	if (
		targetPort > 0 &&
		fallbackOnConflict &&
		(mainPort === targetPort || !(await isPortFreeOnLoopback(targetPort)))
	) {
		log(`局域网首选端口 ${targetPort} 已被占用，已回退到系统自动分配端口`);
		return listenNewServer(createListener, 0);
	}
	try {
		return await listenNewServer(createListener, targetPort);
	} catch (error) {
		if (
			!fallbackOnConflict ||
			targetPort === 0 ||
			!isPortConflictError(error)
		) {
			throw error;
		}
		log(`局域网首选端口 ${targetPort} 冲突，已回退到系统自动分配端口`);
		return listenNewServer(createListener, 0);
	}
}

async function listenNewServer(
	createListener: () => http.RequestListener,
	port: number,
): Promise<{ readonly server: http.Server; readonly boundPort: number }> {
	const server = http.createServer(createListener());
	try {
		await listenServer(server, port, "0.0.0.0");
		const addr = server.address() as AddressInfo;
		return { server, boundPort: addr.port };
	} catch (error) {
		server.close();
		throw error;
	}
}

export function listenServer(
	server: http.Server,
	port: number,
	host: string,
): Promise<void> {
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	const onError = (error: Error): void => {
		server.off("listening", onListening);
		reject(error);
	};
	const onListening = (): void => {
		server.off("error", onError);
		resolve();
	};
	server.once("error", onError);
	server.once("listening", onListening);
	server.listen(port, host);
	return promise;
}

export async function isPortFreeOnLoopback(port: number): Promise<boolean> {
	if (port === 0) return true;
	const probe = net.createServer();
	try {
		await new Promise<void>((resolve, reject) => {
			probe.once("error", reject);
			probe.listen(port, "127.0.0.1", () => resolve());
		});
		return true;
	} catch {
		return false;
	} finally {
		if (probe.listening) {
			await new Promise<void>((resolve) => {
				probe.close(() => resolve());
			});
		}
	}
}

export function isPortConflictError(error: unknown): boolean {
	if (typeof error !== "object" || error === null) return false;
	const code = (error as NodeJS.ErrnoException).code;
	return code === "EADDRINUSE" || code === "EACCES";
}

export function closeLanServer(server: http.Server): Promise<void> {
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	server.close((error) => (error ? reject(error) : resolve()));
	server.closeAllConnections();
	return promise;
}
