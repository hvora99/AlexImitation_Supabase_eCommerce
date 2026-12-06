'use server';

import { createClient } from '@/utils/supabase/server';

export async function requestPasswordReset(prevState: unknown, formData: FormData): Promise<{ error?: string; success?: string }> {
  const email = formData.get('email') as string;

  if (!email) {
    return { error: 'Email is required' };
  }

  const supabase = await createClient();

  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000'}/login/reset-password`,
  });

  if (error) {
    return { error: error.message };
  }

  return { success: 'Check your email for a password reset link.' };
}
