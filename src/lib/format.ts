export function formatCurrency(amount: number | null | undefined): string {
  if (amount == null || isNaN(amount)) return '';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

const PLURAL_UNIT_LABELS: Record<string, string> = {
  piece: 'pieces',
  dozen: 'dozens',
  pack: 'packs',
  box: 'boxes',
  set: 'sets',
};

export function formatUnitLabel(unit: string, count: number): string {
  const normalized = (unit || 'piece').trim().toLowerCase();
  if (count === 1) {
    return normalized;
  }
  return PLURAL_UNIT_LABELS[normalized] || `${normalized}s`;
}
