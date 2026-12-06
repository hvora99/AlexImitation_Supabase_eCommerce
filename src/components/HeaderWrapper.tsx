import { getActiveCategories } from '@/lib/data';
import Header from './Header';

export default async function HeaderWrapper() {
  const { data: categories } = await getActiveCategories();

  return <Header categories={categories} />;
}
