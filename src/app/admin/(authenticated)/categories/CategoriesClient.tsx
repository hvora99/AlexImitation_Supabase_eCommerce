'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { saveCategory } from './actions';

export type Category = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  icon: string | null;
  is_active: boolean;
};

export default function CategoriesClient({
  initialCategories,
  error
}: {
  initialCategories: Category[];
  error?: string;
}) {
  const [view, setView] = useState<'list' | 'add' | 'edit'>('list');
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [formError, setFormError] = useState('');
  const [isPending, startTransition] = useTransition();

  if (error) {
    return (
      <div className="surface" style={{ padding: '2rem', textAlign: 'center', color: '#B91C1C', backgroundColor: '#FEE2E2' }}>
        <p>Error loading data: {error}</p>
        <Link href="/admin" className="btn btn-secondary" style={{ marginTop: '1rem' }}>Back to Dashboard</Link>
      </div>
    );
  }

  const handleEdit = (category: Category) => {
    setEditingCategory(category);
    setFormError('');
    setView('edit');
  };

  const handleAdd = () => {
    setEditingCategory(null);
    setFormError('');
    setView('add');
  };

  const handleCancel = () => {
    setView('list');
    setEditingCategory(null);
    setFormError('');
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError('');
    const formData = new FormData(e.currentTarget);

    startTransition(async () => {
      const result = await saveCategory(formData);
      if (result?.error) {
        setFormError(result.error);
      } else if (result?.success) {
        setView('list');
        setEditingCategory(null);
      }
    });
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem' }}>
        <div>
          <Link href="/admin" style={{ fontSize: '0.875rem', marginBottom: '0.5rem', display: 'inline-block' }}>&larr; Back to Dashboard</Link>
          <h1 className="section-title" style={{ margin: 0 }}>Category Management</h1>
        </div>

        {view === 'list' ? (
          <button onClick={handleAdd} className="btn btn-primary">
            Add Category
          </button>
        ) : (
          <button onClick={handleCancel} className="btn btn-secondary">
            Cancel
          </button>
        )}
      </div>

      {view === 'list' && (
        <div className="surface" style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--color-border)', backgroundColor: 'var(--color-bg-cream)' }}>
                <th style={{ padding: '1rem' }}>Title</th>
                <th style={{ padding: '1rem' }}>Slug</th>
                <th style={{ padding: '1rem' }}>Description</th>
                <th style={{ padding: '1rem' }}>Status</th>
                <th style={{ padding: '1rem' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {initialCategories.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                    No categories found. Add your first category.
                  </td>
                </tr>
              ) : (
                initialCategories.map((category) => (
                  <tr key={category.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                    <td style={{ padding: '1rem', fontWeight: 500 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        {category.icon && (
                          <div style={{ width: '20px', height: '20px', color: 'var(--color-primary)' }} dangerouslySetInnerHTML={{ __html: category.icon }} />
                        )}
                        {category.title}
                      </div>
                    </td>
                    <td style={{ padding: '1rem', color: 'var(--color-text-muted)' }}>{category.slug}</td>
                    <td style={{ padding: '1rem' }}>
                      <span style={{ display: 'inline-block', maxWidth: '200px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {category.description || '-'}
                      </span>
                    </td>
                    <td style={{ padding: '1rem' }}>
                      <span style={{
                        padding: '0.25rem 0.5rem',
                        borderRadius: '999px',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        backgroundColor: category.is_active ? '#D1FAE5' : '#FEE2E2',
                        color: category.is_active ? '#065F46' : '#991B1B'
                      }}>
                        {category.is_active ? 'Active' : 'Draft'}
                      </span>
                    </td>
                    <td style={{ padding: '1rem' }}>
                      <button onClick={() => handleEdit(category)} className="btn btn-secondary" style={{ padding: '0.25rem 0.75rem', fontSize: '0.75rem' }}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {(view === 'add' || view === 'edit') && (
        <div className="surface" style={{ padding: '2rem', maxWidth: '800px' }}>
          <h2 style={{ color: 'var(--color-primary-dark)', marginBottom: '1.5rem' }}>
            {view === 'add' ? 'Add New Category' : 'Edit Category'}
          </h2>

          {formError && (
            <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem', fontWeight: 500 }}>
              {formError}
            </div>
          )}

          <form style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }} onSubmit={handleSubmit}>
            {editingCategory && <input type="hidden" name="id" value={editingCategory.id} />}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>Category Title *</label>
                <input
                  type="text"
                  name="title"
                  defaultValue={editingCategory?.title || ''}
                  style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}
                  required
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>URL Slug *</label>
                <input
                  type="text"
                  name="slug"
                  defaultValue={editingCategory?.slug || ''}
                  style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}
                  required
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <label style={{ fontWeight: 500 }}>Description</label>
              <textarea
                name="description"
                rows={3}
                defaultValue={editingCategory?.description || ''}
                style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px', fontFamily: 'inherit' }}
              ></textarea>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <label style={{ fontWeight: 500 }}>SVG Icon (optional)</label>
              <textarea
                name="icon"
                rows={3}
                defaultValue={editingCategory?.icon || ''}
                placeholder="<svg>...</svg>"
                style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px', fontFamily: 'monospace' }}
              ></textarea>
              <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Paste raw SVG code here to display next to the category.</p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input
                type="checkbox"
                id="isActive"
                name="isActive"
                defaultChecked={editingCategory ? editingCategory.is_active : true}
                style={{ width: '1rem', height: '1rem' }}
              />
              <label htmlFor="isActive" style={{ fontWeight: 500 }}>Category is active and visible on store</label>
            </div>

            <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
              <button type="submit" className="btn btn-primary" disabled={isPending} style={{ opacity: isPending ? 0.7 : 1 }}>
                {isPending ? 'Saving...' : 'Save Category'}
              </button>
              <button type="button" className="btn btn-secondary" onClick={handleCancel} disabled={isPending}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
