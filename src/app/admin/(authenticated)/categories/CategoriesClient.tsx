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
  image_path?: string | null;
  image_url?: string | null;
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
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);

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
    setImageFile(null);
    setRemoveImage(false);
    setView('edit');
  };

  const handleAdd = () => {
    setEditingCategory(null);
    setFormError('');
    setImageFile(null);
    setRemoveImage(false);
    setView('add');
  };

  const handleCancel = () => {
    setView('list');
    setEditingCategory(null);
    setFormError('');
    setImageFile(null);
    setRemoveImage(false);
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError('');
    const formData = new FormData(e.currentTarget);

    if (imageFile) {
      formData.append('imageFile', imageFile);
    }
    if (removeImage) {
      formData.append('removeImage', 'true');
    }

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
                <th style={{ padding: '1rem', width: '60px' }}>Image</th>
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
                  <td colSpan={6} style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                    No categories found. Add your first category.
                  </td>
                </tr>
              ) : (
                initialCategories.map((category) => (
                  <tr key={category.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                    <td style={{ padding: '1rem' }}>
                      <div style={{ width: '40px', height: '40px', borderRadius: '4px', overflow: 'hidden', backgroundColor: 'var(--color-bg-cream)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {category.image_url ? (
                          <img src={category.image_url} alt={category.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : category.icon ? (
                          <div style={{ width: '20px', height: '20px', color: 'var(--color-primary)' }} dangerouslySetInnerHTML={{ __html: category.icon }} />
                        ) : (
                          <span style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)' }}>No img</span>
                        )}
                      </div>
                    </td>
                    <td style={{ padding: '1rem', fontWeight: 500 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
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
              <label style={{ fontWeight: 500 }}>Category Image (optional)</label>

              {!removeImage && editingCategory?.image_url && !imageFile ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
                  <img src={editingCategory.image_url} alt="Current" style={{ width: '80px', height: '80px', objectFit: 'cover', borderRadius: '4px' }} />
                  <div>
                    <p style={{ margin: '0 0 0.5rem 0', fontSize: '0.875rem' }}>Current image</p>
                    <button type="button" onClick={() => setRemoveImage(true)} className="btn btn-secondary" style={{ padding: '0.25rem 0.75rem', fontSize: '0.75rem', color: '#B91C1C' }}>Remove Image</button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <input
                    type="file"
                    accept="image/jpeg, image/png, image/webp"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        setImageFile(e.target.files[0]);
                        setRemoveImage(false);
                      }
                    }}
                    style={{ padding: '0.5rem', border: '1px dashed var(--color-border)', borderRadius: '4px' }}
                  />
                  <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', margin: 0 }}>
                    Accepted formats: JPEG, PNG, WebP. Max size: 5MB.
                  </p>
                  {imageFile && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginTop: '0.5rem' }}>
                      <span style={{ fontSize: '0.875rem', color: 'var(--color-primary-dark)' }}>{imageFile.name} selected</span>
                      <button type="button" onClick={() => setImageFile(null)} className="btn btn-secondary" style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}>Clear</button>
                    </div>
                  )}
                  {removeImage && (
                    <p style={{ fontSize: '0.875rem', color: '#B91C1C', margin: 0 }}>Image will be removed upon saving.</p>
                  )}
                </div>
              )}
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
