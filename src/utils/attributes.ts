export function normalizeAttribute(str: string): string {
  return str.trim().toLowerCase();
}

export function getCanonicalAttributes(attributes: Record<string, string>): string | null {
  const normalized: Record<string, string> = {};

  for (const [key, value] of Object.entries(attributes)) {
    const normKey = normalizeAttribute(key);
    const normVal = normalizeAttribute(value);

    if (!normKey || !normVal) return null;

    if (normKey in normalized) return null;

    normalized[normKey] = normVal;
  }

  const sortedKeys = Object.keys(normalized).sort();
  const canonicalPairs = sortedKeys.map(k => `${k}:${normalized[k]}`);

  return JSON.stringify(canonicalPairs);
}

export function isEqualAttributes(a: Record<string, string>, b: Record<string, string>): boolean {
  const canA = getCanonicalAttributes(a);
  const canB = getCanonicalAttributes(b);
  if (canA === null || canB === null) return false;
  return canA === canB;
}
