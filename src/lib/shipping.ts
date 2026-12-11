export type ShippingMode = 'fixed' | 'weight_based';

export interface AdminShippingSettings {
  shippingMode: ShippingMode;
  fixedCharge: number;
  weightSlabG: number | null;
  firstSlabCharge: number | null;
  additionalSlabCharge: number | null;
  configVersion: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface MissingWeightItem {
  productId: string;
  variantId: string;
  productName: string;
  sku: string | null;
}

export interface UnavailableQuoteItem {
  productId: string;
  variantId: string;
  message: string;
}

export interface ReplayedOrderSummary {
  orderId: string;
  status: string;
  subtotalAmount: number;
  shippingCharge: number;
  totalAmount: number;
  expiresAt: string | null;
}

export interface AcknowledgedReplayOrderPayload {
  order_id: string;
  subtotal_amount: number;
  shipping_charge: number;
  total_amount: number;
}

export interface ShippingQuote {
  quoteAvailable: boolean;
  isEmpty: boolean;
  shippingMode: ShippingMode;
  configVersion: number;
  fixedCharge: number;
  weightSlabG: number | null;
  firstSlabCharge: number | null;
  additionalSlabCharge: number | null;
  slabCount: number | null;
  totalWeightG: number | null;
  weightComplete: boolean;
  subtotalAmount: number | null;
  shippingCharge: number | null;
  totalAmount: number | null;
  quoteHash: string | null;
  missingWeightItems: MissingWeightItem[];
  unavailableItems: UnavailableQuoteItem[];
  errorMessage: string | null;
}

export interface ConfirmedQuotePayload {
  config_version: number;
  shipping_charge: number;
  subtotal_amount: number;
  total_amount: number;
  quote_hash: string;
}

const MAX_AMOUNT = 99999999.99;
const MAX_SLAB_G = 10000000;

export function hasAtMostNDecimals(value: number, maxDecimals: number): boolean {
  if (!Number.isFinite(value)) return false;
  const factor = Math.pow(10, maxDecimals);
  return Math.abs(value * factor - Math.round(value * factor)) < 1e-6;
}

export function validateShippingSettingsInput(input: {
  shippingMode: string;
  fixedChargeRaw: string;
  weightSlabGRaw: string;
  firstSlabChargeRaw: string;
  additionalSlabChargeRaw: string;
}): {
  errors: Record<string, string>;
  parsed?: {
    shippingMode: ShippingMode;
    fixedCharge: number;
    weightSlabG: number | null;
    firstSlabCharge: number | null;
    additionalSlabCharge: number | null;
  };
} {
  const errors: Record<string, string> = {};

  if (input.shippingMode !== 'fixed' && input.shippingMode !== 'weight_based') {
    errors.shippingMode = 'Shipping mode must be Fixed or Weight-Based.';
  }

  const fixedTrimmed = input.fixedChargeRaw.trim();
  const fixedCharge = Number(fixedTrimmed);
  if (
    !fixedTrimmed ||
    !Number.isFinite(fixedCharge) ||
    fixedCharge < 0 ||
    fixedCharge > MAX_AMOUNT ||
    !hasAtMostNDecimals(fixedCharge, 2)
  ) {
    errors.fixedCharge = 'Fixed shipping charge must be a non-negative amount with at most 2 decimal places.';
  }

  const parseOptionalPositiveWeight = (raw: string): number | null | 'invalid' => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const val = Number(trimmed);
    if (!Number.isFinite(val) || val <= 0 || val > MAX_SLAB_G || !hasAtMostNDecimals(val, 3)) {
      return 'invalid';
    }
    return Math.round(val * 1000) / 1000;
  };

  const parseOptionalNonNegativeMoney = (raw: string): number | null | 'invalid' => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const val = Number(trimmed);
    if (!Number.isFinite(val) || val < 0 || val > MAX_AMOUNT || !hasAtMostNDecimals(val, 2)) {
      return 'invalid';
    }
    return Math.round(val * 100) / 100;
  };

  const weightSlabG = parseOptionalPositiveWeight(input.weightSlabGRaw);
  if (weightSlabG === 'invalid') {
    errors.weightSlabG = 'Weight slab must be greater than 0 g (up to 10,000,000 g, max 3 decimal places).';
  }

  const firstSlabCharge = parseOptionalNonNegativeMoney(input.firstSlabChargeRaw);
  if (firstSlabCharge === 'invalid') {
    errors.firstSlabCharge = 'First slab charge must be a non-negative amount with at most 2 decimal places.';
  }

  const additionalSlabCharge = parseOptionalNonNegativeMoney(input.additionalSlabChargeRaw);
  if (additionalSlabCharge === 'invalid') {
    errors.additionalSlabCharge = 'Additional slab charge must be a non-negative amount with at most 2 decimal places.';
  }

  if (input.shippingMode === 'weight_based') {
    if (weightSlabG === null) {
      errors.weightSlabG = 'Weight slab in grams is required for weight-based shipping.';
    }
    if (firstSlabCharge === null) {
      errors.firstSlabCharge = 'First slab charge is required for weight-based shipping.';
    }
    if (additionalSlabCharge === null) {
      errors.additionalSlabCharge = 'Additional slab charge is required for weight-based shipping.';
    }
  }

  if (Object.keys(errors).length > 0) {
    return { errors };
  }

  return {
    errors: {},
    parsed: {
      shippingMode: input.shippingMode as ShippingMode,
      fixedCharge: Math.round(fixedCharge * 100) / 100,
      weightSlabG: weightSlabG as number | null,
      firstSlabCharge: firstSlabCharge as number | null,
      additionalSlabCharge: additionalSlabCharge as number | null,
    },
  };
}

export function calculateShippingPreview(params: {
  shippingMode: ShippingMode;
  fixedCharge: number;
  weightSlabG: number | null;
  firstSlabCharge: number | null;
  additionalSlabCharge: number | null;
  totalWeightG: number;
}): {
  valid: boolean;
  slabCount: number | null;
  shippingCharge: number | null;
  errorMessage?: string;
} {
  if (params.shippingMode === 'fixed') {
    if (!Number.isFinite(params.fixedCharge) || params.fixedCharge < 0) {
      return { valid: false, slabCount: null, shippingCharge: null, errorMessage: 'Enter a valid fixed shipping charge.' };
    }
    return {
      valid: true,
      slabCount: null,
      shippingCharge: Math.round(params.fixedCharge * 100) / 100,
    };
  }

  if (
    !Number.isFinite(params.totalWeightG) ||
    params.totalWeightG <= 0
  ) {
    return { valid: false, slabCount: null, shippingCharge: null, errorMessage: 'Enter a positive shipment weight in grams.' };
  }

  if (
    params.weightSlabG == null ||
    !Number.isFinite(params.weightSlabG) ||
    params.weightSlabG <= 0 ||
    params.firstSlabCharge == null ||
    !Number.isFinite(params.firstSlabCharge) ||
    params.firstSlabCharge < 0 ||
    params.additionalSlabCharge == null ||
    !Number.isFinite(params.additionalSlabCharge) ||
    params.additionalSlabCharge < 0
  ) {
    return { valid: false, slabCount: null, shippingCharge: null, errorMessage: 'Complete all weight-based rate fields to preview.' };
  }

  const weightMg = Math.round(params.totalWeightG * 1000);
  const slabMg = Math.round(params.weightSlabG * 1000);
  if (weightMg <= 0 || slabMg <= 0) {
    return { valid: false, slabCount: null, shippingCharge: null, errorMessage: 'Weight and slab must be greater than zero.' };
  }

  const slabCount = Math.floor((weightMg + slabMg - 1) / slabMg);
  const firstPaise = Math.round(params.firstSlabCharge * 100);
  const additionalPaise = Math.round(params.additionalSlabCharge * 100);
  const totalPaise = firstPaise + Math.max(0, slabCount - 1) * additionalPaise;

  return {
    valid: true,
    slabCount,
    shippingCharge: totalPaise / 100,
  };
}

export function parseAdminShippingSettingsFromRpc(raw: unknown): AdminShippingSettings {
  const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    shippingMode: row.shipping_mode === 'weight_based' ? 'weight_based' : 'fixed',
    fixedCharge: Number(row.fixed_charge ?? 100),
    weightSlabG: row.weight_slab_g != null ? Number(row.weight_slab_g) : null,
    firstSlabCharge: row.first_slab_charge != null ? Number(row.first_slab_charge) : null,
    additionalSlabCharge: row.additional_slab_charge != null ? Number(row.additional_slab_charge) : null,
    configVersion: Number(row.config_version ?? 1),
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
    updatedBy: typeof row.updated_by === 'string' ? row.updated_by : null,
  };
}

export function parseShippingQuoteFromRpc(raw: unknown): ShippingQuote {
  const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawMissing = Array.isArray(row.missing_weight_items) ? row.missing_weight_items : [];
  const rawUnavailable = Array.isArray(row.unavailable_items) ? row.unavailable_items : [];

  return {
    quoteAvailable: Boolean(row.quote_available),
    isEmpty: Boolean(row.is_empty),
    shippingMode: row.shipping_mode === 'weight_based' ? 'weight_based' : 'fixed',
    configVersion: Number(row.config_version ?? 1),
    fixedCharge: Number(row.fixed_charge ?? 100),
    weightSlabG: row.weight_slab_g != null ? Number(row.weight_slab_g) : null,
    firstSlabCharge: row.first_slab_charge != null ? Number(row.first_slab_charge) : null,
    additionalSlabCharge: row.additional_slab_charge != null ? Number(row.additional_slab_charge) : null,
    slabCount: row.slab_count != null ? Number(row.slab_count) : null,
    totalWeightG: row.total_weight_g != null ? Number(row.total_weight_g) : null,
    weightComplete: Boolean(row.weight_complete),
    subtotalAmount: row.subtotal_amount != null ? Number(row.subtotal_amount) : null,
    shippingCharge: row.shipping_charge != null ? Number(row.shipping_charge) : null,
    totalAmount: row.total_amount != null ? Number(row.total_amount) : null,
    quoteHash: typeof row.quote_hash === 'string' ? row.quote_hash : null,
    missingWeightItems: rawMissing.map((item) => {
      const m = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        productId: String(m.product_id ?? ''),
        variantId: String(m.variant_id ?? ''),
        productName: String(m.product_name ?? 'Product'),
        sku: typeof m.sku === 'string' ? m.sku : null,
      };
    }),
    unavailableItems: rawUnavailable.map((item) => {
      const u = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        productId: String(u.product_id ?? ''),
        variantId: String(u.variant_id ?? ''),
        message: typeof u.message === 'string' ? u.message : 'Unavailable Product',
      };
    }),
    errorMessage: typeof row.error_message === 'string' ? row.error_message : null,
  };
}

export function toConfirmedQuotePayload(quote: ShippingQuote | null): ConfirmedQuotePayload | null {
  if (
    !quote ||
    !quote.quoteAvailable ||
    quote.shippingCharge == null ||
    quote.subtotalAmount == null ||
    quote.totalAmount == null ||
    !quote.quoteHash
  ) {
    return null;
  }

  return {
    config_version: quote.configVersion,
    shipping_charge: quote.shippingCharge,
    subtotal_amount: quote.subtotalAmount,
    total_amount: quote.totalAmount,
    quote_hash: quote.quoteHash,
  };
}

export function toPaise(amount: unknown): number | null {
  const num =
    typeof amount === 'number'
      ? amount
      : typeof amount === 'string' && amount.trim() !== ''
        ? Number(amount)
        : NaN;
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

export function parseAcknowledgedReplayOrder(
  raw: string | null
): AcknowledgedReplayOrderPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.order_id === 'string' &&
      parsed.order_id.length > 0 &&
      typeof parsed.subtotal_amount === 'number' &&
      Number.isFinite(parsed.subtotal_amount) &&
      parsed.subtotal_amount >= 0 &&
      typeof parsed.shipping_charge === 'number' &&
      Number.isFinite(parsed.shipping_charge) &&
      parsed.shipping_charge >= 0 &&
      typeof parsed.total_amount === 'number' &&
      Number.isFinite(parsed.total_amount) &&
      parsed.total_amount >= 0
    ) {
      return {
        order_id: parsed.order_id,
        subtotal_amount: parsed.subtotal_amount,
        shipping_charge: parsed.shipping_charge,
        total_amount: parsed.total_amount,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function evaluateIdempotentReplayPaymentSafety(params: {
  rpcData: {
    replayed?: unknown;
    order_id?: unknown;
    status?: unknown;
    subtotal_amount?: unknown;
    shipping_charge?: unknown;
    total_amount?: unknown;
    expires_at?: unknown;
  };
  confirmedQuote: ConfirmedQuotePayload;
  acknowledgedReplay: AcknowledgedReplayOrderPayload | null;
}):
  | { allowed: true }
  | {
      allowed: false;
      replayConfirmationRequired: boolean;
      error: string;
      replayedOrder?: ReplayedOrderSummary;
    } {
  if (params.rpcData.replayed !== true) {
    return { allowed: true };
  }

  const orderId = typeof params.rpcData.order_id === 'string' ? params.rpcData.order_id : '';
  const status = typeof params.rpcData.status === 'string' ? params.rpcData.status : 'pending';
  const persistedSubtotalPaise = toPaise(params.rpcData.subtotal_amount);
  const persistedShippingPaise = toPaise(params.rpcData.shipping_charge);
  const persistedTotalPaise = toPaise(params.rpcData.total_amount);

  if (
    !orderId ||
    persistedSubtotalPaise === null ||
    persistedShippingPaise === null ||
    persistedTotalPaise === null
  ) {
    return {
      allowed: false,
      replayConfirmationRequired: false,
      error: 'Invalid persisted order totals returned for existing checkout session.',
    };
  }

  if (status !== 'pending') {
    return {
      allowed: false,
      replayConfirmationRequired: false,
      error: `Existing checkout order is ${status} and can no longer be paid. Please refresh to start a new checkout session.`,
    };
  }

  const confirmedSubtotalPaise = toPaise(params.confirmedQuote.subtotal_amount);
  const confirmedShippingPaise = toPaise(params.confirmedQuote.shipping_charge);
  const confirmedTotalPaise = toPaise(params.confirmedQuote.total_amount);

  const matchesConfirmedQuote =
    persistedSubtotalPaise === confirmedSubtotalPaise &&
    persistedShippingPaise === confirmedShippingPaise &&
    persistedTotalPaise === confirmedTotalPaise;

  if (matchesConfirmedQuote) {
    return { allowed: true };
  }

  const acknowledgedMatchesPersisted =
    params.acknowledgedReplay !== null &&
    params.acknowledgedReplay.order_id === orderId &&
    toPaise(params.acknowledgedReplay.subtotal_amount) === persistedSubtotalPaise &&
    toPaise(params.acknowledgedReplay.shipping_charge) === persistedShippingPaise &&
    toPaise(params.acknowledgedReplay.total_amount) === persistedTotalPaise;

  if (acknowledgedMatchesPersisted) {
    return { allowed: true };
  }

  return {
    allowed: false,
    replayConfirmationRequired: true,
    error:
      'An existing pending order from this checkout session has different totals than your current quote. Please review and confirm the existing order amount below before proceeding with payment.',
    replayedOrder: {
      orderId,
      status,
      subtotalAmount: persistedSubtotalPaise / 100,
      shippingCharge: persistedShippingPaise / 100,
      totalAmount: persistedTotalPaise / 100,
      expiresAt: typeof params.rpcData.expires_at === 'string' ? params.rpcData.expires_at : null,
    },
  };
}

export function formatWeightGrams(weightG: number | null | undefined): string {
  if (weightG == null || !Number.isFinite(weightG)) return '';
  const rounded = Math.round(weightG * 1000) / 1000;
  const formattedG = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(rounded);
  if (rounded >= 1000) {
    const formattedKg = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(rounded / 1000);
    return `${formattedG} g (${formattedKg} kg)`;
  }
  return `${formattedG} g`;
}
