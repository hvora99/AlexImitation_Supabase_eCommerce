import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { createClient } from '@/utils/supabase/server';
import SignupForm from './SignupForm';

export const metadata = {
  title: 'Sign Up | Alex Imitation',
};

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  await connection();
  const nextParam = (await searchParams)?.next;
  const redirectUrl = typeof nextParam === 'string' ? nextParam : '/account';

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (user) {
    redirect(redirectUrl);
  }

  return (
    <div className="container section-padding" style={{ maxWidth: '400px', margin: '0 auto', paddingTop: '10vh' }}>
      <div className="surface" style={{ padding: '2rem' }}>
        <div className="text-center" style={{ marginBottom: '2rem' }}>
          <h1 className="section-title" style={{ margin: '0 0 0.5rem 0', fontSize: '1.75rem' }}>Create Account</h1>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            Join us for wholesale prices.
          </p>
        </div>
        <SignupForm nextUrl={redirectUrl} />
      </div>
    </div>
  );
}

export const instant = false;
