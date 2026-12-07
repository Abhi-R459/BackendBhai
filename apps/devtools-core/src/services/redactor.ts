const SENSITIVE_HEADERS = ['authorization', 'cookie', 'x-api-key', 'x-auth-token'];
const CAPTURED_HEADERS = new Set(['custom.http.request.headers', 'custom.http.response.headers']);
const SENSITIVE_BODY_FIELDS = ['password', 'token', 'secret', 'credit_card', 'ssn'];

function redactRecursive(obj: any): any {
  if (Array.isArray(obj)) {
    return obj.map(item => redactRecursive(item));
  } else if (obj !== null && typeof obj === 'object') {
    const redacted: any = {};
    for (const key of Object.keys(obj)) {
      if (SENSITIVE_BODY_FIELDS.some(f => key.toLowerCase().includes(f))) {
        redacted[key] = '***';
      } else {
        redacted[key] = redactRecursive(obj[key]);
      }
    }
    return redacted;
  }
  return obj;
}

export function redactSpanAttributes(attributes: Record<string, any>): Record<string, any> {
  if (!attributes) return {};
  const redacted = { ...attributes };
  for (const key of Object.keys(redacted)) {
    if (CAPTURED_HEADERS.has(key)) {
      redacted[key] = JSON.stringify(redactHeaders(redacted[key]));
      continue;
    }
    if (SENSITIVE_HEADERS.some(h => key.toLowerCase().includes(h))) {
      redacted[key] = '**REDACTED**';
    }
    if (key.includes('body') && typeof redacted[key] === 'string') {
      try {
        const parsed = JSON.parse(redacted[key]);
        redacted[key] = JSON.stringify(redactRecursive(parsed));
      } catch { /* not JSON, leave as-is */ }
    }
  }
  return redacted;
}

export function redactHeaders(headers: unknown): Record<string, any> {
  if (typeof headers === 'string') {
    try { headers = JSON.parse(headers); } catch { return {}; }
  }
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return {};
  const redacted: Record<string, any> = { ...headers };
  for (const key of Object.keys(redacted)) {
    if (SENSITIVE_HEADERS.some(h => key.toLowerCase().includes(h))) {
      redacted[key] = '**REDACTED**';
    }
  }
  return redacted;
}

export function redactBody(bodyStr: string | undefined | null): string | undefined | null {
  if (!bodyStr) return bodyStr;
  try {
    const body = JSON.parse(bodyStr);
    return JSON.stringify(redactRecursive(body));
  } catch {
    return bodyStr;
  }
}
