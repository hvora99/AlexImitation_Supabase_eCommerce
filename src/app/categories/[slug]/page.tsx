import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import CatalogueLayout from '@/components/CatalogueLayout';
import { getActiveProducts, getActiveCategories } from '@/lib/data';

interface CategoryPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export async function generateMetadata({ params }: CategoryPageProps): Promise<Metadata> {
  const resolvedParams = await params;
  const { data: categories } = await getActiveCategories();
  const category = categories.find(c => c.slug === resolvedParams.slug);

  if (!category) {
    return {
      title: 'Category Not Found | Alex Imitation'
    };
  }

  return {
    title: `${category.title} | Alex Imitation`,
    description: category.description,
  };
}

export const instant = false;

export default async function CategoryPage({ params }: CategoryPageProps) {
  const resolvedParams = await params;
  const { data: categories } = await getActiveCategories();
  const category = categories.find(c => c.slug === resolvedParams.slug);

  if (!category) {
    notFound();
  }

  const { data: products, error } = await getActiveProducts(category.slug);

  return (
    <CatalogueLayout
      title={category.title}
      description={category.description}
      breadcrumbs={[
        { label: 'All Products', href: '/products' },
        { label: category.title }
      ]}
      initialProducts={products}
      categories={categories}
      hideCategoryFilter={true}
      error={error}
    />
  );
}
