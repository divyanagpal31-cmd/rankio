// Connect to the IP we validated, while retaining the original TLS hostname.
// Resolving first and then calling fetch(hostname) would permit DNS rebinding.
const MAX_BODY = 2 * 1024 * 1024;
const MAX_HEADERS = 64 * 1024;
const MAX_REDIRECTS = 5;

function publicV4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = p;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}

function publicIp(ip: string): boolean {
  if (!ip.includes(":")) return publicV4(ip);
  // Only global unicast IPv6. Exclude transition and documentation ranges.
  const value = ip.toLowerCase();
  if (value.includes(".") || value.includes("%")) return false;
  const parts = value.split("::");
  if (parts.length > 2) return false;
  const left = parts[0] ? parts[0].split(":") : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (parts.length === 1 && missing !== 0) || (parts.length === 2 && missing < 1)) return false;
  const words = [...left, ...Array(missing).fill("0"), ...right];
  if (words.some(w => !/^[0-9a-f]{1,4}$/.test(w))) return false;
  const n = words.map(w => parseInt(w, 16));
  return n[0] >= 0x2000 && n[0] <= 0x3fff &&
    !(n[0] === 0x2001 && (n[1] < 0x0200 || n[1] === 0x0db8)) &&
    n[0] !== 0x2002 && !(n[0] === 0x3fff && n[1] < 0x1000);
}

export async function publicAddresses(raw: string): Promise<{ url: URL; addresses: string[] }> {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      (url.port && url.port !== (url.protocol === "https:" ? "443" : "80"))) {
    throw new Error("Only public HTTP and HTTPS websites on standard ports are allowed.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host || host === "localhost" || /\.(localhost|local|internal|lan|home)$/.test(host)) {
    throw new Error("Local websites are not allowed.");
  }
  let addresses: string[];
  if (host.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    addresses = [host];
  } else {
    const results = await Promise.allSettled([
      Deno.resolveDns(host, "A"), Deno.resolveDns(host, "AAAA"),
    ]);
    addresses = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
  }
  if (!addresses.length || addresses.some(ip => !publicIp(ip))) {
    throw new Error("Website does not resolve exclusively to public addresses.");
  }
  return { url, addresses };
}

function join(chunks: Uint8Array[], length: number): Uint8Array {
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}

function decodeChunks(data: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let pos = 0, size = 0;
  const line = () => {
    const start = pos;
    while (pos + 1 < data.length && !(data[pos] === 13 && data[pos + 1] === 10)) pos++;
    if (pos + 1 >= data.length) throw new Error("Invalid chunked response.");
    const result = new TextDecoder().decode(data.subarray(start, pos));
    pos += 2;
    return result;
  };
  while (true) {
    const raw = line().split(";")[0].trim();
    if (!/^[0-9a-f]+$/i.test(raw)) throw new Error("Invalid chunk size.");
    const length = parseInt(raw, 16);
    if (!length) return join(chunks, size);
    if (size + length > MAX_BODY || pos + length + 2 > data.length) throw new Error("Response too large or incomplete.");
    chunks.push(data.subarray(pos, pos + length));
    size += length;
    pos += length;
    if (data[pos] !== 13 || data[pos + 1] !== 10) throw new Error("Invalid chunk terminator.");
    pos += 2;
  }
}

export async function readBounded(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("Response exceeds the size limit.");
      chunks.push(value);
    }
    return join(chunks, size);
  } finally { await reader.cancel().catch(() => {}); }
}

export async function fetchPublic(raw: string, timeoutMs: number, method: "GET" | "HEAD" = "GET") {
  let connection: Deno.Conn | undefined;
  let expired = false;
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      try { connection?.close(); } catch { /* already closed */ }
      reject(new Error("Website request timed out."));
    }, timeoutMs);
  });
  const run = async () => {
    let current = raw;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const { url, addresses } = await publicAddresses(current);
      if (expired) throw new Error("Website request timed out.");
      const hostname = url.hostname.replace(/^\[|\]$/g, "");
      const port = url.protocol === "https:" ? 443 : 80;
      try {
        connection = await Deno.connect({ hostname: addresses[0], port });
        if (expired) throw new Error("Website request timed out.");
        if (url.protocol === "https:") connection = await Deno.startTls(connection, { hostname });
        const path = url.pathname + url.search;
        const request = new TextEncoder().encode(
          `${method} ${path} HTTP/1.1\r\nHost: ${url.host}\r\nUser-Agent: RankioBot/1.0 (+https://rankio.ai)\r\nAccept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n`,
        );
        let written = 0;
        while (written < request.length) written += await connection.write(request.subarray(written));
        const chunks: Uint8Array[] = [];
        let size = 0;
        const buffer = new Uint8Array(16384);
        while (true) {
          const n = await connection.read(buffer);
          if (n === null) break;
          size += n;
          if (size > MAX_BODY + MAX_HEADERS) throw new Error("Response exceeds the size limit.");
          chunks.push(buffer.slice(0, n));
        }
        const bytes = join(chunks, size);
        let end = -1;
        for (let i = 0; i + 3 < Math.min(size, MAX_HEADERS); i++) {
          if (bytes[i] === 13 && bytes[i+1] === 10 && bytes[i+2] === 13 && bytes[i+3] === 10) { end = i; break; }
        }
        if (end < 0) throw new Error("Invalid or oversized response headers.");
        const lines = new TextDecoder().decode(bytes.subarray(0, end)).split("\r\n");
        const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(lines.shift() ?? "")?.[1]);
        if (!status) throw new Error("Invalid HTTP response.");
        const headers = new Headers();
        for (const line of lines) {
          const colon = line.indexOf(":");
          if (colon > 0) headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
        }
        const location = headers.get("location");
        if ([301, 302, 303, 307, 308].includes(status) && location) {
          current = new URL(location, url).toString();
          continue;
        }
        let body = bytes.subarray(end + 4);
        if (method === "HEAD") body = new Uint8Array();
        else {
          if (headers.get("transfer-encoding")?.toLowerCase().includes("chunked")) body = decodeChunks(body);
          if (body.length > MAX_BODY) throw new Error("Response exceeds the size limit.");
          const encoding = headers.get("content-encoding")?.toLowerCase();
          if (encoding && encoding !== "identity") {
            if (encoding !== "gzip" && encoding !== "deflate") throw new Error("Unsupported response encoding.");
            const stream = new Blob([body.slice().buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream(encoding));
            body = await readBounded(stream, MAX_BODY);
          }
        }
        return { ok: status >= 200 && status < 300, status, headers, text: new TextDecoder().decode(body) };
      } finally {
        try { connection?.close(); } catch { /* already closed */ }
        connection = undefined;
      }
    }
    throw new Error("Too many website redirects.");
  };
  try { return await Promise.race([run(), timeout]); }
  finally { clearTimeout(timer); }
}
