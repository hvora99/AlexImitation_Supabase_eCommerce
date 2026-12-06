import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { ensureCustomerProfile } from '@/utils/profile';

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = searchParams.get('next') ?? '/account';

  if (code) {
    const supabase = await createClient();

    const { data: { session }, error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error && session?.user) {
      await ensureCustomerProfile(supabase, session.user);
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  // Return the user to an error page with instructions
  return NextResponse.redirect(`${origin}/login?error=Invalid+or+expired+confirmation+link`);
}
