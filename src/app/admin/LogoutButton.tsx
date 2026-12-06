'use client';

import { logoutAdmin } from './actions';

export default function LogoutButton() {
  return (
    <button
      onClick={() => logoutAdmin()}
      className="btn btn-secondary"
      style={{ padding: '0.5rem 1rem', fontSize: '0.875rem' }}
    >
      Sign Out
    </button>
  );
}
