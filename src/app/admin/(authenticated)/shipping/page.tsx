import { connection } from 'next/server';
import { requireAdminUser } from '@/lib/admin';
import { createClient } from '@/utils/supabase/server';
import { parseAdminShippingSettingsFromRpc } from '@/lib/shipping';
import ShippingSettingsClient, { type MissingWeightVariantSummary } from './ShippingSettingsClient';

export const metadata = {
  title: 'Shipping Settings | Admin',
};

export const instant = false;

export default async function AdminShippingPage() {
  await requireAdminUser();
  await connection();
  const supabase = await createClient();

  const { data: settingsData, error: settingsError } = await supabase.rpc('get_admin_shipping_settings');

  // Identify active unarchived variants with missing/invalid weights so admins can fix completeness
  const { data: missingRows } = await supabase
    .from('product_variants')
    .select(`
      id,
      sku,
      weight_g,
      products!inner (
        id,
        name,
        is_active,
        archived_at
      )
    `)
    .eq('is_active', true)
    .eq('products.is_active', true)
    .is('products.archived_at', null)
    .or('weight_g.is.null,weight_g.lte.0')
    .order('sku', { ascending: true })
    .limit(50);

  const missingWeightVariants: MissingWeightVariantSummary[] = (missingRows || []).map((row: Record<string, unknown>) => {
    const product = (row.products && typeof row.products === 'object' ? row.products : {}) as Record<string, unknown>;
    return {
      variantId: String(row.id),
      productId: String(product.id ?? ''),
      productName: String(product.name ?? 'Unnamed Product'),
      sku: String(row.sku ?? ''),
    };
  });

  const initialSettings = settingsData ? parseAdminShippingSettingsFromRpc(settingsData) : null;

  return (
    <ShippingSettingsClient
      initialSettings={initialSettings}
      missingWeightVariants={missingWeightVariants}
      error={settingsError?.message}
    />
  );
}
