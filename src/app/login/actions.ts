'use server';

import { createClient } from '@/utils/supabase/server';
import { ensureCustomerProfile } from '@/utils/profile';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';

export async function loginCustomer(prevState: unknown, formData: FormData) {
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;
  const nextUrl = formData.get('nextUrl') as string || '/account';

  if (!email || !password) {
    return { error: 'Email and password are required' };
  }

  const supabase = await createClient();

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    return { error: error.message };
  }

  if (data.user) {
    await ensureCustomerProfile(supabase, data.user);
  }

  revalidatePath('/', 'layout');
  redirect(nextUrl);
}
