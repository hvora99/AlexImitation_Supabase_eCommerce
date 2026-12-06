import { Metadata } from 'next';
import { connection } from 'next/server';
import ConfirmClient from './ConfirmClient';

export const metadata: Metadata = {
  title: 'Confirm Email | Alex Imitation',
};

export const instant = false;

export default async function ConfirmPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  await connection();
  const params = await searchParams;
  const tokenHash = typeof params?.token_hash === 'string' ? params.token_hash : '';
  const type = typeof params?.type === 'string' ? params.type : '';
  const error = typeof params?.error === 'string' ? params.error : '';

  return (
    <div className="container section-padding" style={{ maxWidth: '400px', margin: '0 auto', paddingTop: '10vh' }}>
      <div className="surface" style={{ padding: '2rem' }}>
        <div className="text-center" style={{ marginBottom: '2rem' }}>
          <h1 className="section-title" style={{ margin: '0 0 0.5rem 0', fontSize: '1.75rem' }}>Confirm Email</h1>
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
            Please confirm your email address to activate your account.
          </p>
        </div>
        <ConfirmClient tokenHash={tokenHash} type={type} error={error} />
      </div>
    </div>
  );
}
