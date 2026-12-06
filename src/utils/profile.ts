import { SupabaseClient, User } from '@supabase/supabase-js';

export async function ensureCustomerProfile(supabase: SupabaseClient, user: User) {
  if (!user || !user.email) return;

  const { data: existingProfile } = await supabase
    .from('profiles')
    .select('id')
    .eq('id', user.id)
    .single();

  if (!existingProfile) {
    const { error: profileError } = await supabase.from('profiles').insert({
      id: user.id,
      email: user.email,
      full_name: user.user_metadata?.full_name || 'Customer',
    });

    if (profileError) {
      console.error('Failed to initialize customer profile:', profileError);
    }
  }
}
