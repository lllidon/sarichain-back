export function safePath(value?: string) {
  if (typeof value !== 'string' || !value.startsWith('/')) return undefined;
  try { return new URL(value, 'https://dehaat.invalid').pathname.slice(0, 300); } catch { return undefined; }
}

export function safeProperties(input?: Record<string, unknown>) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const output: Record<string, string | number> = {};
  const strings = ['productId', 'productName', 'productCode', 'offerId', 'orderId', 'categoryId', 'unitId', 'productSlug', 'categorySlug', 'cartType', 'searchTerm', 'referrerHost', 'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent'];
  for (const key of strings) {
    const value = input[key];
    if (typeof value !== 'string') continue;
    const normalized = value.trim().slice(0, key === 'searchTerm' ? 100 : 80);
    if (!normalized) continue;
    if (key === 'productId' || key === 'offerId' || key === 'categoryId') {
      if (/^[a-f\d]{24}$/i.test(normalized)) output[key] = normalized;
      continue;
    }
    if (key === 'orderId') {
      if (/^[a-f\d]{64}$/i.test(normalized)) output[key] = normalized;
      continue;
    }
    if (['searchTerm', 'referrerHost', 'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent'].includes(key) && (/[+]?\d{10,}/.test(normalized) || /\S+@\S+\.\S+/.test(normalized))) continue;
    output[key] = normalized;
  }
  for (const key of ['quantity', 'resultCount']) {
    const value = input[key];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1000000) output[key] = value;
  }
  return output;
}

export function userAgentSummary(value?: string) {
  const ua = value ?? '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Other';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other';
  const device = /iPad|Tablet/.test(ua) ? 'tablet' : /Mobile|Android|iPhone/.test(ua) ? 'mobile' : 'desktop';
  return { browser, os, device };
}
