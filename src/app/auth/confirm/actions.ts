'use server';

import { createClient } from '@/utils/supabase/server';
import { ensureCustomerProfile } from '@/utils/profile';
import { redirect } from 'next/navigation';
import { EmailOtpType } from '@supabase/supabase-js';

export async function confirmEmail(prevState: unknown, formData: FormData): Promise<{ error?: string }> {
  const tokenHash = formData.get('token_hash') as string;
  const type = formData.get('type') as string;

  if (!tokenHash || type !== 'email') {
    return { error: 'Invalid or missing confirmation token.' };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type: 'email' as EmailOtpType,
  });

  if (error) {
    return { error: error.message };
  }

  if (data?.session?.user) {
    await ensureCustomerProfile(supabase, data.session.user);
  }

  redirect('/account');
}

export async function resendVerificationEmail(prevState: unknown, formData: FormData): Promise<{ resendError?: string; resendSuccess?: string }> {
  const email = formData.get('email') as string;

  if (!email) {
    return { resendError: 'Email is required.' };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email,
  });

  if (error) {
    if (error.status === 429) {
      return { resendError: 'Too many requests. Please try again later.' };
    }
    // Neutral response to avoid email enumeration
    return { resendSuccess: 'If the email exists, a new verification link has been sent.' };
  }

  return { resendSuccess: 'If the email exists, a new verification link has been sent.' };
}
