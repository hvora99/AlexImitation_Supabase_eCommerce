'use client';

import { useState, useTransition, useRef } from 'react';
import Link from 'next/link';
import { saveProduct, getProductImages } from './actions';
import { isEqualAttributes, getCanonicalAttributes } from '@/utils/attributes';

export type Category = {
  id: string;
  title: string;
};

export type Variant = {
  id: string;
  sku: string;
  price: number;
  compare_at_price: number | null;
  stock_quantity: number;
  is_default: boolean;
  is_active: boolean;
  attributes: Record<string, string>;
};

export type Product = {
  id: string;
  product_type: 'simple' | 'variable';
  variantId: string; // ID of the default variant
  name: string;
  slug: string;
  sku: string;
  description: string | null;
  price: number;
  compare_at_price: number | null;
  stock_quantity: number;
  is_active: boolean;
  category_id: string | null;
  categories: Category | null;
  variants: Variant[];
  featuredImage?: string | null;
};

type ImageState = {
  isExisting: boolean;
  file?: File;
  preview: string;
  id?: string;
  path?: string;
};

type AttributeDef = {
  name: string;
  values: string[];
};

type VariantState = {
  id: string;
  sku?: string;
  attributes: Record<string, string>;
  price: string;
  compareAtPrice: string;
  stockQuantity: string;
  isActive: boolean;
  isDefault: boolean;
  expectedStock?: number;
  stockReason?: string;
};

export default function ProductsClient({
  initialProducts,
  categories,
  error
}: {
  initialProducts: Product[];
  categories: Category[];
  error?: string;
}) {
  const [view, setView] = useState<'list' | 'add' | 'edit'>('list');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [formError, setFormError] = useState('');

  // Filters and Search
  const [searchTerm, setSearchTerm] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  // Auto-slug
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [isSlugManuallyEdited, setIsSlugManuallyEdited] = useState(false);

  // Type
  const [productType, setProductType] = useState<'simple' | 'variable'>('simple');

  // Simple Product Fields
  const [priceInput, setPriceInput] = useState('');
  const [compareAtPriceInput, setCompareAtPriceInput] = useState('');
  const [stockQuantityInput, setStockQuantityInput] = useState('0');
  const [stockReason, setStockReason] = useState('');

  // Variable Product Fields
  const [attributes, setAttributes] = useState<AttributeDef[]>([]);
  const [variants, setVariants] = useState<VariantState[]>([]);

  // Images
  const [images, setImages] = useState<ImageState[]>([]);
  const [primaryIndex, setPrimaryIndex] = useState(0);
  const [deletedImageIds, setDeletedImageIds] = useState<string[]>([]);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isPending, startTransition] = useTransition();

  const generateSlug = (text: string) => {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
  };

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newName = e.target.value;
    setName(newName);
    if (!isSlugManuallyEdited) {
      setSlug(generateSlug(newName));
    }
  };

  const handleSlugChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSlug(e.target.value);
    setIsSlugManuallyEdited(true);
  };

  const filteredProducts = initialProducts.filter(p => {
    const matchesSearch = !searchTerm || (
      p.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.sku.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.variants?.some(v => v.sku.toLowerCase().includes(searchTerm.toLowerCase()))
    );
    const matchesCat = !filterCategory || p.category_id === filterCategory;
    const matchesType = !filterType || p.product_type === filterType;
    const matchesStatus = !filterStatus || (filterStatus === 'active' ? p.is_active : !p.is_active);

    return matchesSearch && matchesCat && matchesType && matchesStatus;
  });

  if (error) {
    return (
      <div className="surface" style={{ padding: '2rem', textAlign: 'center', color: '#B91C1C', backgroundColor: '#FEE2E2' }}>
        <p>Error loading data: {error}</p>
        <Link href="/admin" className="btn btn-secondary" style={{ marginTop: '1rem' }}>Back to Dashboard</Link>
      </div>
    );
  }

  const handleEdit = async (product: Product) => {
    images.forEach(img => !img.isExisting && URL.revokeObjectURL(img.preview));
    setImages([]);
    setPrimaryIndex(0);
    setDeletedImageIds([]);
    setEditingProduct(product);
    setName(product.name);
    setSlug(product.slug);
    setIsSlugManuallyEdited(true);
    setProductType(product.product_type);

    if (product.product_type === 'simple') {
      setPriceInput(product.price.toString());
      setCompareAtPriceInput(product.compare_at_price ? product.compare_at_price.toString() : '');
      setStockQuantityInput(product.stock_quantity.toString());
      setStockReason('');
      setAttributes([]);
      setVariants([]);
    } else {
      // Reconstruct attributes from variants
      const attrMap: Record<string, Set<string>> = {};
      product.variants.forEach(v => {
        Object.entries(v.attributes || {}).forEach(([key, val]) => {
          if (!attrMap[key]) attrMap[key] = new Set();
          attrMap[key].add(val);
        });
      });
      const reconstructedAttrs = Object.keys(attrMap).map(k => ({
        name: k,
        values: Array.from(attrMap[k])
      }));
      setAttributes(reconstructedAttrs);

      setVariants(product.variants.map(v => ({
        id: v.id,
        sku: v.sku,
        attributes: v.attributes,
        price: v.price.toString(),
        compareAtPrice: v.compare_at_price !== null ? v.compare_at_price.toString() : '',
        stockQuantity: v.stock_quantity.toString(),
        isActive: v.is_active,
        isDefault: v.is_default,
        expectedStock: v.stock_quantity,
        stockReason: ''
      })));
    }

    setFormError('');
    setView('edit');

    const res = await getProductImages(product.id);
    if (res.images && res.images.length > 0) {
      setImages(res.images.map(img => ({
        isExisting: true,
        preview: img.signedUrl,
        id: img.id,
        path: img.path
      })));
    }
  };

  const handleAdd = () => {
    images.forEach(img => !img.isExisting && URL.revokeObjectURL(img.preview));
    setImages([]);
    setPrimaryIndex(0);
    setDeletedImageIds([]);
    setEditingProduct(null);
    setName('');
    setSlug('');
    setIsSlugManuallyEdited(false);
    setProductType('simple');
    setPriceInput('');
    setCompareAtPriceInput('');
    setStockQuantityInput('0');
    setStockReason('');
    setAttributes([]);
    setVariants([]);
    setFormError('');
    setView('add');
  };

  const handleCancel = () => {
    images.forEach(img => !img.isExisting && URL.revokeObjectURL(img.preview));
    setImages([]);
    setPrimaryIndex(0);
    setDeletedImageIds([]);
    setView('list');
    setEditingProduct(null);
    setFormError('');
    setName('');
    setSlug('');
    setIsSlugManuallyEdited(false);
    setProductType('simple');
    setPriceInput('');
    setCompareAtPriceInput('');
    setStockQuantityInput('0');
    setStockReason('');
    setAttributes([]);
    setVariants([]);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const newFiles = Array.from(e.target.files).map(file => ({
        isExisting: false,
        file,
        preview: URL.createObjectURL(file)
      }));
      setImages(prev => [...prev, ...newFiles]);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeImage = (index: number) => {
    setImages(prev => {
      const newFiles = [...prev];
      const img = newFiles[index];
      if (img.isExisting && img.id) {
        setDeletedImageIds(deleted => [...deleted, img.id!]);
      } else {
        URL.revokeObjectURL(img.preview);
      }
      newFiles.splice(index, 1);
      return newFiles;
    });
    if (primaryIndex === index) {
      setPrimaryIndex(0);
    } else if (primaryIndex > index) {
      setPrimaryIndex(prev => prev - 1);
    }
  };

  const handleDragStart = (e: React.DragEvent, index: number) => {
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
  };
  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; };
  const handleDrop = (e: React.DragEvent, dropIndex: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === dropIndex) return;
    setImages(prev => {
      const newImages = [...prev];
      const [draggedItem] = newImages.splice(draggedIndex, 1);
      newImages.splice(dropIndex, 0, draggedItem);
      return newImages;
    });
    if (primaryIndex === draggedIndex) setPrimaryIndex(dropIndex);
    else if (draggedIndex < primaryIndex && dropIndex >= primaryIndex) setPrimaryIndex(prev => prev - 1);
    else if (draggedIndex > primaryIndex && dropIndex <= primaryIndex) setPrimaryIndex(prev => prev + 1);
    setDraggedIndex(null);
  };

  // Variable Helpers
  const addAttribute = () => setAttributes([...attributes, { name: '', values: [] }]);
  const updateAttributeName = (idx: number, name: string) => {
    const newAttrs = [...attributes];
    newAttrs[idx].name = name;
    setAttributes(newAttrs);
  };
  const updateAttributeValues = (idx: number, valsStr: string) => {
    const newAttrs = [...attributes];
    newAttrs[idx].values = valsStr.split(',').map(s => s.trim()).filter(Boolean);
    setAttributes(newAttrs);
  };
  const removeAttribute = (idx: number) => setAttributes(attributes.filter((_, i) => i !== idx));

  const generateCombinations = () => {
    if (attributes.length === 0) return;
    const activeAttrs = attributes.filter(a => a.name && a.values.length > 0);
    if (activeAttrs.length === 0) return;

    const combos: Record<string, string>[] = [];
    const helper = (attrIndex: number, currentCombo: Record<string, string>) => {
      if (attrIndex === activeAttrs.length) {
        combos.push({ ...currentCombo });
        return;
      }
      const attr = activeAttrs[attrIndex];
      for (const val of attr.values) {
        currentCombo[attr.name] = val;
        helper(attrIndex + 1, currentCombo);
      }
    };
    helper(0, {});

    if (combos.length > 100) {
      alert("Too many combinations! Please limit attribute values to prevent excessive generation.");
      return;
    }

    const newVars = [...variants];

    combos.forEach(combo => {
      const existing = newVars.find(v => isEqualAttributes(v.attributes, combo));
      if (!existing) {
        newVars.push({
          id: '',
          sku: 'Auto-generated',
          attributes: combo,
          price: priceInput || '0',
          compareAtPrice: compareAtPriceInput || '',
          stockQuantity: '0',
          isActive: true,
          isDefault: false,
          expectedStock: undefined,
          stockReason: ''
        });
      }
    });

    if (newVars.length > 0 && !newVars.some(v => v.isDefault)) {
      newVars[0].isDefault = true;
    }

    setVariants(newVars);
  };

  const addManualVariant = () => {
    const initialAttrs: Record<string, string> = {};
    attributes.filter(a => a.name).forEach(a => {
      initialAttrs[a.name] = a.values[0] || '';
    });

    const newVars = [...variants];
    newVars.push({
      id: '',
      sku: 'Auto-generated',
      attributes: initialAttrs,
      price: priceInput || '0',
      compareAtPrice: compareAtPriceInput || '',
      stockQuantity: '0',
      isActive: true,
      isDefault: newVars.length === 0,
      expectedStock: undefined,
      stockReason: ''
    });
    setVariants(newVars);
  };

  const updateVariantAttribute = (index: number, attrName: string, value: string) => {
    const newVars = [...variants];
    newVars[index] = {
      ...newVars[index],
      attributes: { ...newVars[index].attributes, [attrName]: value }
    };
    setVariants(newVars);
  };

  const handleMapOriginalVariant = (targetIndex: number) => {
    if (!editingProduct) return;
    const newVars = [...variants];
    newVars.forEach(v => {
      if (v.id === editingProduct.variantId) {
        v.id = '';
        v.sku = 'Auto-generated';
      v.stockQuantity = '0';
      v.expectedStock = undefined;
      v.stockReason = '';
      v.price = priceInput || '0';
      v.compareAtPrice = compareAtPriceInput || '';
    }
  });
  if (targetIndex >= 0) {
    newVars[targetIndex].id = editingProduct.variantId;
    newVars[targetIndex].sku = editingProduct.sku;
    newVars[targetIndex].price = editingProduct.price.toString();
    newVars[targetIndex].compareAtPrice = editingProduct.compare_at_price !== null ? editingProduct.compare_at_price.toString() : '';
    newVars[targetIndex].stockQuantity = editingProduct.stock_quantity.toString();
    newVars[targetIndex].expectedStock = editingProduct.stock_quantity;
    newVars[targetIndex].stockReason = '';
  }
  setVariants(newVars);
  };

  const removeVariant = (index: number) => {
    if (editingProduct?.product_type === 'simple' && productType === 'variable' && variants[index].id === editingProduct.variantId) {
      alert("Cannot remove the original mapped variant. Please map the original variant to another combination first.");
      return;
    }
    const newVars = [...variants];
    const removed = newVars.splice(index, 1)[0];
    if (removed.isDefault && newVars.length > 0) {
      newVars[0].isDefault = true;
    }
    setVariants(newVars);
  };

  const updateVariant = (index: number, field: keyof VariantState, value: string | boolean | number) => {
    const newVars = [...variants];
    if (field === 'isDefault' && value === true) {
      newVars.forEach(v => v.isDefault = false);
    }
    newVars[index] = { ...newVars[index], [field]: value };
    setVariants(newVars);
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError('');
    const formData = new FormData(e.currentTarget);

    const imageOrders = images.map((img, index) => ({
      isNew: !img.isExisting,
      id: img.id,
      index
    }));
    images.forEach(img => {
      if (!img.isExisting && img.file) formData.append('images', img.file);
    });

    formData.append('primaryImageIndex', primaryIndex.toString());
    formData.append('deletedImages', JSON.stringify(deletedImageIds));
    formData.append('imageOrders', JSON.stringify(imageOrders));
    formData.append('productType', productType);

    if (productType === 'simple') {
      formData.append('price', priceInput);
      formData.append('compareAtPrice', compareAtPriceInput);
      formData.append('stockQuantity', stockQuantityInput);
      if (stockReason) formData.append('stockReason', stockReason);
    } else {
      if (editingProduct && editingProduct.product_type === 'simple') {
        const hasMapped = variants.some(v => v.id === editingProduct.variantId);
        if (!hasMapped) {
          setFormError("Map the original variant to a combination before converting to variable.");
          return;
        }
      }
      const seen = new Set();
      for (const v of variants) {
        if (v.isActive) {
          const key = getCanonicalAttributes(v.attributes);
          if (key === null) {
            setFormError('Variant attributes cannot be blank or contain duplicate normalized names.');
            return;
          }
          if (seen.has(key)) {
            setFormError('Duplicate active variant combinations are not allowed.');
            return;
          }
          seen.add(key);
        }
      }
      formData.append('variants', JSON.stringify(variants.map(v => ({
        ...v,
        target_stock: v.stockQuantity ? parseInt(v.stockQuantity, 10) : 0,
        expected_stock: v.expectedStock,
        stock_reason: v.stockReason,
        compare_at_price: v.compareAtPrice ? parseFloat(v.compareAtPrice) : null,
        price: parseFloat(v.price),
        is_default: v.isDefault,
        is_active: v.isActive
      }))));
    }

    startTransition(async () => {
      const result = await saveProduct(formData);
      if (result?.error) {
        setFormError(result.error);
        if (result.productId && (productType === 'simple' ? result.variantId : true)) {
          setEditingProduct((prev) => ({
            ...(prev || {}),
            id: result.productId,
            variantId: result.variantId || '',
            slug: slug,
            stock_quantity: parseInt(stockQuantityInput, 10)
          } as Product));
          setView('edit');
        }
      } else if (result?.success) {
        setView('list');
        setEditingProduct(null);
      }
    });
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem' }}>
        <div>
          <Link href="/admin" style={{ fontSize: '0.875rem', marginBottom: '0.5rem', display: 'inline-block' }}>&larr; Back to Dashboard</Link>
          <h1 className="section-title" style={{ margin: 0 }}>Product Management</h1>
        </div>
        {view === 'list' ? (
          <button onClick={handleAdd} className="btn btn-primary">Add Product</button>
        ) : (
          <button onClick={handleCancel} className="btn btn-secondary">Cancel</button>
        )}
      </div>

      {view === 'list' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          <div className="surface" style={{ padding: '1.5rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              placeholder="Search by name or SKU..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px', flex: '1', minWidth: '200px' }}
            />
            <select value={filterCategory} onChange={e => setFilterCategory(e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
              <option value="">All Categories</option>
              {categories.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
            <select value={filterType} onChange={e => setFilterType(e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
              <option value="">All Types</option>
              <option value="simple">Simple</option>
              <option value="variable">Variable</option>
            </select>
            <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
              <option value="">All Statuses</option>
              <option value="active">Active</option>
              <option value="draft">Draft</option>
            </select>
          </div>

          <div className="surface" style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--color-border)', backgroundColor: 'var(--color-bg-cream)' }}>
                  <th style={{ padding: '1rem' }}>Product</th>
                  <th style={{ padding: '1rem' }}>Type</th>
                  <th style={{ padding: '1rem' }}>Category</th>
                  <th style={{ padding: '1rem' }}>Price</th>
                  <th style={{ padding: '1rem' }}>Stock</th>
                  <th style={{ padding: '1rem' }}>Status</th>
                  <th style={{ padding: '1rem' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredProducts.length === 0 ? (
                  <tr><td colSpan={7} style={{ padding: '2rem', textAlign: 'center' }}>No products found matching filters.</td></tr>
                ) : (
                  filteredProducts.map((product: Product) => (
                    <tr key={product.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                      <td style={{ padding: '1rem', display: 'flex', alignItems: 'center', gap: '1rem' }}>
                        <div style={{ width: '40px', height: '40px', borderRadius: '4px', overflow: 'hidden', backgroundColor: 'var(--color-bg-cream)', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          {product.featuredImage ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={product.featuredImage} alt={product.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          ) : (
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
                          )}
                        </div>
                        <div>
                          <div style={{ fontWeight: 500 }}>{product.name}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{product.sku}</div>
                        </div>
                      </td>
                      <td style={{ padding: '1rem', color: 'var(--color-text-muted)', textTransform: 'capitalize' }}>{product.product_type}</td>
                      <td style={{ padding: '1rem' }}>{product.categories?.title || 'Uncategorized'}</td>
                      <td style={{ padding: '1rem' }}>₹{Number(product.price).toFixed(2)}</td>
                      <td style={{ padding: '1rem' }}>{product.product_type === 'simple' ? product.stock_quantity : `${product.variants?.reduce((acc, v) => acc + (v.is_active ? v.stock_quantity : 0), 0) || 0} (Total)`}</td>
                      <td style={{ padding: '1rem' }}>
                        <span style={{
                          padding: '0.25rem 0.5rem', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 600,
                          backgroundColor: product.is_active ? '#D1FAE5' : '#FEE2E2', color: product.is_active ? '#065F46' : '#991B1B'
                        }}>
                          {product.is_active ? 'Active' : 'Draft'}
                        </span>
                      </td>
                      <td style={{ padding: '1rem' }}>
                        <button onClick={() => handleEdit(product)} className="btn btn-secondary" style={{ padding: '0.25rem 0.75rem', fontSize: '0.75rem' }}>Edit</button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(view === 'add' || view === 'edit') && (
        <div className="surface" style={{ padding: '2rem', maxWidth: '900px' }}>
          <h2 style={{ color: 'var(--color-primary-dark)', marginBottom: '1.5rem' }}>
            {view === 'add' ? 'Add New Product' : 'Edit Product'}
          </h2>

          {formError && (
            <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem', fontWeight: 500 }}>
              {formError}
            </div>
          )}

          <form style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }} onSubmit={handleSubmit}>
            {editingProduct && <input type="hidden" name="id" value={editingProduct.id} />}
            {editingProduct && productType === 'simple' && <input type="hidden" name="variantId" value={editingProduct.variantId} />}
            {editingProduct && productType === 'simple' && <input type="hidden" name="expectedStock" value={editingProduct.stock_quantity} />}
            {editingProduct && <input type="hidden" name="oldSlug" value={editingProduct.slug} />}

            <div style={{ display: 'flex', gap: '1rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: editingProduct ? 'not-allowed' : 'pointer', opacity: editingProduct ? 0.6 : 1 }}>
                <input type="radio" name="productTypeRadio" checked={productType === 'simple'} onChange={() => !editingProduct && setProductType('simple')} disabled={!!editingProduct} /> Simple Product
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: (editingProduct && productType === 'variable') ? 'not-allowed' : 'pointer', opacity: (editingProduct && productType === 'variable') ? 0.6 : 1 }}>
                <input type="radio" name="productTypeRadio" checked={productType === 'variable'} onChange={() => {
                  if (!editingProduct || productType === 'simple') setProductType('variable');
                }} disabled={!!editingProduct && productType === 'variable'} /> Variable Product
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>Product Name *</label>
                <input type="text" name="name" value={name} onChange={handleNameChange} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>URL Slug *</label>
                <input type="text" name="slug" value={slug} onChange={handleSlugChange} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>SKU *</label>
                <input type="text" name="sku" defaultValue={editingProduct?.sku || 'Auto-generated upon saving'} readOnly style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px', backgroundColor: '#F3F4F6', color: '#6B7280' }} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>Category</label>
                <select name="categoryId" defaultValue={editingProduct?.category_id || ''} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px', backgroundColor: 'white' }}>
                  <option value="">Select a category...</option>
                  {categories.map((cat: Category) => <option key={cat.id} value={cat.id}>{cat.title}</option>)}
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <label style={{ fontWeight: 500 }}>Description</label>
              <textarea name="description" rows={4} defaultValue={editingProduct?.description || ''} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px', fontFamily: 'inherit' }}></textarea>
            </div>

            {productType === 'simple' ? (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '1.5rem' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label style={{ fontWeight: 500 }}>Price (₹) *</label>
                    <input type="number" step="0.01" value={priceInput} onChange={e => setPriceInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label style={{ fontWeight: 500 }}>Compare-at Price (₹)</label>
                    <input type="number" step="0.01" value={compareAtPriceInput} onChange={e => setCompareAtPriceInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label style={{ fontWeight: 500 }}>Stock Quantity *</label>
                    <input type="number" value={stockQuantityInput} onChange={(e) => setStockQuantityInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                  </div>
                </div>
                {editingProduct && editingProduct.stock_quantity.toString() !== stockQuantityInput && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', gridColumn: '1 / -1' }}>
                    <label style={{ fontWeight: 500 }}>Reason for Stock Adjustment *</label>
                    <input type="text" value={stockReason} onChange={(e) => setStockReason(e.target.value)} placeholder="e.g., Inventory recount..." style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                  </div>
                )}
              </>
            ) : (
              <div style={{ border: '1px solid var(--color-border)', padding: '1.5rem', borderRadius: '4px', backgroundColor: '#fafafa' }}>
                <h3 style={{ margin: '0 0 1rem 0' }}>Attributes</h3>
                {attributes.map((attr, idx) => (
                  <div key={idx} style={{ display: 'flex', gap: '1rem', marginBottom: '1rem', alignItems: 'center' }}>
                    <input type="text" placeholder="Name (e.g., Size)" value={attr.name} onChange={e => updateAttributeName(idx, e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                    <input type="text" placeholder="Values (comma separated, e.g., S, M, L)" value={attr.values.join(', ')} onChange={e => updateAttributeValues(idx, e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px', flex: 1 }} />
                    <button type="button" onClick={() => removeAttribute(idx)} className="btn btn-secondary" style={{ color: '#B91C1C' }}>Remove</button>
                  </div>
                ))}
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
                  <button type="button" onClick={addAttribute} className="btn btn-secondary">+ Add Attribute</button>
                  <button type="button" onClick={generateCombinations} className="btn btn-primary">Generate Variants</button>
                  <button type="button" onClick={addManualVariant} className="btn btn-secondary">+ Add Variant</button>
                  <span style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>(Separate multiple values with commas, e.g., S, M, L)</span>
                </div>

                {editingProduct && editingProduct.product_type === 'simple' && productType === 'variable' && variants.length > 0 && (
                  <div style={{ padding: '1rem', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '4px', marginTop: '1rem' }}>
                    <h4 style={{ margin: '0 0 0.5rem 0', color: '#1E3A8A' }}>Map Original Variant</h4>
                    <p style={{ fontSize: '0.875rem', color: '#1E40AF', margin: '0 0 1rem 0' }}>
                      You are converting a simple product to a variable product. Please select which attribute combination corresponds to the original product (SKU: {editingProduct.sku}, Stock: {editingProduct.stock_quantity}). This preserves its inventory history.
                    </p>
                    <select
                      style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px', width: '100%', maxWidth: '500px' }}
                      value={variants.findIndex(v => v.id === editingProduct.variantId)}
                      onChange={(e) => handleMapOriginalVariant(Number(e.target.value))}
                    >
                      <option value="-1">-- Select a combination --</option>
                      {variants.map((v, idx) => (
                        <option key={idx} value={idx}>
                          {Object.entries(v.attributes).map(([k, val]) => `${k}: ${val}`).join(' / ')}
                          {v.id === editingProduct.variantId ? ' (Currently Mapped)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {variants.length > 0 && (
                  <div style={{ marginTop: '2rem', overflowX: 'auto' }}>
                    <h3 style={{ margin: '0 0 1rem 0' }}>Variants ({variants.length})</h3>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem', background: 'white' }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
                          <th style={{ padding: '0.5rem' }}>Default</th>
                          <th style={{ padding: '0.5rem' }}>Active</th>
                          <th style={{ padding: '0.5rem' }}>SKU</th>
                          <th style={{ padding: '0.5rem' }}>Attributes</th>
                          <th style={{ padding: '0.5rem' }}>Selling Price</th>
                          <th style={{ padding: '0.5rem' }}>Compare-at</th>
                          <th style={{ padding: '0.5rem' }}>Stock</th>
                          <th style={{ padding: '0.5rem' }}>Stock Reason</th>
                          <th style={{ padding: '0.5rem' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {variants.map((variant, idx) => (
                          <tr key={idx} style={{ borderBottom: '1px solid var(--color-border)' }}>
                            <td style={{ padding: '0.5rem', textAlign: 'center' }}>
                              <input type="radio" name="defaultVariant" checked={variant.isDefault} onChange={() => updateVariant(idx, 'isDefault', true)} />
                            </td>
                            <td style={{ padding: '0.5rem', textAlign: 'center' }}>
                              <input type="checkbox" checked={variant.isActive} onChange={e => updateVariant(idx, 'isActive', e.target.checked)} />
                            </td>
                            <td style={{ padding: '0.5rem', color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>
                              {variant.id ? variant.sku : 'Auto-generated'}
                            </td>
                            <td style={{ padding: '0.5rem' }}>
                              {!variant.id ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                  {attributes.filter(a => a.name).map(a => (
                                    <div key={a.name} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.75rem' }}>
                                      <span style={{ fontWeight: 500, minWidth: '40px' }}>{a.name}:</span>
                                      <input
                                        type="text"
                                        value={variant.attributes[a.name] || ''}
                                        onChange={e => updateVariantAttribute(idx, a.name, e.target.value)}
                                        style={{ padding: '0.1rem 0.25rem', width: '80px', border: '1px solid var(--color-border)', borderRadius: '2px' }}
                                      />
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                Object.entries(variant.attributes).map(([k, v]) => `${k}: ${v}`).join(' / ')
                              )}
                            </td>
                            <td style={{ padding: '0.5rem' }}>
                              <input type="number" step="0.01" value={variant.price} onChange={e => updateVariant(idx, 'price', e.target.value)} style={{ width: '70px', padding: '0.25rem' }} required />
                            </td>
                            <td style={{ padding: '0.5rem' }}>
                              <input type="number" step="0.01" value={variant.compareAtPrice} onChange={e => updateVariant(idx, 'compareAtPrice', e.target.value)} style={{ width: '70px', padding: '0.25rem' }} />
                            </td>
                            <td style={{ padding: '0.5rem' }}>
                              <input type="number" value={variant.stockQuantity} onChange={e => updateVariant(idx, 'stockQuantity', e.target.value)} style={{ width: '60px', padding: '0.25rem' }} required />
                            </td>
                            <td style={{ padding: '0.5rem' }}>
                              {variant.id && variant.expectedStock?.toString() !== variant.stockQuantity ? (
                                <input type="text" placeholder="Reason..." value={variant.stockReason || ''} onChange={e => updateVariant(idx, 'stockReason', e.target.value)} style={{ width: '100px', padding: '0.25rem' }} required />
                              ) : <span style={{ color: '#aaa' }}>-</span>}
                            </td>
                            <td style={{ padding: '0.5rem' }}>
                              {!variant.id && (
                                <button type="button" onClick={() => removeVariant(idx)} style={{ color: '#B91C1C', background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.75rem', padding: '0.25rem 0.5rem' }}>Remove</button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', gridColumn: '1 / -1' }}>
              <label style={{ fontWeight: 500 }}>Product Images (optional)</label>
              <input type="file" accept="image/jpeg, image/png, image/webp, image/avif" multiple onChange={handleFileChange} ref={fileInputRef} style={{ display: 'block', marginBottom: '0.5rem' }} />
              {images.length > 0 && (
                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
                  {images.map((img, idx) => (
                    <div key={img.id || img.preview} draggable onDragStart={(e) => handleDragStart(e, idx)} onDragOver={handleDragOver} onDrop={(e) => handleDrop(e, idx)} style={{ position: 'relative', width: '120px', height: '120px', border: primaryIndex === idx ? '2px solid var(--color-primary)' : '1px solid var(--color-border)', borderRadius: '4px', overflow: 'hidden', cursor: 'grab', opacity: draggedIndex === idx ? 0.5 : 1 }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.preview} alt="preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      <button type="button" onClick={() => removeImage(idx)} style={{ position: 'absolute', top: 4, right: 4, background: 'rgba(255,255,255,0.9)', color: '#B91C1C', border: '1px solid #B91C1C', borderRadius: '50%', width: '24px', height: '24px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px', fontWeight: 'bold' }}>×</button>
                      <button type="button" onClick={() => setPrimaryIndex(idx)} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, background: primaryIndex === idx ? 'var(--color-primary)' : 'rgba(0,0,0,0.6)', color: 'white', border: 'none', fontSize: '12px', padding: '4px', cursor: 'pointer' }}>
                        {primaryIndex === idx ? 'Primary Image' : 'Set Primary'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <small style={{ color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>Max 10 files, 5MB each. Formats: JPEG, PNG, WebP, AVIF. Drag to reorder.</small>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input type="checkbox" id="isActive" name="isActive" defaultChecked={editingProduct ? editingProduct.is_active : true} style={{ width: '1rem', height: '1rem' }} />
              <label htmlFor="isActive" style={{ fontWeight: 500 }}>Product is active and visible on store</label>
            </div>

            <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
              <button type="submit" className="btn btn-primary" disabled={isPending} style={{ opacity: isPending ? 0.7 : 1 }}>
                {isPending ? 'Saving...' : 'Save Product'}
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
