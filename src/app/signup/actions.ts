'use server';

import { createClient } from '@/utils/supabase/server';
import { redirect } from 'next/navigation';

export async function signupCustomer(prevState: unknown, formData: FormData): Promise<{ error?: string; success?: string }> {
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;
  const confirmPassword = formData.get('confirm_password') as string;
  const name = formData.get('name') as string;
  const nextUrl = formData.get('nextUrl') as string || '/account';

  if (!email || !password || !confirmPassword || !name) {
    return { error: 'All fields are required' };
  }

  if (password !== confirmPassword) {
    return { error: 'Passwords do not match' };
  }

  if (password.length < 6) {
    return { error: 'Password must be at least 6 characters' };
  }

  const supabase = await createClient();

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name: name,
      },
      emailRedirectTo: `${process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000'}/auth/callback?next=/account`,
    }
  });

  if (error) {
    // Prevent account enumeration if email exists
    if (error.message.toLowerCase().includes('already registered')) {
       return { error: 'If this email is registered, please log in.' };
    }
    return { error: error.message };
  }

  if (data.user && !data.session) {
    return { success: 'Registration successful. Please check your email to verify your account.' };
  }

  // If email verification is disabled and session is established
  if (data.session) {
    redirect(nextUrl);
  }

  return { success: 'Registration completed.' };
}
