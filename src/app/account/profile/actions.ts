'use server';

import { createClient } from '@/utils/supabase/server';
import { revalidatePath } from 'next/cache';

export async function updateProfile(prevState: unknown, formData: FormData) {
  const name = formData.get('name') as string;

  if (!name || !name.trim()) {
    return { error: 'Full name is required' };
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return { error: 'Not authenticated' };
  }

  const { data, error } = await supabase
    .from('profiles')
    .update({ full_name: name })
    .eq('id', user.id)
    .select('id');

  if (error) {
    console.error('Profile update error:', error.message);
    return { error: 'Failed to update profile' };
  }

  if (!data || data.length === 0) {
    const { error: insertError } = await supabase
      .from('profiles')
      .insert({ id: user.id, full_name: name });

    if (insertError) {
      console.error('Profile insert error:', insertError.message);
      return { error: 'Failed to update profile' };
    }
  }

  revalidatePath('/account/profile');
  return { success: 'Profile updated successfully' };
}
