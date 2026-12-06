'use server';

import { createClient } from '@/utils/supabase/server';
import { revalidatePath } from 'next/cache';

export async function addAddress(prevState: unknown, formData: FormData) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { error: 'Not authenticated' };

  const first_name = formData.get('first_name') as string;
  const last_name = formData.get('last_name') as string;
  const line1 = formData.get('line1') as string;
  const line2 = formData.get('line2') as string;
  const city = formData.get('city') as string;
  const state = formData.get('state') as string;
  const postal_code = formData.get('postal_code') as string;
  const country = formData.get('country') as string;

  if (!first_name || !last_name || !line1 || !city || !postal_code || !country) {
    return { error: 'All required fields must be filled' };
  }

  // Ensure profile exists for FK constraints
  const { data: profileCheck } = await supabase.from('profiles').select('id').eq('id', user.id).single();
  if (!profileCheck) {
      const { error: profileInitError } = await supabase.from('profiles').insert({ id: user.id });
      if (profileInitError) {
          console.error('Profile init error:', profileInitError.message);
      }
  }

  const { error } = await supabase.from('addresses').insert({
    profile_id: user.id,
    first_name,
    last_name,
    line1,
    line2,
    city,
    state,
    postal_code,
    country
  });

  if (error) {
      console.error('Address add error:', error.message);
      return { error: 'Failed to add address' };
  }

  revalidatePath('/account/addresses');
  return { success: true };
}

export async function editAddress(prevState: unknown, formData: FormData) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { error: 'Not authenticated' };

  const id = formData.get('id') as string;
  const first_name = formData.get('first_name') as string;
  const last_name = formData.get('last_name') as string;
  const line1 = formData.get('line1') as string;
  const line2 = formData.get('line2') as string;
  const city = formData.get('city') as string;
  const state = formData.get('state') as string;
  const postal_code = formData.get('postal_code') as string;
  const country = formData.get('country') as string;

  if (!id || !first_name || !last_name || !line1 || !city || !postal_code || !country) {
    return { error: 'All required fields must be filled' };
  }

  // Ownership verification
  const { data: existing, error: fetchErr } = await supabase.from('addresses').select('id').eq('id', id).eq('profile_id', user.id).single();

  if (fetchErr || !existing) {
      return { error: 'Address not found or unauthorized' };
  }

  const { error } = await supabase.from('addresses').update({
    first_name,
    last_name,
    line1,
    line2,
    city,
    state,
    postal_code,
    country
  }).eq('id', id);

  if (error) {
      console.error('Address edit error:', error.message);
      return { error: 'Failed to edit address' };
  }

  revalidatePath('/account/addresses');
  return { success: true };
}

export async function deleteAddress(id: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return { error: 'Not authenticated' };

  // Ownership verification
  const { data: existing, error: fetchErr } = await supabase.from('addresses').select('id').eq('id', id).eq('profile_id', user.id).single();

  if (fetchErr || !existing) {
      return { error: 'Address not found or unauthorized' };
  }

  // Ensure it's not referenced by orders. We won't delete forcibly. If referenced, maybe mark inactive?
  // For now, let's just attempt delete, and if foreign key fails, return a friendly error.
  const { error } = await supabase.from('addresses').delete().eq('id', id);

  if (error) {
     if (error.message.includes('violates foreign key constraint')) {
         return { error: 'Cannot delete an address that is associated with an existing order.' };
     }
     return { error: 'Failed to delete address' };
  }

  revalidatePath('/account/addresses');
  return { success: true };
}
