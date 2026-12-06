'use server';

import { createClient } from '@/utils/supabase/server';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';

export async function loginAdmin(prevState: { error: string } | null, formData: FormData) {
  await connection();
  const supabase = await createClient();

  const email = formData.get('email') as string;
  const password = formData.get('password') as string;

  if (!email || !password) {
    return { error: 'Please enter both email and password.' };
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error || !data.user) {
    return { error: 'Invalid email or password.' };
  }

  // Double check admin status right after login
  const { data: isAdmin, error: adminError } = await supabase
    .rpc('is_admin', { user_id: data.user.id });

  if (adminError || !isAdmin) {
    // Authenticated but NOT an admin.
    // Force sign out because they shouldn't be here, or just redirect them?
    // Let's sign them out to prevent normal users from staying logged in via admin portal.
    await supabase.auth.signOut();
    return { error: 'Access denied. Administrator privileges required.' };
  }

  redirect('/admin');
}

export async function logoutAdmin() {
  await connection();
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect('/admin/login');
}
