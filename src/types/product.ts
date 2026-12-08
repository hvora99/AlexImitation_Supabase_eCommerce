export interface ProductVariantPriceTier {
  minQuantity: number;
  unitPrice: number;
}

export interface ProductVariant {
  id: string;
  productId: string;
  sku: string;
  attributes: Record<string, string>;
  price: number;
  compareAtPrice?: number;
  mrp?: number;
  hsn_code?: string;
  gst_rate?: number;
  stockQuantity: number;
  isDefault: boolean;
  isActive: boolean;
  weight_g?: number;
  length_cm?: number;
  width_cm?: number;
  height_cm?: number;
  is_fragile?: boolean;
  moq: number;
  quantity_increment: number;
  unit_of_sale: string;
  pieces_per_unit: number;
  price_tiers: ProductVariantPriceTier[];
}

export interface Product {
  id: string;
  productType: 'simple' | 'variable';
  name: string;
  slug: string;
  categoryId: string;
  description: string;
  imageUrls: string[];
  isActive: boolean;

  brand?: string;
  material?: string;
  country_of_origin?: string;
  manufacturer_info?: string;

  // Legacy fields (now populated from the default active variant)
  sku: string;
  price: number;
  compareAtPrice?: number;
  mrp?: number;
  hsn_code?: string;
  gst_rate?: number;
  stockQuantity: number;

  // New fields for variant support
  defaultVariantId: string;
  variants: ProductVariant[];
}
