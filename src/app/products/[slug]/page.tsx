import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getActiveProductBySlug } from '@/lib/data';
import ProductDetailClient from './ProductDetailClient';

export const instant = false;

export async function generateMetadata(
  props: { params: Promise<{ slug: string }> }
): Promise<Metadata> {
  const params = await props.params;
  const { data: product } = await getActiveProductBySlug(params.slug);

  if (!product) {
    return { title: 'Product Not Found | Alex Imitation' };
  }

  return {
    title: `${product.name} | Alex Imitation`,
    description: product.description || `Buy ${product.name} at wholesale prices.`,
  };
}

export default async function ProductPage(props: { params: Promise<{ slug: string }> }) {
  const params = await props.params;
  const { data: product, error } = await getActiveProductBySlug(params.slug);

  if (error || !product) {
    notFound();
  }

  // Find lowest price for structured data
  const lowestPrice = product.variants?.reduce((min: number, v: { price: number }) => v.price < min ? v.price : min, product.variants[0]?.price || 0) || 0;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    "name": product.name,
    "description": product.description || `Buy ${product.name} at wholesale prices.`,
    "image": product.imageUrls?.[0] || "",
    "offers": {
      "@type": "Offer",
      "priceCurrency": "INR",
      "price": lowestPrice,
      "availability": product.variants?.some(v => v.stockQuantity > 0)
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      "url": `${process.env.NEXT_PUBLIC_SITE_URL || 'https://www.aleximitation.com'}/products/${product.slug}`
    }
  };

  return (
    <div className="container" style={{ padding: '2rem 1rem' }}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <ProductDetailClient product={product} />
    </div>
  );
}
