import { lookup } from 'node:dns/promises';
import net from 'node:net';
import WordExtractor from 'word-extractor';
import { parseDocxArrayBuffer, tidyText } from '@/lib/docx-parser';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const ALLOWED_EXTENSIONS: readonly string[] = ['.docx', '.doc', '.pdf', '.txt', '.md'];

const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'localhost.localdomain',
]);

function getExtension(fileName: string): string {
  const clean = fileName.split('?')[0].split('#')[0].trim();
  const dotIndex = clean.lastIndexOf('.');
  return dotIndex >= 0 ? clean.slice(dotIndex).toLowerCase() : '';
}

function normalizeMime(contentType?: string): string {
  return (contentType ?? '').split(';')[0].trim().toLowerCase();
}

function extractCharset(contentType?: string): string | null {
  if (!contentType) return null;
  const match = /charset\s*=\s*["']?([A-Za-z0-9_-]+)["']?/i.exec(contentType);
  return match ? match[1].toLowerCase() : null;
}

function decodeTextBuffer(buffer: Buffer, contentType?: string): string {
  const charset = extractCharset(contentType);
  if (charset && (charset === 'gbk' || charset === 'gb2312' || charset === 'gb18030')) {
    try {
      return new TextDecoder('gb18030', { fatal: false }).decode(buffer);
    } catch {
      // ignore and fall back to utf-8
    }
  }

  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  if (!utf8.includes('\uFFFD')) {
    return utf8;
  }

  try {
    return new TextDecoder('gb18030', { fatal: false }).decode(buffer);
  } catch {
    return utf8;
  }
}

function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos|nbsp|mdash|ndash|hellip|ldquo|rdquo|lsquo|rsquo);/g,
    (whole, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        case 'nbsp':
          return ' ';
        case 'mdash':
          return '—';
        case 'ndash':
          return '–';
        case 'hellip':
          return '…';
        case 'ldquo':
          return '“';
        case 'rdquo':
          return '”';
        case 'lsquo':
          return '‘';
        case 'rsquo':
          return '’';
        default: {
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16);
            return !Number.isNaN(code) && code >= 0 && code <= 0x10ffff
              ? String.fromCodePoint(code)
              : whole;
          }
          if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10);
            return !Number.isNaN(code) && code >= 0 && code <= 0x10ffff
              ? String.fromCodePoint(code)
              : whole;
          }
          return whole;
        }
      }
    },
  );
}

function htmlToText(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:td|th)\s*>/gi, '\t')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  return tidyText(decodeHtmlEntities(cleaned));
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const { getDocumentProxy, extractText } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  try {
    const result = await extractText(pdf, { mergePages: true });
    const raw = Array.isArray(result.text) ? result.text.join('\n') : (result.text ?? '');
    return tidyText(raw);
  } finally {
    if (typeof pdf.loadingTask?.destroy === 'function') {
      await pdf.loadingTask.destroy().catch(() => {});
    }
  }
}

async function extractDocText(buffer: Buffer): Promise<string> {
  let body = '';
  try {
    const extractor = new WordExtractor();
    const doc = await extractor.extract(buffer);
    body = tidyText(doc.getBody() ?? '');
  } catch {
    throw new Error('这份 .doc 文件暂时无法解析，建议用 Word 或 WPS 另存为 .docx 后再试');
  }

  if (!body) {
    throw new Error('没能从这份 .doc 文件里读到文字，建议另存为 .docx 后再试');
  }
  return body;
}

function looksLikePdf(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

function looksLikeOleDoc(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0
  );
}

function looksLikeZip(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  );
}

function looksLikeHtml(buffer: Buffer): boolean {
  const head = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

export async function extractTextFromBuffer(
  buffer: Buffer,
  fileName: string,
  contentType?: string,
): Promise<string> {
  if (buffer.byteLength === 0) {
    throw new Error('这个文件是空的');
  }
  if (buffer.byteLength > MAX_FILE_BYTES) {
    throw new Error('文件不能超过 20MB');
  }

  const ext = getExtension(fileName);
  const mime = normalizeMime(contentType);

  let text = '';

  if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    text = await parseDocxArrayBuffer(buffer);
  } else if (ext === '.pdf' || mime === 'application/pdf') {
    text = await extractPdfText(buffer);
  } else if (ext === '.doc' || mime === 'application/msword') {
    text = await extractDocText(buffer);
  } else if (
    ext === '.txt' ||
    ext === '.md' ||
    mime === 'text/plain' ||
    mime === 'text/markdown'
  ) {
    text = tidyText(decodeTextBuffer(buffer, contentType));
  } else if (
    mime === 'text/html' ||
    mime === 'application/xhtml+xml' ||
    ext === '.html' ||
    ext === '.htm'
  ) {
    text = htmlToText(decodeTextBuffer(buffer, contentType));
  } else if (!ext || mime === 'application/octet-stream') {
    if (looksLikePdf(buffer)) {
      text = await extractPdfText(buffer);
    } else if (looksLikeOleDoc(buffer)) {
      text = await extractDocText(buffer);
    } else if (looksLikeZip(buffer)) {
      text = await parseDocxArrayBuffer(buffer);
    } else if (looksLikeHtml(buffer)) {
      text = htmlToText(decodeTextBuffer(buffer, contentType));
    } else if (mime.startsWith('text/') || mime === '') {
      text = tidyText(decodeTextBuffer(buffer, contentType));
    } else {
      throw new Error('暂时只支持 .docx / .doc / .pdf / .txt / .md 文件');
    }
  } else {
    throw new Error('暂时只支持 .docx / .doc / .pdf / .txt / .md 文件');
  }

  if (!text.trim()) {
    throw new Error('没能从这个文件里读到文字，换一份文件试试？');
  }

  return text;
}

function parseIpv4Number(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number.parseInt(part, 10);
    if (num < 0 || num > 255) return null;
    value = ((value << 8) | num) >>> 0;
  }
  return value;
}

function isBlockedIpv4Number(n: number): boolean {
  const firstOctet = n >>> 24;
  const top16 = n >>> 16;
  const top24 = n >>> 8;

  if (firstOctet === 0) return true; // 0.0.0.0/8
  if (firstOctet === 10) return true; // 10.0.0.0/8
  if ((n & 0xffc00000) >>> 0 === 0x64400000) return true; // 100.64.0.0/10 (CGNAT)
  if (firstOctet === 127) return true; // 127.0.0.0/8 (loopback)
  if (top16 === 0xa9fe) return true; // 169.254.0.0/16 (link-local)
  if ((n & 0xfff00000) >>> 0 === 0xac100000) return true; // 172.16.0.0/12
  if (top24 === 0xc00000) return true; // 192.0.0.0/24
  if (top24 === 0xc00002) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (top16 === 0xc0a8) return true; // 192.168.0.0/16
  if ((n & 0xfffe0000) >>> 0 === 0xc6120000) return true; // 198.18.0.0/15
  if (top24 === 0xc63364) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (top24 === 0xcb0071) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (n >>> 28 >= 14) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return false;
}

function parseIpv6Hextets(raw: string): number[] | null {
  let clean = raw.split('%')[0].toLowerCase();

  if (clean.includes('.')) {
    const lastColon = clean.lastIndexOf(':');
    if (lastColon < 0) return null;
    const ipv4Num = parseIpv4Number(clean.slice(lastColon + 1));
    if (ipv4Num === null) return null;
    const hi = ((ipv4Num >>> 16) & 0xffff).toString(16);
    const lo = (ipv4Num & 0xffff).toString(16);
    clean = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = clean.split('::');
  if (doubleColonParts.length > 2) return null;

  let groups: string[];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  } else {
    groups = clean.split(':');
    if (groups.length !== 8) return null;
  }

  const hextets: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    hextets.push(Number.parseInt(group, 16));
  }
  return hextets;
}

function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.split('%')[0];
  const ipVersion = net.isIP(ip);

  if (ipVersion === 4) {
    const num = parseIpv4Number(ip);
    return num === null ? true : isBlockedIpv4Number(num);
  }

  if (ipVersion === 6) {
    const h = parseIpv6Hextets(ip);
    if (!h) return true;

    // :: (unspecified) and ::1 (loopback)
    if (h.every((v) => v === 0)) return true;
    if (h.slice(0, 7).every((v) => v === 0) && h[7] === 1) return true;

    // ::ffff:0:0/96 (IPv4-mapped IPv6) and ::/96 (IPv4-compatible)
    if (h.slice(0, 5).every((v) => v === 0) && (h[5] === 0xffff || h[5] === 0)) {
      const embeddedIpv4 = ((h[6] << 16) | h[7]) >>> 0;
      return isBlockedIpv4Number(embeddedIpv4);
    }

    // 64:ff9b::/96 (NAT64 well-known)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      const embeddedIpv4 = ((h[6] << 16) | h[7]) >>> 0;
      return isBlockedIpv4Number(embeddedIpv4);
    }

    // 64:ff9b:1::/48 (NAT64 local-use)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;

    // 100::/64 (discard prefix)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;

    // 2001:db8::/32 (documentation)
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

    // 2002::/16 (6to4 embedding IPv4)
    if (h[0] === 0x2002) {
      const embeddedIpv4 = ((h[1] << 16) | h[2]) >>> 0;
      if (isBlockedIpv4Number(embeddedIpv4)) return true;
    }

    // fc00::/7 (Unique Local Address)
    if ((h[0] & 0xfe00) === 0xfc00) return true;

    // fe80::/10 (Link-local) and fec0::/10 (Site-local deprecated)
    if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0) return true;

    // ff00::/8 (Multicast)
    if ((h[0] & 0xff00) === 0xff00) return true;

    return false;
  }

  return true;
}

function normalizeHost(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIndex = host.indexOf('%');
  if (zoneIndex >= 0) {
    host = host.slice(0, zoneIndex);
  }
  return host.replace(/\.+$/, '');
}

async function assertSafePublicUrl(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('链接格式不对，需要以 http:// 或 https:// 开头');
  }
  if (url.username || url.password) {
    throw new Error('出于安全限制，链接中不能包含用户名或密码');
  }

  const host = normalizeHost(url.hostname);
  if (!host) {
    throw new Error('链接格式不对，缺少有效域名');
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    throw new Error('出于安全限制，不支持访问内网或本地地址');
  }

  if (net.isIP(host) !== 0) {
    if (isBlockedIp(host)) {
      throw new Error('出于安全限制，不支持访问内网或本地地址');
    }
    return;
  }

  let records: { address: string; family: number }[];
  try {
    records = await lookup(host, { all: true });
  } catch {
    throw new Error('无法解析该链接的域名，请检查链接是否正确');
  }

  if (records.length === 0) {
    throw new Error('无法解析该链接的域名，请检查链接是否正确');
  }

  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new Error('出于安全限制，不支持访问内网或本地地址');
    }
  }
}

function fileNameFromContentDisposition(header: string | null): string | undefined {
  if (!header) return undefined;

  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      // ignore malformed encoding
    }
  }

  const basicMatch = /filename\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(header);
  const raw = (basicMatch?.[1] ?? basicMatch?.[2])?.trim();
  return raw || undefined;
}

function inferFileNameFromUrl(
  url: URL,
  contentDisposition: string | null,
  contentType: string,
  preferredName?: string,
): string {
  if (preferredName && getExtension(preferredName)) {
    return preferredName;
  }

  const fromDisposition = fileNameFromContentDisposition(contentDisposition);
  if (fromDisposition && getExtension(fromDisposition)) {
    return fromDisposition;
  }

  const lastSegment = url.pathname.split('/').filter(Boolean).pop();
  if (lastSegment) {
    try {
      const decoded = decodeURIComponent(lastSegment).trim();
      if (getExtension(decoded)) return decoded;
    } catch {
      if (getExtension(lastSegment)) return lastSegment;
    }
  }

  const mime = normalizeMime(contentType);
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return 'document.docx';
  }
  if (mime === 'application/msword') return 'document.doc';
  if (mime === 'application/pdf') return 'document.pdf';
  if (mime === 'text/markdown') return 'document.md';
  if (mime === 'text/plain') return 'document.txt';
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'page.html';

  return preferredName || fromDisposition || 'document';
}

async function readResponseWithLimit(response: Response): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const expected = Number.parseInt(contentLengthHeader, 10);
    if (!Number.isNaN(expected) && expected > MAX_FILE_BYTES) {
      await response.body?.cancel().catch(() => {});
      throw new Error('文档太大了，请使用 20MB 以内的文件');
    }
  }

  if (!response.body) {
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > MAX_FILE_BYTES) {
      throw new Error('文档太大了，请使用 20MB 以内的文件');
    }
    return Buffer.from(arrayBuffer);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_FILE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('文档太大了，请使用 20MB 以内的文件');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes);
}

export async function extractTextFromUrl(rawUrl: string, fileName?: string): Promise<string> {
  let currentUrl: URL;
  try {
    currentUrl = new URL(rawUrl.trim());
  } catch {
    throw new Error('链接格式不对，需要以 http:// 或 https:// 开头');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await assertSafePublicUrl(currentUrl);

      const response = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'ActivityExtractor/1.0',
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!location) {
          throw new Error('链接重定向无效');
        }
        if (hop >= MAX_REDIRECTS) {
          throw new Error('链接重定向次数过多');
        }
        try {
          currentUrl = new URL(location, currentUrl);
        } catch {
          throw new Error('链接重定向地址无效');
        }
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`文档下载失败（HTTP ${response.status}）`);
      }

      const contentType = response.headers.get('content-type') ?? '';
      const contentDisposition = response.headers.get('content-disposition');
      const buffer = await readResponseWithLimit(response);
      const effectiveName = inferFileNameFromUrl(
        currentUrl,
        contentDisposition,
        contentType,
        fileName,
      );

      return await extractTextFromBuffer(buffer, effectiveName, contentType);
    }

    throw new Error('链接重定向次数过多');
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('下载文档超时，请稍后再试');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
