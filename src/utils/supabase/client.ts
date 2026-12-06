import { createBrowserClient } from '@supabase/ssr';

export function createClient() {
  // Ensure the environment variables are available before creating the client
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;

  return createBrowserClient(supabaseUrl, supabaseKey);
}
