import { Metadata } from 'next';
import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { createClient } from '@/utils/supabase/server';
import { ensureCustomerProfile } from '@/utils/profile';
import CheckoutClient from './CheckoutClient';

export const metadata: Metadata = {
  title: 'Checkout | Alex Imitation',
  description: 'Complete your purchase.',
};

export const instant = false;

export default async function CheckoutPage() {
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login?next=/checkout');
  }

  await ensureCustomerProfile(supabase, user);

  const isCheckoutEnabled = process.env.CHECKOUT_ENABLED === 'true' || user.email === process.env.TEST_USER_EMAIL;

  return (
    <div className="container" style={{ padding: '2rem 1rem' }}>
      <h1 className="section-title">Checkout</h1>
      <CheckoutClient checkoutEnabled={isCheckoutEnabled} />
    </div>
  );
}

