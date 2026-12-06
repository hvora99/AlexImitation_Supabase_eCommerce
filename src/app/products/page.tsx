import { Metadata } from 'next';
import CatalogueLayout from '@/components/CatalogueLayout';
import { getActiveProducts, getActiveCategories } from '@/lib/data';

export const metadata: Metadata = {
  title: 'All Products | Alex Imitation',
  description: 'Explore everyday essentials at wholesale prices.',
};

export const instant = false;

export default async function ProductsPage() {
  const { data: products, error } = await getActiveProducts();
  const { data: categories } = await getActiveCategories();

  return (
    <CatalogueLayout
      title="All Products"
      description="Explore everyday essentials at wholesale prices."
      breadcrumbs={[{ label: 'All Products' }]}
      initialProducts={products}
      categories={categories}
      error={error}
    />
  );
}
