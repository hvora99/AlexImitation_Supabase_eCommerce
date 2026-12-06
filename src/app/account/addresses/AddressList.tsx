'use client';

import { useState } from 'react';
import AddressForm from './AddressForm';
import { deleteAddress } from './actions';

export default function AddressList({ addresses }: { addresses: Record<string, string>[] }) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const handleDelete = async (id: string) => {
    if (confirm('Are you sure you want to delete this address?')) {
      const res = await deleteAddress(id);
      if (res.error) setDeleteError(res.error);
    }
  };

  return (
    <div>
      {deleteError && (
        <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '0.75rem', borderRadius: '4px', fontSize: '0.875rem', marginBottom: '1rem' }}>
          {deleteError}
        </div>
      )}

      {!isAdding && !editingId && (
        <button className="btn btn-primary" onClick={() => setIsAdding(true)} style={{ marginBottom: '1.5rem' }}>
          Add New Address
        </button>
      )}

      {isAdding && (
        <div style={{ border: '1px solid var(--color-border)', padding: '1.5rem', borderRadius: '8px', marginBottom: '2rem' }}>
          <h3 style={{ fontSize: '1.125rem', marginBottom: '1rem' }}>Add New Address</h3>
          <AddressForm onSuccess={() => setIsAdding(false)} onCancel={() => setIsAdding(false)} />
        </div>
      )}

      {addresses.length === 0 && !isAdding ? (
        <p style={{ color: 'var(--color-text-muted)' }}>You have no saved addresses.</p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '1.5rem' }}>
          {addresses.map(addr => (
            <div key={addr.id} style={{ border: '1px solid var(--color-border)', padding: '1.5rem', borderRadius: '8px' }}>
              {editingId === addr.id ? (
                <>
                  <h3 style={{ fontSize: '1.125rem', marginBottom: '1rem' }}>Edit Address</h3>
                  <AddressForm initialData={addr} onSuccess={() => setEditingId(null)} onCancel={() => setEditingId(null)} />
                </>
              ) : (
                <>
                  <div style={{ marginBottom: '1rem', lineHeight: 1.5 }}>
                    <p style={{ fontWeight: 600 }}>{addr.first_name} {addr.last_name}</p>
                    <p>{addr.line1}</p>
                    {addr.line2 && <p>{addr.line2}</p>}
                    <p>{addr.city}, {addr.state} {addr.postal_code}</p>
                    <p>{addr.country}</p>
                  </div>
                  <div style={{ display: 'flex', gap: '1rem' }}>
                    <button onClick={() => setEditingId(addr.id)} style={{ background: 'none', border: 'none', color: 'var(--color-primary-dark)', cursor: 'pointer', padding: 0, fontWeight: 500 }}>Edit</button>
                    <button onClick={() => handleDelete(addr.id)} style={{ background: 'none', border: 'none', color: '#B91C1C', cursor: 'pointer', padding: 0, fontWeight: 500 }}>Delete</button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
