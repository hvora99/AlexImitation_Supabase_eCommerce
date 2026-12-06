export interface ProductVariant {
  id: string;
  productId: string;
  sku: string;
  attributes: Record<string, string>;
  price: number;
  compareAtPrice?: number;
  stockQuantity: number;
  isDefault: boolean;
  isActive: boolean;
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

  // Legacy fields (now populated from the default active variant)
  sku: string;
  price: number;
  compareAtPrice?: number;
  stockQuantity: number;

  // New fields for variant support
  defaultVariantId: string;
  variants: ProductVariant[];
}
