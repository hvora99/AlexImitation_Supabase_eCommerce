import { connection } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import AddressList from './AddressList';

export const metadata = {
  title: 'My Addresses | Alex Imitation',
};

export default async function AddressesPage() {
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: addresses } = await supabase
    .from('addresses')
    .select('*')
    .eq('profile_id', user.id)
    .order('created_at', { ascending: false });

  return (
    <div className="surface" style={{ padding: '2rem' }}>
      <h1 className="section-title" style={{ fontSize: '1.75rem', marginBottom: '1.5rem' }}>Saved Addresses</h1>
      <AddressList addresses={addresses || []} />
    </div>
  );
}

export const instant = false;
