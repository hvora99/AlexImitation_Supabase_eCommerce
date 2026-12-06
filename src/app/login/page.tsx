import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { createClient } from '@/utils/supabase/server';
import LoginForm from './LoginForm';

export const metadata = {
  title: 'Login | Alex Imitation',
};

export default async function LoginPage({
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
          <h1 className="section-title" style={{ margin: '0 0 0.5rem 0', fontSize: '1.75rem' }}>Welcome Back</h1>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            Sign in to your account.
          </p>
        </div>
        <LoginForm nextUrl={redirectUrl} />
      </div>
    </div>
  );
}

export const instant = false;
