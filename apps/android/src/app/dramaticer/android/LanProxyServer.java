package app.dramaticer.android;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * 固定远端源的回环 HTTP 代理。页面只持有独立回环 origin，远端凭据由本机代理持有。
 */
final class LanProxyServer implements AutoCloseable {
    private static final Set<String> HOP_HEADERS = Set.of(
            "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
            "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length", "expect");

    private final String remoteOrigin;
    private final URI remoteRoot;
    private final ServerSocket serverSocket;
    private final String origin;
    private final List<Socket> connections = new CopyOnWriteArrayList<>();
    private final Map<Socket, Thread> workers = new ConcurrentHashMap<>();
    private final Thread acceptThread;
    private volatile boolean stopped;

    private LanProxyServer(String remoteOrigin) throws IOException {
        this.remoteOrigin = remoteOrigin;
        this.remoteRoot = URI.create(remoteOrigin);
        serverSocket = bindDeterministicOrEphemeral(remoteOrigin);
        origin = "http://127.0.0.1:" + serverSocket.getLocalPort();
        acceptThread = new Thread(this::acceptLoop, "dramaticer-lan-proxy");
        acceptThread.start();
    }

    /** 按远端源确定性选择高位回环端口，冷启保持同一 Origin 以保留远端 UI localStorage；端口冲突时回退系统分配。 */
    private static ServerSocket bindDeterministicOrEphemeral(String remoteOrigin) throws IOException {
        int preferred = 40_000 + (Math.floorMod(remoteOrigin.toLowerCase(Locale.ROOT).hashCode(), 16_384));
        ServerSocket primary = new ServerSocket();
        try {
            primary.setReuseAddress(true);
            primary.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), preferred), 50);
            return primary;
        } catch (IOException ignored) {
            closeQuietly(primary);
        }
        ServerSocket fallback = new ServerSocket();
        fallback.setReuseAddress(true);
        fallback.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 50);
        return fallback;
    }

    static LanProxyServer start(String remoteOrigin) throws IOException {
        return new LanProxyServer(remoteOrigin);
    }

    String getOrigin() {
        return origin;
    }

    /** 将远端地址映射到独立回环地址；路径、查询参数与片段均保留。 */
    String proxyUrl(String absoluteUrl) {
        URI uri = URI.create(absoluteUrl);
        if (!remoteRoot.getScheme().equalsIgnoreCase(uri.getScheme())
                || !remoteRoot.getHost().equalsIgnoreCase(uri.getHost())
                || port(remoteRoot) != port(uri)) {
            throw new IllegalArgumentException("页面地址不属于已确认远端源");
        }
        String rawPath = uri.getRawPath();
        if (rawPath == null || rawPath.isEmpty()) rawPath = "/";
        String result = origin + rawPath;
        if (uri.getRawQuery() != null) result += "?" + uri.getRawQuery();
        if (uri.getRawFragment() != null) result += "#" + uri.getRawFragment();
        return result;
    }

    private static int port(URI uri) {
        return uri.getPort() >= 0 ? uri.getPort()
                : ("https".equalsIgnoreCase(uri.getScheme()) ? 443 : 80);
    }

    private void acceptLoop() {
        while (!stopped) {
            try {
                Socket socket = serverSocket.accept();
                if (stopped) {
                    socket.close();
                    return;
                }
                socket.setSoTimeout(30_000);
                connections.add(socket);
                Thread worker = new Thread(() -> serve(socket), "dramaticer-lan-proxy-client");
                workers.put(socket, worker);
                worker.start();
            } catch (IOException e) {
                if (!stopped) {
                    // 单个 accept 失败后继续接受后续连接；停止信号负责终止循环。
                }
            }
        }
    }

    private void serve(Socket socket) {
        try {
            InputStream input = socket.getInputStream();
            OutputStream output = socket.getOutputStream();
            while (!stopped) {
                Request request = Request.read(input);
                if (request == null) return;
                String host = request.headers.get("host");
                if (host == null || !hostMatchesProxy(host)) {
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Content-Type", "text/plain; charset=utf-8");
                    output.write(response(403, "Forbidden", new byte[0], Map.of(), headers));
                    output.flush();
                    return;
                }
                String incomingOrigin = request.headers.get("origin");
                if (incomingOrigin != null && !originMatchesProxy(incomingOrigin)) {
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Content-Type", "text/plain; charset=utf-8");
                    output.write(response(403, "Forbidden", new byte[0], Map.of(), headers));
                    output.flush();
                    return;
                }
                if (!isAllowedMethod(request.method) || request.target.startsWith("/") == false
                        || request.target.startsWith("//")) {
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Content-Type", "text/plain; charset=utf-8");
                    output.write(response(405, "Method Not Allowed", new byte[0], Map.of(), headers));
                    output.flush();
                    return;
                }
                proxy(request, output);
                // 所有代理响应都声明 Connection: close，避免复用半关闭连接。
                return;
            }
        } catch (IOException | IllegalArgumentException e) {
            // 客户端断开或请求格式错误只终止当前连接。
        } finally {
            connections.remove(socket);
            workers.remove(socket);
            closeQuietly(socket);
        }
    }

    private boolean hostMatchesProxy(String host) {
        String expectedHost = "127.0.0.1:" + serverSocket.getLocalPort();
        return expectedHost.equalsIgnoreCase(host.trim());
    }

    private boolean originMatchesProxy(String incomingOrigin) {
        return origin.equalsIgnoreCase(incomingOrigin.trim());
    }

    private static boolean isAllowedMethod(String method) {
        return "GET".equals(method) || "HEAD".equals(method) || "POST".equals(method)
                || "PUT".equals(method) || "DELETE".equals(method) || "PATCH".equals(method);
    }

    private String rewriteReferer(String referer) {
        String trimmed = referer.trim();
        if (trimmed.regionMatches(true, 0, origin, 0, origin.length())) {
            int rest = origin.length();
            if (rest == trimmed.length() || trimmed.charAt(rest) == '/' || trimmed.charAt(rest) == '?') {
                return remoteOrigin + trimmed.substring(rest);
            }
        }
        return trimmed;
    }

    private void proxy(Request request, OutputStream output) throws IOException {
        String target = remoteOrigin + request.target;
        URI targetUri = URI.create(target);
        boolean secure = "https".equalsIgnoreCase(targetUri.getScheme());
        Socket socket = secure
                ? SSLSocketFactory.getDefault().createSocket()
                : new Socket();
        connections.add(socket);
        try {
            if (stopped) {
                throw new IOException("代理已关闭");
            }
            socket.connect(new InetSocketAddress(targetUri.getHost(), port(targetUri)), 15_000);
            if (secure) {
                SSLSocket tls = (SSLSocket) socket;
                SSLParameters parameters = tls.getSSLParameters();
                parameters.setEndpointIdentificationAlgorithm("HTTPS");
                tls.setSSLParameters(parameters);
                tls.startHandshake();
            }
            socket.setSoTimeout(60_000);
            OutputStream upstreamOutput = socket.getOutputStream();
            InputStream upstreamInput = socket.getInputStream();
            StringBuilder head = new StringBuilder(request.method + " " + request.target + " HTTP/1.1\r\n");
            head.append("Host: ").append(targetUri.getRawAuthority()).append("\r\n");
            for (Map.Entry<String, String> header : request.headers.entrySet()) {
                String name = header.getKey();
                if (HOP_HEADERS.contains(name) || "accept-encoding".equals(name)) continue;
                if ("origin".equals(name)) {
                    head.append("Origin: ").append(remoteOrigin).append("\r\n");
                } else if ("referer".equals(name)) {
                    head.append("Referer: ").append(rewriteReferer(header.getValue())).append("\r\n");
                } else {
                    head.append(name).append(": ").append(header.getValue()).append("\r\n");
                }
            }
            head.append("Accept-Encoding: identity\r\n");
            head.append("Content-Length: ").append(request.body.length).append("\r\n");
            head.append("Connection: close\r\n\r\n");
            upstreamOutput.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
            upstreamOutput.write(request.body);
            upstreamOutput.flush();

            Map<String, List<String>> upstreamHeaders = readHeaders(upstreamInput);
            // 响应头读取完成后允许 SSE 长期空闲，数据到达时仍逐块转发。
            socket.setSoTimeout(0);
            String statusLine = upstreamHeaders.remove(":status").get(0);
            String[] statusParts = statusLine.split(" ", 3);
            int status = Integer.parseInt(statusParts[1]);
            String reason = statusParts.length > 2 ? statusParts[2] : "Response";
            Map<String, String> responseHeaders = new HashMap<>();
            List<String> cookies = new ArrayList<>();
            for (Map.Entry<String, List<String>> entry : upstreamHeaders.entrySet()) {
                String name = entry.getKey();
                if (HOP_HEADERS.contains(name) || "content-length".equals(name)) continue;
                if ("set-cookie".equals(name)) {
                    cookies.addAll(entry.getValue());
                } else if ("location".equals(name) && !entry.getValue().isEmpty()) {
                    responseHeaders.put(name, rewriteLocation(entry.getValue().get(0), target));
                } else {
                    responseHeaders.put(name, String.join(", ", entry.getValue()));
                }
            }
            if (!cookies.isEmpty()) {
                List<String> rewritten = new ArrayList<>();
                for (String cookie : cookies) rewritten.add(rewriteCookie(cookie));
                responseHeaders.put("Set-Cookie", String.join("\r\nSet-Cookie: ", rewritten));
            }
            long contentLength = -1L;
            List<String> lengths = upstreamHeaders.get("content-length");
            if (lengths != null && !lengths.isEmpty()) contentLength = Long.parseLong(lengths.get(0));
            boolean chunked = upstreamHeaders.getOrDefault("transfer-encoding", List.of())
                    .stream().anyMatch(value -> value.toLowerCase(Locale.ROOT).contains("chunked"));
            boolean noBody = status == 204 || status == 304 || "HEAD".equals(request.method);
            if (!noBody) {
                if (chunked) responseHeaders.put("Transfer-Encoding", "chunked");
                else if (contentLength >= 0) responseHeaders.put("Content-Length", Long.toString(contentLength));
                else responseHeaders.put("Transfer-Encoding", "chunked");
            }
            output.write(responseHeaders(status, reason, responseHeaders)
                    .getBytes(StandardCharsets.ISO_8859_1));
            output.flush();
            if (!noBody && contentLength != 0) {
                if (chunked) copyChunked(upstreamInput, output);
                else if (contentLength > 0) copyChunks(upstreamInput, output, contentLength);
                else copyToClose(upstreamInput, output);
            }
            output.flush();
        } finally {
            connections.remove(socket);
            closeQuietly(socket);
        }
    }

    private static Map<String, List<String>> readHeaders(InputStream input) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        int previous3 = -1, previous2 = -1, previous1 = -1, value, total = 0;
        while ((value = input.read()) != -1) {
            buffer.write(value);
            if (++total > 64 * 1024) throw new IOException("响应头过大");
            if (previous3 == '\r' && previous2 == '\n' && previous1 == '\r' && value == '\n') break;
            previous3 = previous2;
            previous2 = previous1;
            previous1 = value;
        }
        if (total == 0) throw new IOException("上游响应为空");
        String[] lines = buffer.toString(StandardCharsets.ISO_8859_1.name()).split("\r\n");
        Map<String, List<String>> headers = new HashMap<>();
        if (lines.length == 0) throw new IOException("上游响应无效");
        headers.put(":status", List.of(lines[0]));
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon <= 0) continue;
            String name = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
            headers.computeIfAbsent(name, ignored -> new ArrayList<>()).add(lines[i].substring(colon + 1).trim());
        }
        return headers;
    }

    private static void copyChunks(InputStream body, OutputStream output, long remaining) throws IOException {
        byte[] chunk = new byte[8192];
        while (remaining > 0) {
            int count = body.read(chunk, 0, (int) Math.min(chunk.length, remaining));
            if (count < 0) throw new IOException("上游响应提前结束");
            output.write(chunk, 0, count);
            output.flush();
            remaining -= count;
        }
    }

    private static void copyChunked(InputStream body, OutputStream output) throws IOException {
        byte[] chunk = new byte[8192];
        while (true) {
            long remaining = readChunkSize(body);
            if (remaining == 0) {
                while (readLine(body).length() != 0) { }
                output.write("0\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                output.flush();
                return;
            }
            while (remaining > 0) {
                int count = body.read(chunk, 0, (int) Math.min(chunk.length, remaining));
                if (count < 0) throw new IOException("上游分块响应提前结束");
                output.write((Integer.toHexString(count) + "\r\n").getBytes(StandardCharsets.US_ASCII));
                output.write(chunk, 0, count);
                output.write("\r\n".getBytes(StandardCharsets.US_ASCII));
                output.flush();
                remaining -= count;
            }
            if (readLine(body).length() != 0) throw new IOException("上游分块格式无效");
        }
    }

    private static long readChunkSize(InputStream input) throws IOException {
        String line = readLine(input);
        int semicolon = line.indexOf(';');
        if (semicolon >= 0) line = line.substring(0, semicolon);
        return Long.parseLong(line, 16);
    }

    private static String readLine(InputStream input) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        int value;
        while ((value = input.read()) != -1) {
            if (value == '\n') {
                int length = line.size();
                if (length > 0 && line.toByteArray()[length - 1] == '\r') {
                    return line.toString(StandardCharsets.US_ASCII.name()).substring(0, length - 1);
                }
                return line.toString(StandardCharsets.US_ASCII.name());
            }
            line.write(value);
            if (line.size() > 8192) throw new IOException("上游响应行过大");
        }
        throw new IOException("上游响应行不完整");
    }

    private static void copyToClose(InputStream body, OutputStream output) throws IOException {
        byte[] chunk = new byte[8192];
        int count;
        while ((count = body.read(chunk)) != -1) {
            if (count == 0) continue;
            output.write((Integer.toHexString(count) + "\r\n").getBytes(StandardCharsets.US_ASCII));
            output.write(chunk, 0, count);
            output.write("\r\n".getBytes(StandardCharsets.US_ASCII));
            output.flush();
        }
        output.write("0\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
    }

    private String rewriteLocation(String location, String requestUrl) {
        try {
            URI resolved = URI.create(requestUrl).resolve(location);
            if (remoteRoot.getScheme().equalsIgnoreCase(resolved.getScheme())
                    && remoteRoot.getHost().equalsIgnoreCase(resolved.getHost())
                    && port(remoteRoot) == port(resolved)) {
                return proxyUrl(resolved.toString());
            }
            return location;
        } catch (IllegalArgumentException e) {
            return location;
        }
    }

    private static String rewriteCookie(String cookie) {
        String[] parts = cookie.split(";");
        StringBuilder result = new StringBuilder(parts[0].trim());
        for (int i = 1; i < parts.length; i++) {
            String attribute = parts[i].trim();
            int equals = attribute.indexOf('=');
            String name = equals >= 0 ? attribute.substring(0, equals).trim() : attribute;
            if ("secure".equalsIgnoreCase(name) || "domain".equalsIgnoreCase(name)) continue;
            result.append("; ").append(attribute);
        }
        return result.toString();
    }

    private static String responseHeaders(int status, String reason, Map<String, String> headers) {
        StringBuilder response = new StringBuilder("HTTP/1.1 " + status + " "
                + (reason == null ? "Response" : reason) + "\r\n");
        for (Map.Entry<String, String> header : headers.entrySet()) {
            response.append(header.getKey()).append(": ").append(header.getValue()).append("\r\n");
        }
        return response.append("Connection: close\r\n\r\n").toString();
    }

    private static byte[] response(int status, String reason, byte[] content,
            Map<String, String> requestHeaders, Map<String, String> responseHeaders) {
        responseHeaders.put("Content-Length", Integer.toString(content.length));
        return (responseHeaders(status, reason, responseHeaders)
                + new String(content, StandardCharsets.UTF_8)).getBytes(StandardCharsets.ISO_8859_1);
    }

    /** 立即关闭监听端口与全部上下游连接以唤醒阻塞读；不阻塞调用线程。 */
    void closeAsync() {
        stopped = true;
        closeQuietly(serverSocket);
        for (Socket socket : connections) closeQuietly(socket);
        for (Thread worker : workers.values()) {
            worker.interrupt();
        }
        Thread reaper = new Thread(this::close, "dramaticer-lan-proxy-close");
        reaper.setDaemon(true);
        reaper.start();
    }

    @Override
    public void close() {
        stopped = true;
        closeQuietly(serverSocket);
        for (Socket socket : connections) closeQuietly(socket);
        for (Thread worker : workers.values()) {
            worker.interrupt();
        }
        if (Thread.currentThread() != acceptThread) {
            try {
                acceptThread.join(5000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        for (Map.Entry<Socket, Thread> entry : workers.entrySet()) {
            try {
                entry.getValue().join(5000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private static void closeQuietly(Socket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
            // 已关闭无需重复处理。
        }
    }

    private static void closeQuietly(ServerSocket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
            // 已关闭无需重复处理。
        }
    }

    private static final class Request {
        final String method;
        final String target;
        final Map<String, String> headers;
        final byte[] body;

        Request(String method, String target, Map<String, String> headers, byte[] body) {
            this.method = method;
            this.target = target;
            this.headers = headers;
            this.body = body;
        }

        static Request read(InputStream input) throws IOException {
            ByteArrayOutputStream headerBuffer = new ByteArrayOutputStream();
            int previous3 = -1, previous2 = -1, previous1 = -1;
            int value;
            int total = 0;
            while ((value = input.read()) != -1) {
                headerBuffer.write(value);
                total++;
                if (total > 32 * 1024) throw new IOException("请求头过大");
                if (previous3 == '\r' && previous2 == '\n' && previous1 == '\r' && value == '\n') break;
                previous3 = previous2;
                previous2 = previous1;
                previous1 = value;
            }
            if (total == 0) return null;
            String headerText = headerBuffer.toString(StandardCharsets.ISO_8859_1.name());
            String[] lines = headerText.split("\r\n");
            if (lines.length == 0) throw new IOException("空请求");
            String[] requestLine = lines[0].split(" ", 3);
            if (requestLine.length != 3) throw new IOException("请求行无效");
            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon <= 0) continue;
                String name = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
                String header = lines[i].substring(colon + 1).trim();
                headers.merge(name, header, (oldValue, newValue) -> oldValue + ", " + newValue);
            }
            if (headers.containsKey("transfer-encoding")) {
                // 浏览器发送的 POST/PUT 使用 Content-Length；拒绝分块请求以避免误解帧。
                throw new IOException("不支持分块请求");
            }
            int length = 0;
            String contentLength = headers.get("content-length");
            if (contentLength != null) {
                length = Integer.parseInt(contentLength);
                if (length < 0 || length > 64 * 1024 * 1024) throw new IOException("请求体大小无效");
            }
            byte[] body = new byte[length];
            int offset = 0;
            while (offset < length) {
                int count = input.read(body, offset, length - offset);
                if (count < 0) throw new IOException("请求体不完整");
                offset += count;
            }
            return new Request(requestLine[0], requestLine[1], headers, body);
        }
    }
}
