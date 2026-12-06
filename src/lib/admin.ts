import { createClient } from '@/utils/supabase/server';
import { User } from '@supabase/supabase-js';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';

/**
 * Secures server-side operations (like Server Actions or /admin pages)
 * by cryptographically verifying the user session and ensuring their UUID
 * exists in the restrictive `admin_users` database table.
 *
 * @returns The authenticated Supabase User object if they are a verified admin.
 * @throws Redirects to the homepage if unauthenticated or unauthorized.
 */
export async function requireAdminUser(): Promise<User> {
  await connection(); // Opt into dynamic rendering for cookies
  const supabase = await createClient();

  // 1. Authenticate the user via secure server-side cookie validation
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) {
    redirect('/admin/login'); // Unauthenticated, boot them to login
  }

  // 2. Authorize the user by calling the secure RPC function
  // We NEVER trust user.user_metadata, app_metadata, or client-side claims
  const { data: isAdmin, error: adminError } = await supabase
    .rpc('is_admin', { user_id: user.id });

  if (adminError || !isAdmin) {
    // Authenticated, but NOT an admin
    redirect('/');
  }

  return user;
}

/**
 * A non-redirecting helper for boolean checks
 * (e.g., conditionally rendering an "Admin Panel" link in the Header UI).
 */
export async function verifyAdminStatus(): Promise<boolean> {
  try {
    await connection();
    const supabase = await createClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return false;

    const { data: isAdmin, error: adminError } = await supabase
      .rpc('is_admin', { user_id: user.id });

    if (adminError) {
      return false;
    }

    return !!isAdmin;
  } catch {
    return false;
  }
}
