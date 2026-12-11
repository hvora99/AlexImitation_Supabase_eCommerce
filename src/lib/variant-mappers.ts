import type { ProductVariant } from '../types/product';

export interface CartVariantDetails {
  variantId: string;
  productId: string;
  productName: string;
  productSlug: string;
  sku: string;
  attributes: Record<string, string>;
  price: number;
  compareAtPrice: number | null;
  mrp: number | null;
  hsnCode: string | null;
  gstRate: number | null;
  stockQuantity: number;
  productActive: boolean;
  variantActive: boolean;
  imageUrls: string[];
  moq: number;
  quantityIncrement: number;
  unitOfSale: string;
  piecesPerUnit: number;
  weightG: number | null;
  priceTiers: { minQuantity: number; unitPrice: number }[];
}

export function mapProductVariants(rawVariants: Record<string, unknown>[]): ProductVariant[] {
  return rawVariants.map(v => {
    const tiers = (v.product_variant_price_tiers as Record<string, unknown>[]) || [];
    const rawHsn = v.hsn_code != null ? String(v.hsn_code).trim() : '';
    return {
      id: String(v.id),
      productId: String(v.product_id),
      sku: String(v.sku),
      attributes: (v.attributes as Record<string, string>) || {},
      price: Number(v.price),
      compareAtPrice: v.compare_at_price !== null && v.compare_at_price !== undefined ? Number(v.compare_at_price) : undefined,
      mrp: v.mrp !== null && v.mrp !== undefined ? Number(v.mrp) : undefined,
      hsn_code: rawHsn !== '' ? rawHsn : undefined,
      gst_rate: v.gst_rate !== null && v.gst_rate !== undefined ? Number(v.gst_rate) : undefined,
      stockQuantity: Number(v.stock_quantity) || 0,
      isDefault: Boolean(v.is_default),
      isActive: Boolean(v.is_active),
      weight_g: v.weight_g != null ? Number(v.weight_g) : undefined,
      length_cm: v.length_cm != null ? Number(v.length_cm) : undefined,
      width_cm: v.width_cm != null ? Number(v.width_cm) : undefined,
      height_cm: v.height_cm != null ? Number(v.height_cm) : undefined,
      is_fragile: Boolean(v.is_fragile),
      moq: v.moq != null ? Number(v.moq) : 1,
      quantity_increment: v.quantity_increment != null ? Number(v.quantity_increment) : 1,
      unit_of_sale: v.unit_of_sale ? String(v.unit_of_sale) : 'piece',
      pieces_per_unit: v.pieces_per_unit != null ? Number(v.pieces_per_unit) : 1,
      price_tiers: tiers.map(t => ({
        minQuantity: Number(t.min_quantity),
        unitPrice: Number(t.unit_price)
      }))
    };
  });
}

export function mapCartVariantDetails(
  v: Record<string, unknown>,
  signedUrlsMap: Record<string, string> = {}
): CartVariantDetails {
  const product = v.products as Record<string, unknown>;
  const rawImages = (Array.isArray(product.product_images) ? product.product_images as Record<string, unknown>[] : []).sort(
    (a, b) => (Number(a.display_order) || 0) - (Number(b.display_order) || 0)
  );
  const imageUrls = rawImages
    .map((img) => typeof img.url === 'string' ? signedUrlsMap[img.url] : null)
    .filter(Boolean) as string[];

  const tiers = (v.product_variant_price_tiers as Record<string, unknown>[]) || [];
  const rawHsn = v.hsn_code != null ? String(v.hsn_code).trim() : '';

  return {
    variantId: String(v.id),
    productId: String(v.product_id),
    productName: String(product.name),
    productSlug: String(product.slug),
    sku: String(v.sku),
    attributes: (v.attributes as Record<string, string>) || {},
    price: Number(v.price),
    compareAtPrice: v.compare_at_price !== null && v.compare_at_price !== undefined ? Number(v.compare_at_price) : null,
    mrp: v.mrp !== null && v.mrp !== undefined ? Number(v.mrp) : null,
    hsnCode: rawHsn !== '' ? rawHsn : null,
    gstRate: v.gst_rate !== null && v.gst_rate !== undefined ? Number(v.gst_rate) : null,
    stockQuantity: Number(v.stock_quantity),
    productActive: Boolean(product.is_active) && product.archived_at == null,
    variantActive: Boolean(v.is_active),
    imageUrls,
    moq: v.moq != null ? Number(v.moq) : 1,
    quantityIncrement: v.quantity_increment != null ? Number(v.quantity_increment) : 1,
    unitOfSale: v.unit_of_sale ? String(v.unit_of_sale) : 'piece',
    piecesPerUnit: v.pieces_per_unit != null ? Number(v.pieces_per_unit) : 1,
    weightG:
      v.weight_g != null && Number.isFinite(Number(v.weight_g)) && Number(v.weight_g) > 0
        ? Number(v.weight_g)
        : null,
    priceTiers: tiers.map(t => ({
      minQuantity: Number(t.min_quantity),
      unitPrice: Number(t.unit_price)
    }))
  };
}
