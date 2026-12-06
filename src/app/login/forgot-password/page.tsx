import { connection } from 'next/server';
import ForgotPasswordForm from './ForgotPasswordForm';

export const metadata = {
  title: 'Forgot Password | Alex Imitation',
};

export default async function ForgotPasswordPage() {
  await connection();

  return (
    <div className="container section-padding" style={{ maxWidth: '400px', margin: '0 auto', paddingTop: '10vh' }}>
      <div className="surface" style={{ padding: '2rem' }}>
        <div className="text-center" style={{ marginBottom: '2rem' }}>
          <h1 className="section-title" style={{ margin: '0 0 0.5rem 0', fontSize: '1.75rem' }}>Forgot Password</h1>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            Enter your email to receive a password reset link.
          </p>
        </div>
        <ForgotPasswordForm />
      </div>
    </div>
  );
}

export const instant = false;
