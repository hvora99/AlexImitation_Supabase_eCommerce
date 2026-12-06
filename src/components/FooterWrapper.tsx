import { getActiveCategories } from '@/lib/data';
import Footer from './Footer';

export default async function FooterWrapper() {
  const { data: categories } = await getActiveCategories();

  return <Footer categories={categories} />;
}
