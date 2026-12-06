import { redirect } from 'next/navigation';
import { verifyAdminStatus } from '@/lib/admin';
import LoginForm from './LoginForm';

export const metadata = {
  title: 'Admin Login | Alex Imitation',
};

export default async function AdminLoginPage() {
  const isAdmin = await verifyAdminStatus();

  if (isAdmin) {
    redirect('/admin');
  }

  return (
    <div className="container section-padding" style={{ maxWidth: '400px', margin: '0 auto', paddingTop: '10vh' }}>
      <div className="surface" style={{ padding: '2rem' }}>
        <div className="text-center" style={{ marginBottom: '2rem' }}>
          <h1 className="section-title" style={{ margin: '0 0 0.5rem 0', fontSize: '1.75rem' }}>Admin Area</h1>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            Please sign in to access the dashboard.
          </p>
        </div>
        <LoginForm />
      </div>
    </div>
  );
}

export const instant = false;
