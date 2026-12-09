/**
 * 校验公网 HTTPS Webhook 地址（兼容不支持全局 URL 构造器的小程序基础库）
 * 拒绝非 https、内嵌凭证、localhost、内网网段与链路本地地址，防止 SSRF。
 */
export function isAllowedHttpsWebhook(rawUrl: string): boolean {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 512) {
    return false;
  }

  const match = /^https:\/\/([^/?#]+)(?:[/?#].*)?$/i.exec(trimmed);
  if (!match) {
    return false;
  }

  const authority = match[1];
  // 拒绝 user:pass@host 形式
  if (authority.includes('@')) {
    return false;
  }

  let host = authority;
  if (host.startsWith('[')) {
    const endBracket = host.indexOf(']');
    if (endBracket <= 1) return false;
    host = host.slice(1, endBracket);
    const rest = authority.slice(endBracket + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return false;
  } else {
    const colonIdx = host.indexOf(':');
    if (colonIdx >= 0) {
      const portPart = host.slice(colonIdx + 1);
      if (!/^\d{1,5}$/.test(portPart)) return false;
      host = host.slice(0, colonIdx);
    }
  }

  const lower = host.toLowerCase().replace(/\.+$/, '');
  if (!lower) {
    return false;
  }

  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return false;
  }

  // IPv6 私有/回环/链路本地/映射地址拦截
  if (lower.includes(':')) {
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('::ffff:')
    ) {
      return false;
    }
    return true;
  }

  // IPv4 私有/保留/环回/链路本地网段拦截
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }

  // 公网域名至少包含一个点且不包含非法空白字符
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(lower);
}

/** 将输入框字符串安全解析为正整数，空值或非法值返回 fallback */
export function parsePositiveInt(
  text: string | number,
  fallback: number,
  max = 3650
): number {
  const n = typeof text === 'number' ? Math.floor(text) : parseInt(String(text || '').trim(), 10);
  if (Number.isFinite(n) && n >= 1) {
    return Math.min(n, max);
  }
  return fallback;
}
