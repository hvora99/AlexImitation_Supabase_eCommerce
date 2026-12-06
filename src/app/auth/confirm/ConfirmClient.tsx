'use client';

import { useActionState } from 'react';
import { confirmEmail, resendVerificationEmail } from './actions';

export default function ConfirmClient({ tokenHash, type, error: initialError }: { tokenHash: string, type: string, error: string }) {
  const [confirmState, confirmAction, isConfirming] = useActionState(confirmEmail, { error: initialError });
  const [resendState, resendAction, isResending] = useActionState(resendVerificationEmail, {});

  if (confirmState?.error || !tokenHash || type !== 'email') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '1rem', borderRadius: '4px', fontSize: '0.875rem', fontWeight: 500 }}>
          {confirmState?.error || 'Missing or invalid confirmation link.'}
        </div>

        <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '1.5rem' }}>
          <h2 style={{ fontSize: '1.125rem', marginBottom: '1rem' }}>Resend Verification Email</h2>
          {resendState?.resendSuccess && (
            <div style={{ backgroundColor: '#D1FAE5', color: '#065F46', padding: '1rem', borderRadius: '4px', marginBottom: '1rem', fontSize: '0.875rem' }}>
              {resendState.resendSuccess}
            </div>
          )}
          {resendState?.resendError && (
             <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '0.75rem', borderRadius: '4px', marginBottom: '1rem', fontSize: '0.875rem' }}>
               {resendState.resendError}
             </div>
          )}
          <form action={resendAction} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <label htmlFor="email" style={{ fontWeight: 500, fontSize: '0.875rem' }}>Email Address</label>
              <input
                type="email"
                id="email"
                name="email"
                required
                style={{
                  padding: '0.75rem',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--border-radius)',
                  fontFamily: 'inherit',
                }}
              />
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isResending}
              style={{ width: '100%', opacity: isResending ? 0.7 : 1 }}
            >
              {isResending ? 'Sending...' : 'Resend Link'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <form action={confirmAction} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', alignItems: 'center' }}>
      <input type="hidden" name="token_hash" value={tokenHash} />
      <input type="hidden" name="type" value={type} />

      <p style={{ textAlign: 'center', marginBottom: '1rem' }}>
        Click the button below to verify your email address and activate your account.
      </p>

      <button
        type="submit"
        className="btn btn-primary"
        disabled={isConfirming}
        style={{ width: '100%', opacity: isConfirming ? 0.7 : 1, padding: '0.75rem' }}
      >
        {isConfirming ? 'Verifying...' : 'Confirm Email'}
      </button>
    </form>
  );
}
