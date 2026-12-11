'use client';

import { useState, useTransition, useRef, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  saveProduct,
  uploadProductImageAction,
  attachProductImagesAction,
  reconcileCreatedProductAction,
  getProductImages,
  archiveProductAction,
  restoreProductAction,
  permanentlyDeleteProductAction,
} from './actions';
import { isEqualAttributes, getCanonicalAttributes } from '@/utils/attributes';
import { generateSlug } from '@/utils/slug';
import {
  MAX_PRODUCT_IMAGES,
  MAX_PRODUCT_IMAGE_BYTES,
  computeContentHashHex,
  validateAndPartitionImageSelections,
  setPrimaryManagedImage,
  moveManagedImage,
  removeManagedImage,
  runControlledImageUploads,
  reconcileImagesWithPersistedState,
  orchestrateProductSaveAndImages,
  type ExpectedProductImageSnapshotEntry,
  type HydratedSavedProductState,
  type ImageUploadStatus,
  type PersistedProductImageRecord,
} from '@/lib/product-images';

export type DeletionEligibility = {
  eligible: boolean;
  reasons: string[];
  has_stock?: boolean;
  has_inventory_movements?: boolean;
  has_inventory_reservations?: boolean;
  has_order_history?: boolean;
};

export type Category = {
  id: string;
  title: string;
};

export type Variant = {
  id: string;
  sku: string;
  price: number;
  compare_at_price: number | null;
  mrp: number | null;
  hsn_code: string | null;
  gst_rate: number | null;
  cost_price: number | null;
  stock_quantity: number;
  is_default: boolean;
  is_active: boolean;
  attributes: Record<string, string>;
  weight_g?: number | null;
  length_cm?: number | null;
  width_cm?: number | null;
  height_cm?: number | null;
  is_fragile: boolean;
  moq: number;
  quantity_increment: number;
  unit_of_sale: string;
  pieces_per_unit: number;
  price_tiers: { minQuantity: number; unitPrice: number }[];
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
  mrp: number | null;
  hsn_code: string | null;
  gst_rate: number | null;
  cost_price: number | null;
  stock_quantity: number;
  is_active: boolean;
  archived_at: string | null;
  deletionEligibility?: DeletionEligibility;
  category_id: string | null;
  categories: Category | null;
  variants: Variant[];
  featuredImage?: string | null;
  brand?: string | null;
  material?: string | null;
  country_of_origin?: string | null;
  manufacturer_info?: string | null;
};

type ImageState = {
  clientId: string;
  isExisting: boolean;
  file?: File;
  fileName: string;
  preview: string;
  id?: string;
  path?: string;
  uploadStatus: ImageUploadStatus;
  errorMessage?: string;
  selectionKey?: string;
  contentHash?: string;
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
  mrp: string;
  hsnCode: string;
  gstRate: string;
  costPrice: string;
  stockQuantity: string;
  isActive: boolean;
  isDefault: boolean;
  expectedStock?: number;
  stockReason?: string;
  weight_g: string;
  length_cm: string;
  width_cm: string;
  height_cm: string;
  isFragile: boolean;
  moq: string;
  quantityIncrement: string;
  unitOfSale: string;
  piecesPerUnit: string;
  priceTiers: { minQuantity: string; unitPrice: string }[];
  _tempId?: string;
  showCalc?: boolean;
  calcPrice?: string;
};

const isValidPositiveInt = (val: string) => /^[1-9]\d*$/.test(val);
const isValidNonNegativeInt = (val: string) => /^(0|[1-9]\d*)$/.test(val);
const isValidPositiveFloat = (val: string) => {
  const num = Number(val);
  return Number.isFinite(num) && num > 0;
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

  // Type
  const [productType, setProductType] = useState<'simple' | 'variable'>('simple');

  // Product Fields
  const [brand, setBrand] = useState('');
  const [material, setMaterial] = useState('');
  const [countryOfOrigin, setCountryOfOrigin] = useState('');
  const [manufacturerInfo, setManufacturerInfo] = useState('');

  // Simple Product Fields
  const [priceInput, setPriceInput] = useState('');
  const [showCalc, setShowCalc] = useState(false);
  const [calcPrice, setCalcPrice] = useState('');
  const [compareAtPriceInput, setCompareAtPriceInput] = useState('');
  const [mrpInput, setMrpInput] = useState('');
  const [hsnCodeInput, setHsnCodeInput] = useState('');
  const [gstRateInput, setGstRateInput] = useState('');
  const [costPriceInput, setCostPriceInput] = useState('');
  const [stockQuantityInput, setStockQuantityInput] = useState('0');
  const [stockReason, setStockReason] = useState('');

  // Simple Product Shipping Fields
  const [weightInput, setWeightInput] = useState('');
  const [lengthInput, setLengthInput] = useState('');
  const [widthInput, setWidthInput] = useState('');
  const [heightInput, setHeightInput] = useState('');
  const [isFragileInput, setIsFragileInput] = useState(false);

  // Wholesale Fields
  const [moqInput, setMoqInput] = useState('1');
  const [quantityIncrementInput, setQuantityIncrementInput] = useState('1');
  const [unitOfSaleInput, setUnitOfSaleInput] = useState('piece');
  const [piecesPerUnitInput, setPiecesPerUnitInput] = useState('1');
  const [priceTiersInput, setPriceTiersInput] = useState<{minQuantity: string, unitPrice: string}[]>([]);

  // Variable Fields
  const [attributes, setAttributes] = useState<{name: string, values: string[]}[]>([]);
  const [variants, setVariants] = useState<VariantState[]>([]);
  const [expandedVariantIds, setExpandedVariantIds] = useState<Set<string>>(new Set());

  const toggleVariantExpand = (id: string) => {
    setExpandedVariantIds(prev => {
      const newSet = new Set(prev);
      if (newSet.has(id)) newSet.delete(id);
      else newSet.add(id);
      return newSet;
    });
  };

  const toggleAllVariants = () => {
    if (expandedVariantIds.size === variants.length) {
      setExpandedVariantIds(new Set());
    } else {
      setExpandedVariantIds(new Set(variants.map(v => v.id || v._tempId!)));
    }
  };

  // Images & Atomic Recovery State
  const [images, setImages] = useState<ImageState[]>([]);
  const [deletedImageIds, setDeletedImageIds] = useState<string[]>([]);
  const [expectedImageSnapshot, setExpectedImageSnapshot] = useState<ExpectedProductImageSnapshotEntry[]>([]);
  const [imageOnlyRecovery, setImageOnlyRecovery] = useState<{
    stage: string;
    message: string;
    isStaleEdit?: boolean;
  } | null>(null);
  const [ambiguousCreate, setAmbiguousCreate] = useState<{
    requestId: string;
    startedAtIso: string;
    excludedProductIds: string[];
    name: string;
    baseSlug: string;
    productType: 'simple' | 'variable';
    categoryId: string | null;
    brand: string | null;
    material: string | null;
    price: number | null;
    variantCount: number;
    message: string;
  } | null>(null);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [isDragOverDropzone, setIsDragOverDropzone] = useState(false);
  const [imageValidationErrors, setImageValidationErrors] = useState<string[]>([]);
  const [isUploadingImages, setIsUploadingImages] = useState(false);
  const [isSubmittingSave, setIsSubmittingSave] = useState(false);

  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const createdObjectUrlsRef = useRef<Set<string>>(new Set());
  const createAttemptRef = useRef<{
    requestId: string;
    startedAtIso: string;
    excludedProductIds: string[];
  } | null>(null);
  const isSubmittingRef = useRef(false);
  const [isPending, startTransition] = useTransition();
  const [mutatingProductId, setMutatingProductId] = useState<string | null>(null);
  const [listFeedback, setListFeedback] = useState<{ type: 'success' | 'warning' | 'error'; message: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{ mode: 'archive' | 'delete'; product: Product } | null>(null);

  const isMutating = isPending || mutatingProductId !== null;
  const isSaveBusy = isPending || isUploadingImages || isSubmittingSave;

  const trackObjectUrl = (url: string) => {
    createdObjectUrlsRef.current.add(url);
    return url;
  };

  const revokeObjectUrl = (url: string) => {
    if (createdObjectUrlsRef.current.has(url)) {
      URL.revokeObjectURL(url);
      createdObjectUrlsRef.current.delete(url);
    }
  };

  const revokeAllObjectUrls = () => {
    createdObjectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    createdObjectUrlsRef.current.clear();
  };

  const toExistingImageState = (record: PersistedProductImageRecord): ImageState => ({
    clientId: record.id,
    isExisting: true,
    fileName: record.path.split('/').pop() || 'Saved image',
    preview: record.signedUrl,
    id: record.id,
    path: record.path,
    uploadStatus: 'existing',
  });

  const applyHydratedProductState = (hydrated: HydratedSavedProductState) => {
    setSlug(hydrated.slug);
    const persistedDefault =
      hydrated.variants.find((v) => v.is_default) ||
      hydrated.variants.find((v) => v.id === hydrated.variantId) ||
      hydrated.variants[0];

    if (productType === 'simple') {
      const persistedStock =
        persistedDefault?.stock_quantity ?? (parseInt(stockQuantityInput, 10) || 0);
      setStockQuantityInput(persistedStock.toString());
      setStockReason('');
    } else if (hydrated.variants.length > 0) {
      const remainingDb = [...hydrated.variants];
      setVariants((prev) =>
        prev.map((v) => {
          const idxById = v.id ? remainingDb.findIndex((dbV) => dbV.id === v.id) : -1;
          const idx =
            idxById >= 0
              ? idxById
              : remainingDb.findIndex((dbV) => isEqualAttributes(dbV.attributes, v.attributes));
          if (idx < 0) return v;
          const [matched] = remainingDb.splice(idx, 1);
          return {
            ...v,
            id: matched.id,
            _tempId: matched.id,
            sku: matched.sku,
            stockQuantity: matched.stock_quantity.toString(),
            expectedStock: matched.stock_quantity,
            stockReason: '',
          };
        })
      );
    }

    setEditingProduct((prev) => ({
      ...(prev || ({} as Product)),
      id: hydrated.productId,
      product_type: productType,
      variantId: hydrated.variantId,
      name: name || prev?.name || '',
      slug: hydrated.slug,
      sku: hydrated.sku || prev?.sku || '',
      price:
        productType === 'simple'
          ? parseFloat(priceInput) || prev?.price || 0
          : prev?.price || 0,
      stock_quantity:
        persistedDefault?.stock_quantity ??
        (productType === 'simple' ? parseInt(stockQuantityInput, 10) || 0 : prev?.stock_quantity || 0),
      variants:
        prev?.variants && prev.variants.length > 0
          ? prev.variants
          : hydrated.variants.map((v) => ({
              id: v.id,
              sku: v.sku,
              price: parseFloat(priceInput) || 0,
              compare_at_price: null,
              mrp: null,
              hsn_code: null,
              gst_rate: null,
              cost_price: null,
              stock_quantity: v.stock_quantity,
              is_default: v.is_default,
              is_active: v.is_active,
              attributes: v.attributes,
              is_fragile: false,
              moq: 1,
              quantity_increment: 1,
              unit_of_sale: 'piece',
              pieces_per_unit: 1,
              price_tiers: [],
            })),
    }));
    setView('edit');
  };

  useEffect(() => {
    const trackedUrls = createdObjectUrlsRef.current;
    return () => {
      trackedUrls.forEach((url) => URL.revokeObjectURL(url));
      trackedUrls.clear();
    };
  }, []);

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newName = e.target.value;
    setName(newName);
    setSlug(generateSlug(newName));
  };

  const handleArchiveConfirm = () => {
    if (!confirmDialog || confirmDialog.mode !== 'archive' || isMutating) return;
    const target = confirmDialog.product;
    setMutatingProductId(target.id);
    setListFeedback(null);
    startTransition(async () => {
      try {
        const res = await archiveProductAction(target.id);
        if (res?.error) {
          setListFeedback({ type: 'error', message: res.error });
        } else {
          setListFeedback({ type: 'success', message: `"${target.name}" was archived. All SKUs, stock, history, and images were preserved.` });
          router.refresh();
        }
      } finally {
        setMutatingProductId(null);
        setConfirmDialog(null);
      }
    });
  };

  const handleRestore = (target: Product) => {
    if (isMutating) return;
    setMutatingProductId(target.id);
    setListFeedback(null);
    startTransition(async () => {
      try {
        const res = await restoreProductAction(target.id);
        if (res?.error) {
          setListFeedback({ type: 'error', message: res.error });
        } else {
          setListFeedback({ type: 'success', message: `"${target.name}" was restored as Draft (inactive). Review and activate it when ready.` });
          router.refresh();
        }
      } finally {
        setMutatingProductId(null);
      }
    });
  };

  const handlePermanentDeleteConfirm = () => {
    if (!confirmDialog || confirmDialog.mode !== 'delete' || isMutating) return;
    const target = confirmDialog.product;
    setMutatingProductId(target.id);
    setListFeedback(null);
    startTransition(async () => {
      try {
        const res = await permanentlyDeleteProductAction(target.id);
        if (res?.error) {
          setListFeedback({ type: 'error', message: res.error });
        } else if (res?.warning) {
          setListFeedback({ type: 'warning', message: res.warning });
          router.refresh();
        } else {
          setListFeedback({ type: 'success', message: `"${target.name}" was permanently deleted.` });
          router.refresh();
        }
      } finally {
        setMutatingProductId(null);
        setConfirmDialog(null);
      }
    });
  };

  const filteredProducts = initialProducts.filter(p => {
    const matchesSearch = !searchTerm || (
      p.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.sku.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.variants?.some(v => v.sku.toLowerCase().includes(searchTerm.toLowerCase()))
    );
    const matchesCat = !filterCategory || p.category_id === filterCategory;
    const matchesType = !filterType || p.product_type === filterType;
    const isArchived = Boolean(p.archived_at);
    const matchesStatus =
      filterStatus === 'archived'
        ? isArchived
        : !isArchived && (!filterStatus || (filterStatus === 'active' ? p.is_active : !p.is_active));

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
    revokeAllObjectUrls();
    setImages([]);
    setDeletedImageIds([]);
    setExpectedImageSnapshot([]);
    setImageOnlyRecovery(null);
    setAmbiguousCreate(null);
    createAttemptRef.current = null;
    setImageValidationErrors([]);
    setEditingProduct(product);
    setName(product.name);
    setSlug(product.slug);
    setProductType(product.product_type);

    setBrand(product.brand || '');
    setMaterial(product.material || '');
    setCountryOfOrigin(product.country_of_origin || '');
    setManufacturerInfo(product.manufacturer_info || '');

    if (product.product_type === 'simple') {
      setPriceInput(product.price.toString());
      setCompareAtPriceInput(product.compare_at_price?.toString() ?? '');
    setMrpInput(product.mrp?.toString() ?? '');
    setHsnCodeInput(product.hsn_code ?? '');
    setGstRateInput(product.gst_rate?.toString() ?? '');
    setCostPriceInput(product.cost_price?.toString() ?? '');
      setStockQuantityInput(product.stock_quantity.toString());
      setStockReason('');

      const defaultVar = product.variants?.find(v => v.is_default);
      setWeightInput(defaultVar?.weight_g != null ? defaultVar.weight_g.toString() : '');
      setLengthInput(defaultVar?.length_cm != null ? defaultVar.length_cm.toString() : '');
      setWidthInput(defaultVar?.width_cm != null ? defaultVar.width_cm.toString() : '');
      setHeightInput(defaultVar?.height_cm != null ? defaultVar.height_cm.toString() : '');
      setIsFragileInput(defaultVar?.is_fragile || false);

      setMoqInput(defaultVar?.moq != null ? defaultVar.moq.toString() : '1');
      setQuantityIncrementInput(defaultVar?.quantity_increment != null ? defaultVar.quantity_increment.toString() : '1');
      setUnitOfSaleInput(defaultVar?.unit_of_sale || 'piece');
      setPiecesPerUnitInput(defaultVar?.pieces_per_unit != null ? defaultVar.pieces_per_unit.toString() : '1');
      setPriceTiersInput(defaultVar?.price_tiers?.map(t => ({ minQuantity: t.minQuantity.toString(), unitPrice: t.unitPrice.toString() })) || []);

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
        _tempId: v.id,
        sku: v.sku,
        attributes: v.attributes,
        price: v.price.toString(),
        compareAtPrice: v.compare_at_price?.toString() ?? '',
        mrp: v.mrp?.toString() ?? '',
        hsnCode: v.hsn_code ?? '',
        gstRate: v.gst_rate?.toString() ?? '',
        costPrice: v.cost_price?.toString() ?? '',
        stockQuantity: v.stock_quantity.toString(),
        isActive: v.is_active,
        isDefault: v.is_default,
        expectedStock: v.stock_quantity,
        stockReason: '',
        weight_g: v.weight_g != null ? v.weight_g.toString() : '',
        length_cm: v.length_cm != null ? v.length_cm.toString() : '',
        width_cm: v.width_cm != null ? v.width_cm.toString() : '',
        height_cm: v.height_cm != null ? v.height_cm.toString() : '',
        isFragile: v.is_fragile || false,
        moq: v.moq != null ? v.moq.toString() : '1',
        quantityIncrement: v.quantity_increment != null ? v.quantity_increment.toString() : '1',
        unitOfSale: v.unit_of_sale || 'piece',
        piecesPerUnit: v.pieces_per_unit != null ? v.pieces_per_unit.toString() : '1',
        priceTiers: v.price_tiers?.map(t => ({ minQuantity: t.minQuantity.toString(), unitPrice: t.unitPrice.toString() })) || []
      })));
    }

    setFormError('');
    setView('edit');

    const res = await getProductImages(product.id);
    if (res.images && res.images.length > 0) {
      setImages(res.images.map(toExistingImageState));
      setExpectedImageSnapshot(res.expectedImages);
    }
  };

  const handleAdd = () => {
    revokeAllObjectUrls();
    setImages([]);
    setDeletedImageIds([]);
    setExpectedImageSnapshot([]);
    setImageOnlyRecovery(null);
    setAmbiguousCreate(null);
    createAttemptRef.current = null;
    setImageValidationErrors([]);
    setEditingProduct(null);
    setName('');
    setSlug('');
    setProductType('simple');

    setBrand('');
    setMaterial('');
    setCountryOfOrigin('');
    setManufacturerInfo('');

    setPriceInput('');
    setCompareAtPriceInput('');
    setMrpInput('');
    setHsnCodeInput('');
    setGstRateInput('');
    setCostPriceInput('');
    setStockQuantityInput('0');
    setStockReason('');

    setWeightInput('');
    setLengthInput('');
    setWidthInput('');
    setHeightInput('');
    setIsFragileInput(false);

    setAttributes([]);
    setVariants([]);
    setFormError('');
    setView('add');
  };

  const handleCancel = () => {
    if (isSaveBusy) return;
    revokeAllObjectUrls();
    setImages([]);
    setDeletedImageIds([]);
    setExpectedImageSnapshot([]);
    setImageOnlyRecovery(null);
    setAmbiguousCreate(null);
    createAttemptRef.current = null;
    setImageValidationErrors([]);
    setView('list');
    setEditingProduct(null);
    setFormError('');
    setName('');
    setSlug('');
    setProductType('simple');

    setBrand('');
    setMaterial('');
    setCountryOfOrigin('');
    setManufacturerInfo('');

    setPriceInput('');
    setCompareAtPriceInput('');
    setMrpInput('');
    setHsnCodeInput('');
    setGstRateInput('');
    setCostPriceInput('');
    setStockQuantityInput('0');
    setStockReason('');

    setWeightInput('');
    setLengthInput('');
    setWidthInput('');
    setHeightInput('');
    setIsFragileInput(false);

    setAttributes([]);
    setVariants([]);
  };

  const processSelectedFiles = async (fileList: FileList | File[]) => {
    const rawFiles = Array.from(fileList);
    if (rawFiles.length === 0) return;

    const candidates = await Promise.all(
      rawFiles.map(async (file) => {
        const headerBytes =
          file.size > 0
            ? new Uint8Array(await file.slice(0, 16).arrayBuffer())
            : new Uint8Array(0);
        const contentHash =
          file.size > 0 && file.size <= MAX_PRODUCT_IMAGE_BYTES
            ? await computeContentHashHex(new Uint8Array(await file.arrayBuffer()))
            : undefined;
        return {
          name: file.name,
          size: file.size,
          lastModified: file.lastModified,
          reportedMimeType: file.type,
          headerBytes,
          contentHash,
          payload: file,
        };
      })
    );

    const { accepted, errors } = validateAndPartitionImageSelections({
      existingCount: images.length,
      existingSelectionKeys: images.map((img) => img.selectionKey).filter(Boolean) as string[],
      existingContentHashes: images.map((img) => img.contentHash).filter(Boolean) as string[],
      candidates,
      maxImages: MAX_PRODUCT_IMAGES,
    });

    setImageValidationErrors(errors);

    if (accepted.length > 0) {
      const nextItems: ImageState[] = accepted.map((entry) => ({
        clientId:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `new-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        isExisting: false,
        file: entry.payload,
        fileName: entry.name,
        preview: trackObjectUrl(URL.createObjectURL(entry.payload)),
        uploadStatus: 'pending',
        selectionKey: entry.selectionKey,
        contentHash: entry.contentHash,
      }));
      setImages((prev) => [...prev, ...nextItems]);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (selected.length > 0) {
      await processSelectedFiles(selected);
    }
  };

  const handleDropzoneDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (draggedIndex !== null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!isDragOverDropzone) setIsDragOverDropzone(true);
  };

  const handleDropzoneDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (draggedIndex !== null) return;
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDragOverDropzone(false);
  };

  const handleDropzoneDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    setIsDragOverDropzone(false);
    if (draggedIndex !== null) return;
    e.preventDefault();
    if (isSaveBusy) return;
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      await processSelectedFiles(files);
    }
  };

  const removeImage = (index: number) => {
    if (isSaveBusy) return;
    const target = images[index];
    if (!target) return;
    if (target.isExisting && target.id) {
      setDeletedImageIds((deleted) =>
        deleted.includes(target.id!) ? deleted : [...deleted, target.id!]
      );
    } else {
      revokeObjectUrl(target.preview);
    }
    setImages((prev) => removeManagedImage(prev, index).items);
  };

  const setPrimaryImageAt = (index: number) => {
    if (isSaveBusy) return;
    setImages((prev) => setPrimaryManagedImage(prev, index));
  };

  const moveImageBy = (index: number, delta: -1 | 1) => {
    if (isSaveBusy) return;
    setImages((prev) => moveManagedImage(prev, index, index + delta));
  };

  const handleDragStart = (e: React.DragEvent, index: number) => {
    if (isSaveBusy) return;
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
  };
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };
  const handleDrop = (e: React.DragEvent, dropIndex: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === dropIndex || isSaveBusy) {
      setDraggedIndex(null);
      return;
    }
    setImages((prev) => moveManagedImage(prev, draggedIndex, dropIndex));
    setDraggedIndex(null);
  };

  const uploadSingleManagedItem = async (
    item: ImageState,
    productId: string
  ): Promise<{ success: true; path: string } | { success?: false; error: string }> => {
    if (!item.file) {
      return { error: `Missing file reference for "${item.fileName}". Remove and re-select it.` };
    }
    const fd = new FormData();
    fd.append('file', item.file);
    fd.append('productId', productId);
    return await uploadProductImageAction(fd);
  };

  const handleRetryFailedUploads = async () => {
    if (isSaveBusy) return;
    if (!editingProduct?.id) {
      setFormError('Save the product details first so images upload directly under its product ID.');
      return;
    }
    setFormError('');
    setIsUploadingImages(true);
    try {
      const result = await runControlledImageUploads({
        items: images,
        maxConcurrency: 2,
        uploadItem: (item) => uploadSingleManagedItem(item, editingProduct.id),
        onItemStateChange: (clientId, patch) => {
          setImages((prev) =>
            prev.map((img) =>
              img.clientId === clientId
                ? {
                    ...img,
                    uploadStatus: patch.uploadStatus,
                    path: patch.path ?? img.path,
                    errorMessage: patch.errorMessage,
                  }
                : img
            )
          );
        },
      });
      if (!result.allSucceeded) {
        setFormError('Some images still failed to upload. You can retry again or remove the failed image(s).');
      }
    } finally {
      setIsUploadingImages(false);
    }
  };

  const handleReloadLatestImages = async () => {
    if (isSaveBusy || !editingProduct?.id) return;
    setIsSubmittingSave(true);
    setFormError('');
    try {
      const reloaded = await getProductImages(editingProduct.id);
      if (reloaded.error || !reloaded.images) {
        setFormError(reloaded.error || 'Could not reload latest saved images.');
        return;
      }
      const reconciled = reconcileImagesWithPersistedState({
        desiredImages: images,
        deletedIds: deletedImageIds,
        persistedImages: reloaded.images,
        fromPersistedRecord: toExistingImageState,
      });
      setImages(reconciled.reconciledImages);
      setDeletedImageIds(reconciled.nextDeletedIds);
      setExpectedImageSnapshot(reconciled.nextExpectedSnapshot);
      setImageOnlyRecovery((prev) =>
        prev
          ? {
              ...prev,
              isStaleEdit: false,
              message:
                'Reloaded the latest saved images. Review the updated gallery and click Retry Image Save Only.',
            }
          : null
      );
    } finally {
      setIsSubmittingSave(false);
    }
  };

  const handleVerifyAmbiguousCreate = async () => {
    if (isSaveBusy || !ambiguousCreate) return;
    setIsSubmittingSave(true);
    setFormError('');
    try {
      const res = await reconcileCreatedProductAction({
        creationRequestId: ambiguousCreate.requestId,
        name: ambiguousCreate.name,
        baseSlug: ambiguousCreate.baseSlug,
        productType: ambiguousCreate.productType,
        categoryId: ambiguousCreate.categoryId,
        brand: ambiguousCreate.brand,
        material: ambiguousCreate.material,
        price: ambiguousCreate.price,
        variantCount: ambiguousCreate.variantCount,
        excludedProductIds: ambiguousCreate.excludedProductIds,
        attemptStartedAtIso: ambiguousCreate.startedAtIso,
      });
      if ('error' in res && res.error && (!('status' in res) || res.status !== 'definitely_not_created')) {
        setFormError(res.error);
        return;
      }
      if ('status' in res && res.status === 'found' && res.productId) {
        const hydrated: HydratedSavedProductState = {
          productId: res.productId,
          variantId: res.variantId || '',
          slug: res.slug || ambiguousCreate.baseSlug,
          sku: res.sku || '',
          variants: res.variants || [],
        };
        applyHydratedProductState(hydrated);
        const persistedImages = (res.images || []) as PersistedProductImageRecord[];
        const reconciled = reconcileImagesWithPersistedState({
          desiredImages: images,
          deletedIds: deletedImageIds,
          persistedImages,
          fromPersistedRecord: toExistingImageState,
        });
        setImages(reconciled.reconciledImages);
        setDeletedImageIds(reconciled.nextDeletedIds);
        setExpectedImageSnapshot(res.expectedImages || reconciled.nextExpectedSnapshot);
        createAttemptRef.current = null;
        setAmbiguousCreate(null);
        setImageOnlyRecovery({
          stage: 'attach_failed',
          message: `Verified that "${ambiguousCreate.name}" (${hydrated.sku}) was saved. Retry Image Save Only to upload and attach any remaining images without creating a duplicate product.`,
        });
        return;
      }
      if ('status' in res && res.status === 'definitely_not_created') {
        createAttemptRef.current = null;
        setAmbiguousCreate(null);
        setFormError(
          res.message ||
            'Verified: no product was saved on the server. You can safely submit again.'
        );
        return;
      }
      const lockedMessage =
        ('message' in res && res.message) ||
        'Creation outcome remains uncertain while an earlier request may still be in flight. Creation remains locked — wait a moment and click Verify Saved Product again, or return to the Products List.';
      setAmbiguousCreate((prev) => (prev ? { ...prev, message: lockedMessage } : prev));
      setFormError(lockedMessage);
    } finally {
      setIsSubmittingSave(false);
    }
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
          _tempId: Math.random().toString(36).substring(7),
          sku: 'Auto-generated',
          attributes: combo,
          price: priceInput || '0',
          compareAtPrice: compareAtPriceInput || '',
      mrp: mrpInput || '',
      hsnCode: hsnCodeInput || '',
      gstRate: gstRateInput || '',
      costPrice: costPriceInput || '',
          stockQuantity: '0',
          isActive: true,
          isDefault: false,
          expectedStock: undefined,
          stockReason: '',
          weight_g: weightInput,
          length_cm: lengthInput,
          width_cm: widthInput,
          height_cm: heightInput,
          isFragile: isFragileInput,
          moq: moqInput,
          quantityIncrement: quantityIncrementInput,
          unitOfSale: unitOfSaleInput,
          piecesPerUnit: piecesPerUnitInput,
          priceTiers: [...priceTiersInput]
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
      _tempId: Math.random().toString(36).substring(7),
      sku: 'Auto-generated',
      attributes: initialAttrs,
      price: priceInput || '0',
      compareAtPrice: compareAtPriceInput || '',
      mrp: mrpInput || '',
      hsnCode: hsnCodeInput || '',
      gstRate: gstRateInput || '',
      costPrice: costPriceInput || '',
      stockQuantity: '0',
      isActive: true,
      isDefault: newVars.length === 0,
      expectedStock: undefined,
      stockReason: '',
      weight_g: weightInput,
      length_cm: lengthInput,
      width_cm: widthInput,
      height_cm: heightInput,
      isFragile: isFragileInput,
      moq: moqInput,
      quantityIncrement: quantityIncrementInput,
      unitOfSale: unitOfSaleInput,
      piecesPerUnit: piecesPerUnitInput,
      priceTiers: [...priceTiersInput]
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
      v.mrp = mrpInput || '';
      v.hsnCode = hsnCodeInput || '';
      v.gstRate = gstRateInput || '';
      v.costPrice = costPriceInput || '';
      v.weight_g = weightInput;
      v.length_cm = lengthInput;
      v.width_cm = widthInput;
      v.height_cm = heightInput;
      v.isFragile = isFragileInput;
      v.moq = moqInput;
      v.quantityIncrement = quantityIncrementInput;
      v.unitOfSale = unitOfSaleInput;
      v.piecesPerUnit = piecesPerUnitInput;
      v.priceTiers = [...priceTiersInput];
    }
  });
  if (targetIndex >= 0) {
    newVars[targetIndex].id = editingProduct.variantId;
    newVars[targetIndex].sku = editingProduct.sku;
    newVars[targetIndex].price = editingProduct.price.toString();
    newVars[targetIndex].compareAtPrice = editingProduct.compare_at_price?.toString() ?? '';
      newVars[targetIndex].mrp = editingProduct.mrp?.toString() ?? '';
      newVars[targetIndex].hsnCode = editingProduct.hsn_code ?? '';
      newVars[targetIndex].gstRate = editingProduct.gst_rate?.toString() ?? '';
      newVars[targetIndex].costPrice = editingProduct.cost_price?.toString() ?? '';
    newVars[targetIndex].stockQuantity = editingProduct.stock_quantity.toString();
    newVars[targetIndex].expectedStock = editingProduct.stock_quantity;
    newVars[targetIndex].stockReason = '';
    const defaultVar = editingProduct.variants?.find(v => v.id === editingProduct.variantId);
    newVars[targetIndex].weight_g = defaultVar?.weight_g != null ? defaultVar.weight_g.toString() : '';
    newVars[targetIndex].length_cm = defaultVar?.length_cm != null ? defaultVar.length_cm.toString() : '';
    newVars[targetIndex].width_cm = defaultVar?.width_cm != null ? defaultVar.width_cm.toString() : '';
    newVars[targetIndex].height_cm = defaultVar?.height_cm != null ? defaultVar.height_cm.toString() : '';
    newVars[targetIndex].isFragile = defaultVar?.is_fragile || false;
    newVars[targetIndex].moq = defaultVar?.moq != null ? defaultVar.moq.toString() : '1';
    newVars[targetIndex].quantityIncrement = defaultVar?.quantity_increment != null ? defaultVar.quantity_increment.toString() : '1';
    newVars[targetIndex].unitOfSale = defaultVar?.unit_of_sale || 'piece';
    newVars[targetIndex].piecesPerUnit = defaultVar?.pieces_per_unit != null ? defaultVar.pieces_per_unit.toString() : '1';
    newVars[targetIndex].priceTiers = defaultVar?.price_tiers?.map(t => ({ minQuantity: t.minQuantity.toString(), unitPrice: t.unitPrice.toString() })) || [];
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

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSaveBusy) return;
    if (ambiguousCreate) {
      setFormError(ambiguousCreate.message);
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmittingSave(true);
    setFormError('');

    const formData = new FormData(e.currentTarget);

    try {
      const existingHydrated: HydratedSavedProductState | null = editingProduct?.id
        ? {
            productId: editingProduct.id,
            variantId: editingProduct.variantId || '',
            slug: editingProduct.slug || slug,
            sku: editingProduct.sku || '',
            variants: (editingProduct.variants || []).map((v) => ({
              id: v.id,
              sku: v.sku,
              attributes: v.attributes,
              stock_quantity: v.stock_quantity,
              is_default: v.is_default,
              is_active: v.is_active,
            })),
          }
        : null;

      const isImageRetryMode = Boolean(imageOnlyRecovery && existingHydrated);

      if (!isImageRetryMode) {
        if (!name.trim()) {
          setFormError('Product name is required.');
          return;
        }
        if (images.length > MAX_PRODUCT_IMAGES) {
          setFormError(`A product can have at most ${MAX_PRODUCT_IMAGES} images.`);
          return;
        }

        formData.append('productType', productType);
        formData.append('skipImageSync', 'true');
        formData.append('brand', brand);
        formData.append('material', material);
        formData.append('countryOfOrigin', countryOfOrigin);
        formData.append('manufacturerInfo', manufacturerInfo);

        if (productType === 'simple') {
          if (!isValidPositiveFloat(priceInput) || !isValidNonNegativeInt(stockQuantityInput) || !isValidPositiveInt(moqInput) || !isValidPositiveInt(quantityIncrementInput) || !isValidPositiveInt(piecesPerUnitInput)) {
            setFormError('Please ensure all required numeric fields contain valid numbers.');
            return;
          }
          if (editingProduct?.id && editingProduct.stock_quantity.toString() !== stockQuantityInput && !stockReason.trim()) {
            setFormError('A reason for stock adjustment is required when stock quantity changes.');
            return;
          }
          formData.append('price', priceInput);
          formData.append('compareAtPrice', compareAtPriceInput);
          formData.append('mrp', mrpInput);
          formData.append('hsnCode', hsnCodeInput);
          formData.append('gstRate', gstRateInput);
          formData.append('costPrice', costPriceInput);
          formData.append('stockQuantity', stockQuantityInput);
          if (stockReason) formData.append('stockReason', stockReason);
          formData.append('weight_g', weightInput);
          formData.append('length_cm', lengthInput);
          formData.append('width_cm', widthInput);
          formData.append('height_cm', heightInput);
          if (isFragileInput) formData.append('isFragile', 'on');
          formData.append('moq', moqInput);
          formData.append('quantityIncrement', quantityIncrementInput);
          formData.append('unitOfSale', unitOfSaleInput);
          formData.append('piecesPerUnit', piecesPerUnitInput);
          formData.append('priceTiers', JSON.stringify(priceTiersInput));
        } else {
          if (variants.length === 0) {
            setFormError('At least one variant must be defined for a variable product.');
            return;
          }
          if (variants.filter((v) => v.isDefault).length !== 1) {
            setFormError('Exactly one variant must be selected as default.');
            return;
          }
          if (editingProduct && editingProduct.product_type === 'simple') {
            const hasMapped = variants.some(v => v.id === editingProduct.variantId);
            if (!hasMapped) {
              setFormError("Map the original variant to a combination before converting to variable.");
              return;
            }
          }

          for (const v of variants) {
            if (!isValidPositiveFloat(v.price) || !isValidNonNegativeInt(v.stockQuantity) || !isValidPositiveInt(v.moq) || !isValidPositiveInt(v.quantityIncrement) || !isValidPositiveInt(v.piecesPerUnit)) {
              setFormError('Please ensure all required numeric fields contain valid numbers across all variants.');
              return;
            }
            if (v.id && v.expectedStock !== undefined && v.expectedStock.toString() !== v.stockQuantity && !(v.stockReason || '').trim()) {
              setFormError('A stock adjustment reason is required for modified variant stock.');
              return;
            }
          }
          const seen = new Set();
          const invalidIds = new Set<string>();
          for (const v of variants) {
            if (v.isActive) {
              const key = getCanonicalAttributes(v.attributes);
              if (key === null) {
                invalidIds.add(v.id || v._tempId!);
                setFormError('Variant attributes cannot be blank or contain duplicate normalized names.');
              } else if (seen.has(key)) {
                invalidIds.add(v.id || v._tempId!);
                setFormError('Duplicate active variant combinations are not allowed.');
              } else {
                seen.add(key);
              }
            }
          }

          if (invalidIds.size > 0) {
            setExpandedVariantIds(prev => new Set([...prev, ...invalidIds]));
            return;
          }
          formData.append('variants', JSON.stringify(variants.map(v => ({
            ...v,
            target_stock: v.stockQuantity ? parseInt(v.stockQuantity, 10) : 0,
            expected_stock: v.expectedStock,
            stock_reason: v.stockReason,
            compare_at_price: v.compareAtPrice ? parseFloat(v.compareAtPrice) : null,
            mrp: v.mrp ? parseFloat(v.mrp) : null,
            hsn_code: v.hsnCode ? v.hsnCode : null,
            gst_rate: v.gstRate ? parseFloat(v.gstRate) : null,
            cost_price: v.costPrice ? parseFloat(v.costPrice) : null,
            price: parseFloat(v.price),
            is_default: v.isDefault,
            is_active: v.isActive,
            weight_g: v.weight_g ? parseFloat(v.weight_g) : null,
            length_cm: v.length_cm ? parseFloat(v.length_cm) : null,
            width_cm: v.width_cm ? parseFloat(v.width_cm) : null,
            height_cm: v.height_cm ? parseFloat(v.height_cm) : null,
            is_fragile: v.isFragile,
            moq: v.moq ? parseInt(v.moq, 10) : 1,
            quantity_increment: v.quantityIncrement ? parseInt(v.quantityIncrement, 10) : 1,
            unit_of_sale: v.unitOfSale || 'piece',
            pieces_per_unit: v.piecesPerUnit ? parseInt(v.piecesPerUnit, 10) : 1,
            price_tiers: v.priceTiers.map(t => ({
              min_quantity: parseInt(t.minQuantity, 10),
              unit_price: parseFloat(t.unitPrice)
            }))
          }))));
        }
      }

      const createAttempt =
        !isImageRetryMode && !existingHydrated
          ? (createAttemptRef.current ?? {
              requestId: crypto.randomUUID(),
              startedAtIso: new Date().toISOString(),
              excludedProductIds: initialProducts.map((p) => p.id),
            })
          : null;

      if (createAttempt) {
        createAttemptRef.current = createAttempt;
        formData.append('creationRequestId', createAttempt.requestId);
      }

      const submittedCategoryId = ((formData.get('categoryId') as string | null) || '').trim() || null;

      const flowResult = await orchestrateProductSaveAndImages({
        existingProduct: existingHydrated,
        isImageOnlyRetry: isImageRetryMode,
        altText: name,
        oldSlug: editingProduct?.slug || null,
        images,
        deletedIds: deletedImageIds,
        expectedSnapshot: expectedImageSnapshot,
        saveProductMetadata: async () => {
          const res = await saveProduct(formData);
          if ('error' in res && res.error) {
            return {
              success: false,
              error: res.error,
              isAmbiguousCreate: 'isAmbiguousCreate' in res ? Boolean(res.isAmbiguousCreate) : false,
            };
          }
          return {
            success: true,
            productId: res.productId || '',
            variantId: res.variantId || '',
            slug: res.slug || slug,
            sku: res.sku || '',
            variants: res.variants || [],
          };
        },
        uploadImage: async (item, productId) => {
          setIsUploadingImages(true);
          try {
            return await uploadSingleManagedItem(item, productId);
          } finally {
            setIsUploadingImages(false);
          }
        },
        onImageStateChange: (clientId, patch) => {
          setImages((prev) =>
            prev.map((img) =>
              img.clientId === clientId
                ? {
                    ...img,
                    uploadStatus: patch.uploadStatus,
                    path: patch.path ?? img.path,
                    errorMessage: patch.errorMessage,
                  }
                : img
            )
          );
        },
        attachImages: (params) => attachProductImagesAction(params),
        reloadPersistedImages: (productId) => getProductImages(productId),
        fromPersistedRecord: toExistingImageState,
      });

      if (flowResult.outcome === 'ambiguous_create') {
        const activeAttempt = createAttempt ||
          createAttemptRef.current || {
            requestId: crypto.randomUUID(),
            startedAtIso: new Date().toISOString(),
            excludedProductIds: initialProducts.map((p) => p.id),
          };
        createAttemptRef.current = activeAttempt;
        setAmbiguousCreate({
          requestId: activeAttempt.requestId,
          startedAtIso: activeAttempt.startedAtIso,
          excludedProductIds: activeAttempt.excludedProductIds,
          name: name.trim(),
          baseSlug: generateSlug(name) || 'product',
          productType,
          categoryId: submittedCategoryId,
          brand: brand.trim() || null,
          material: material.trim() || null,
          price: productType === 'simple' && priceInput ? Number(priceInput) : null,
          variantCount: productType === 'variable' ? variants.length : 1,
          message: flowResult.error,
        });
        setFormError(flowResult.error);
        return;
      }

      if (flowResult.outcome === 'metadata_error') {
        if (!existingHydrated) {
          createAttemptRef.current = null;
        }
        setFormError(flowResult.error);
        return;
      }

      if (flowResult.outcome === 'upload_failed_before_metadata') {
        setImages(flowResult.images);
        setFormError(flowResult.error);
        return;
      }

      if (flowResult.outcome === 'image_recovery') {
        createAttemptRef.current = null;
        applyHydratedProductState(flowResult.hydratedProduct);
        setImages(flowResult.images);
        setDeletedImageIds(flowResult.deletedIds);
        setExpectedImageSnapshot(flowResult.expectedSnapshot);
        setImageOnlyRecovery({
          stage: flowResult.stage,
          message: flowResult.error,
          isStaleEdit: flowResult.isStaleEdit,
        });
        setFormError(flowResult.error);
        return;
      }

      revokeAllObjectUrls();
      setImages([]);
      setDeletedImageIds([]);
      setExpectedImageSnapshot([]);
      setImageOnlyRecovery(null);
      setAmbiguousCreate(null);
      createAttemptRef.current = null;
      setImageValidationErrors([]);
      if (flowResult.warning) {
        setListFeedback({ type: 'warning', message: flowResult.warning });
      }
      startTransition(() => {
        setView('list');
        setEditingProduct(null);
        router.refresh();
      });
    } finally {
      isSubmittingRef.current = false;
      setIsSubmittingSave(false);
    }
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
          {listFeedback && (
            <div style={{
              padding: '1rem',
              borderRadius: '4px',
              fontWeight: 500,
              backgroundColor: listFeedback.type === 'error' ? '#FEE2E2' : listFeedback.type === 'warning' ? '#FEF3C7' : '#D1FAE5',
              color: listFeedback.type === 'error' ? '#B91C1C' : listFeedback.type === 'warning' ? '#92400E' : '#065F46',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '1rem'
            }}>
              <span>{listFeedback.message}</span>
              <button type="button" onClick={() => setListFeedback(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}>×</button>
            </div>
          )}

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
              <option value="archived">Archived</option>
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
                  <th style={{ padding: '1rem' }}>Shipping</th>
                  <th style={{ padding: '1rem' }}>Status</th>
                  <th style={{ padding: '1rem' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredProducts.length === 0 ? (
                  <tr><td colSpan={8} style={{ padding: '2rem', textAlign: 'center' }}>No products found matching filters.</td></tr>
                ) : (
                  filteredProducts.map((product: Product) => {
                    const isArchived = Boolean(product.archived_at);
                    const eligibility = product.deletionEligibility;
                    const canPermanentlyDelete = Boolean(eligibility?.eligible);
                    const eligibilityReasons = eligibility?.reasons?.length
                      ? eligibility.reasons.join(' ')
                      : 'Protected by stock or historical records.';

                    return (
                    <tr key={product.id} style={{ borderBottom: '1px solid var(--color-border)', opacity: isArchived ? 0.85 : 1 }}>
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
                        {(() => {
                          const vars = product.variants || [];
                          const missing = vars.some(v => v.is_active && (v.weight_g == null || v.length_cm == null));
                          return missing ? (
                            <span style={{ fontSize: '0.75rem', color: '#B91C1C', backgroundColor: '#FEE2E2', padding: '0.25rem 0.5rem', borderRadius: '4px', fontWeight: 500 }}>Incomplete</span>
                          ) : (
                            <span style={{ fontSize: '0.75rem', color: '#065F46', backgroundColor: '#D1FAE5', padding: '0.25rem 0.5rem', borderRadius: '4px', fontWeight: 500 }}>Ready</span>
                          );
                        })()}
                      </td>
                      <td style={{ padding: '1rem' }}>
                        {isArchived ? (
                          <span style={{
                            padding: '0.25rem 0.5rem', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 600,
                            backgroundColor: '#E5E7EB', color: '#374151'
                          }} title={`Archived on ${new Date(product.archived_at!).toLocaleString()}`}>
                            Archived
                          </span>
                        ) : (
                          <span style={{
                            padding: '0.25rem 0.5rem', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 600,
                            backgroundColor: product.is_active ? '#D1FAE5' : '#FEE2E2', color: product.is_active ? '#065F46' : '#991B1B'
                          }}>
                            {product.is_active ? 'Active' : 'Draft'}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '1rem' }}>
                        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                          <button type="button" onClick={() => handleEdit(product)} disabled={isMutating} className="btn btn-secondary" style={{ padding: '0.25rem 0.65rem', fontSize: '0.75rem' }}>Edit</button>
                          {!isArchived ? (
                            <button
                              type="button"
                              onClick={() => setConfirmDialog({ mode: 'archive', product })}
                              disabled={isMutating}
                              className="btn btn-secondary"
                              style={{ padding: '0.25rem 0.65rem', fontSize: '0.75rem' }}
                            >
                              Archive
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleRestore(product)}
                              disabled={isMutating}
                              className="btn btn-secondary"
                              style={{ padding: '0.25rem 0.65rem', fontSize: '0.75rem', color: '#065F46', borderColor: '#A7F3D0' }}
                            >
                              {mutatingProductId === product.id ? 'Restoring...' : 'Restore'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => canPermanentlyDelete && setConfirmDialog({ mode: 'delete', product })}
                            disabled={isMutating || !canPermanentlyDelete}
                            title={canPermanentlyDelete ? 'Eligible for permanent deletion' : eligibilityReasons}
                            style={{
                              padding: '0.25rem 0.65rem',
                              fontSize: '0.75rem',
                              borderRadius: '4px',
                              border: canPermanentlyDelete ? '1px solid #FCA5A5' : '1px solid #E5E7EB',
                              backgroundColor: canPermanentlyDelete ? '#FEE2E2' : '#F9FAFB',
                              color: canPermanentlyDelete ? '#B91C1C' : '#9CA3AF',
                              cursor: canPermanentlyDelete && !isMutating ? 'pointer' : 'not-allowed',
                              fontWeight: 500
                            }}
                          >
                            Delete
                          </button>
                        </div>
                        <div style={{ fontSize: '0.7rem', color: canPermanentlyDelete ? '#065F46' : 'var(--color-text-muted)', marginTop: '0.3rem', maxWidth: '240px', lineHeight: 1.3 }}>
                          {canPermanentlyDelete
                            ? 'Unused draft: eligible for permanent deletion.'
                            : `Cannot delete permanently: ${eligibilityReasons}`}
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {confirmDialog && (
            <div style={{
              position: 'fixed', inset: 0, backgroundColor: 'rgba(0, 0, 0, 0.5)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem'
            }}>
              <div className="surface" style={{ maxWidth: '480px', width: '100%', padding: '1.5rem', backgroundColor: 'white', borderRadius: '8px' }}>
                {confirmDialog.mode === 'archive' ? (
                  <>
                    <h3 style={{ margin: '0 0 0.75rem 0', color: 'var(--color-primary-dark)' }}>
                      Archive Product (Reversible)
                    </h3>
                    <p style={{ margin: '0 0 0.75rem 0', fontSize: '0.9rem', lineHeight: 1.5 }}>
                      Are you sure you want to archive <strong>{confirmDialog.product.name}</strong> ({confirmDialog.product.sku})?
                    </p>
                    <p style={{ margin: '0 0 1.25rem 0', fontSize: '0.85rem', color: 'var(--color-text-muted)', lineHeight: 1.5, backgroundColor: '#F9FAFB', padding: '0.75rem', borderRadius: '4px', border: '1px solid var(--color-border)' }}>
                      Archiving sets the product inactive and moves it to the <strong>Archived</strong> filter. All SKUs, stock quantities, inventory movements, orders, pricing, taxes, wholesale rules, and images are preserved and can be restored anytime.
                    </p>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                      <button type="button" className="btn btn-secondary" onClick={() => setConfirmDialog(null)} disabled={isMutating}>
                        Cancel
                      </button>
                      <button type="button" className="btn btn-primary" onClick={handleArchiveConfirm} disabled={isMutating}>
                        {isMutating ? 'Archiving...' : 'Confirm Archive'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <h3 style={{ margin: '0 0 0.75rem 0', color: '#B91C1C' }}>
                      Permanently Delete Product (Irreversible)
                    </h3>
                    <p style={{ margin: '0 0 0.75rem 0', fontSize: '0.9rem', lineHeight: 1.5 }}>
                      Are you sure you want to permanently delete <strong>{confirmDialog.product.name}</strong> ({confirmDialog.product.sku})?
                    </p>
                    <p style={{ margin: '0 0 1.25rem 0', fontSize: '0.85rem', color: '#991B1B', lineHeight: 1.5, backgroundColor: '#FEE2E2', padding: '0.75rem', borderRadius: '4px', border: '1px solid #FCA5A5' }}>
                      <strong>Warning: This action cannot be undone.</strong> The product, its variants, wholesale tiers, cost records, and any unshared product images will be permanently removed. Its SKU will never be reused.
                    </p>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                      <button type="button" className="btn btn-secondary" onClick={() => setConfirmDialog(null)} disabled={isMutating}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handlePermanentDeleteConfirm}
                        disabled={isMutating}
                        style={{
                          padding: '0.5rem 1rem',
                          borderRadius: '4px',
                          border: 'none',
                          backgroundColor: '#B91C1C',
                          color: 'white',
                          fontWeight: 600,
                          cursor: isMutating ? 'not-allowed' : 'pointer',
                          opacity: isMutating ? 0.7 : 1
                        }}
                      >
                        {isMutating ? 'Deleting...' : 'Permanently Delete'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {(view === 'add' || view === 'edit') && (
        <div className="surface" style={{ padding: '2rem', maxWidth: '900px' }}>
          <h2 style={{ color: 'var(--color-primary-dark)', marginBottom: '1.5rem' }}>
            {view === 'add' ? 'Add New Product' : 'Edit Product'}
          </h2>

          {editingProduct?.archived_at && (
            <div style={{ backgroundColor: '#F3F4F6', color: '#374151', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem', border: '1px solid #D1D5DB', fontSize: '0.9rem' }}>
              <strong>Archived Product:</strong> This product is currently archived and cannot be activated until it is restored from the product list.
            </div>
          )}

          {ambiguousCreate && (
            <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', border: '1px solid #F59E0B', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem' }}>
              <div style={{ fontWeight: 600, marginBottom: '0.5rem' }}>
                Product Creation Confirmation Required
              </div>
              <p style={{ margin: '0 0 0.75rem 0', fontSize: '0.875rem' }}>{ambiguousCreate.message}</p>
              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleVerifyAmbiguousCreate}
                  disabled={isSaveBusy}
                >
                  Verify Saved Product
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleCancel}
                  disabled={isSaveBusy}
                >
                  Return to Products List
                </button>
              </div>
            </div>
          )}

          {imageOnlyRecovery && editingProduct && (
            <div style={{ backgroundColor: '#EFF6FF', color: '#1E3A8A', border: '1px solid #93C5FD', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem' }}>
              <div style={{ fontWeight: 600, marginBottom: '0.35rem' }}>
                Product Saved — Complete Image Saving ({editingProduct.sku || editingProduct.slug})
              </div>
              <p style={{ margin: '0 0 0.75rem 0', fontSize: '0.875rem' }}>
                {imageOnlyRecovery.message}
              </p>
              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  type="submit"
                  form="product-editor-form"
                  className="btn btn-primary"
                  disabled={isSaveBusy}
                >
                  {isUploadingImages ? 'Uploading Images...' : isSaveBusy ? 'Retrying...' : 'Retry Image Save Only'}
                </button>
                {imageOnlyRecovery.isStaleEdit && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleReloadLatestImages}
                    disabled={isSaveBusy}
                  >
                    Reload Latest Images
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleCancel}
                  disabled={isSaveBusy}
                >
                  Keep Product &amp; Return to List
                </button>
              </div>
            </div>
          )}

          {formError && (
            <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem', fontWeight: 500 }}>
              {formError}
            </div>
          )}

          <form id="product-editor-form" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }} onSubmit={handleSubmit}>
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
                <input type="text" name="name" value={name} onChange={handleNameChange} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px', backgroundColor: (editingProduct && editingProduct.stock_quantity > 0) ? '#f3f4f6' : 'white' }} required />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>URL Slug *</label>
                <input type="text" name="slug" value={editingProduct ? editingProduct.slug : slug} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px', backgroundColor: 'var(--color-bg-cream)', color: 'var(--color-text-muted)' }} readOnly />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ fontWeight: 500 }}>SKU *</label>
                <input type="text" name="sku" value={editingProduct?.sku || 'Auto-generated upon saving'} readOnly style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px', backgroundColor: '#F3F4F6', color: '#6B7280' }} />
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

            <div style={{ border: '1px solid var(--color-border)', padding: '1.5rem', borderRadius: '4px', backgroundColor: '#fafafa' }}>
              <h3 style={{ margin: '0 0 1rem 0' }}>Product Information</h3>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <label style={{ fontWeight: 500 }}>Brand</label>
                  <input type="text" name="brand" value={brand} onChange={e => setBrand(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <label style={{ fontWeight: 500 }}>Material</label>
                  <input type="text" name="material" value={material} onChange={e => setMaterial(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <label style={{ fontWeight: 500 }}>Country of Origin</label>
                  <input type="text" name="countryOfOrigin" value={countryOfOrigin} onChange={e => setCountryOfOrigin(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <label style={{ fontWeight: 500 }}>Manufacturer / Importer Info</label>
                  <input type="text" name="manufacturerInfo" value={manufacturerInfo} onChange={e => setManufacturerInfo(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                </div>
              </div>
            </div>

            {productType === 'simple' ? (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '1.5rem' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label style={{ fontWeight: 500 }}>Price per {unitOfSaleInput} (₹) *</label>
                    <input type="number" step="0.01" value={priceInput} onChange={e => setPriceInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                    <div style={{ marginTop: '0.25rem', fontSize: '0.75rem', color: 'var(--color-text-muted)', display: 'flex', justifyContent: 'space-between' }}>
                      <span>Effective: ₹{(!isNaN(parseFloat(priceInput)) && !isNaN(parseInt(piecesPerUnitInput)) && parseInt(piecesPerUnitInput) > 0) ? (parseFloat(priceInput) / parseInt(piecesPerUnitInput)).toFixed(2) : '0.00'} per piece</span>
                      <button type="button" onClick={() => setShowCalc(!showCalc)} style={{ background: 'none', border: 'none', color: 'var(--color-primary)', cursor: 'pointer', padding: 0 }}>Calculator</button>
                    </div>
                    {showCalc && (
                      <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem', alignItems: 'center', backgroundColor: '#f9f9f9', padding: '0.5rem', borderRadius: '4px', border: '1px solid #ddd' }}>
                        <input type="number" step="0.01" value={calcPrice} onChange={e => {
                          setCalcPrice(e.target.value);
                          if (e.target.value) {
                            if (!isNaN(parseFloat(e.target.value)) && !isNaN(parseInt(piecesPerUnitInput))) setPriceInput((parseFloat(e.target.value) * parseInt(piecesPerUnitInput)).toFixed(2));
                          }
                        }} placeholder="₹ per piece" style={{ padding: '0.25rem', border: '1px solid #ccc', borderRadius: '2px', width: '100px' }} />
                        <span style={{ fontSize: '0.75rem', color: '#666' }}>× {piecesPerUnitInput || '0'} pieces = ₹{(!isNaN(parseFloat(calcPrice)) && !isNaN(parseInt(piecesPerUnitInput))) ? (parseFloat(calcPrice) * parseInt(piecesPerUnitInput)).toFixed(2) : '0.00'} per {unitOfSaleInput}</span>
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label style={{ fontWeight: 500 }}>Compare-at per {unitOfSaleInput} (₹)</label>
                    <input type="number" step="0.01" value={compareAtPriceInput} onChange={e => setCompareAtPriceInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                  </div>

                  <div style={{ gridColumn: '1 / -1', marginTop: '1rem', padding: '1rem', border: '1px solid var(--color-border)', borderRadius: '8px', backgroundColor: 'var(--color-surface)' }}>
                    <h4 style={{ margin: '0 0 1rem 0' }}>Pricing & Tax Information</h4>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontSize: '0.875rem', fontWeight: 500 }}>Cost Price (₹ per {unitOfSaleInput})</label>
                        <input type="number" step="0.01" value={costPriceInput} onChange={e => setCostPriceInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontSize: '0.875rem', fontWeight: 500 }}>MRP (₹ per {unitOfSaleInput})</label>
                        <input type="number" step="0.01" value={mrpInput} onChange={e => setMrpInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontSize: '0.875rem', fontWeight: 500 }}>HSN Code</label>
                        <input type="text" value={hsnCodeInput} onChange={e => setHsnCodeInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <label style={{ fontSize: '0.875rem', fontWeight: 500 }}>GST Rate (%)</label>
                        <input type="number" step="0.01" value={gstRateInput} onChange={e => setGstRateInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                      </div>
                    </div>
                    {priceInput && gstRateInput && costPriceInput && (
                      <div style={{ marginTop: '1rem', padding: '1rem', backgroundColor: 'var(--color-bg)', borderRadius: '4px', fontSize: '0.875rem' }}>
                        <strong>Estimated Profitability:</strong><br/>
                        {(() => {
                           const spActual = parseFloat(priceInput);
                           const gst = parseFloat(gstRateInput);
                           const cp = parseFloat(costPriceInput);
                           if (isNaN(spActual) || isNaN(gst) || isNaN(cp)) return 'Invalid data';
                           const taxable = spActual / (1 + gst / 100);
                           const profit = taxable - cp;
                           const margin = (profit / taxable) * 100;
                           
                           const tiers = priceTiersInput || [];

                           return (
                             <div style={{ marginTop: '0.5rem' }}>
                               <div style={{ marginBottom: '0.5rem' }}>
                                 <strong>Base Price:</strong> Taxable: ₹{taxable.toFixed(2)} | Profit: ₹{profit.toFixed(2)} | Margin: {margin.toFixed(2)}%
                                 {profit < 0 && <span style={{ color: 'red', marginLeft: '1rem' }}>?? Selling below cost</span>}
                               </div>
                               {tiers.length > 0 && (
                                 <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.5rem' }}>
                                   <strong>Bulk Tiers:</strong>
                                   <ul style={{ margin: '0.25rem 0 0 1.5rem', padding: 0, listStyleType: 'disc' }}>
                                     {tiers.map((t, idx) => {
                                        const tPrice = parseFloat(t.unitPrice);
                                        if (isNaN(tPrice)) return null;
                                        const tTaxable = tPrice / (1 + gst / 100);
                                        const tProfit = tTaxable - cp;
                                        const tMargin = (tProfit / tTaxable) * 100;
                                        return (
                                          <li key={idx}>
                                            Qty {t.minQuantity}+: Taxable: ₹{tTaxable.toFixed(2)} | Profit: ₹{tProfit.toFixed(2)} | Margin: {tMargin.toFixed(2)}%
                                            {tProfit < 0 && <span style={{ color: 'red', marginLeft: '0.5rem' }}>?? Selling below cost</span>}
                                          </li>
                                        );
                                     })}
                                   </ul>
                                 </div>
                               )}
                             </div>
                           );
                        })()}
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label style={{ fontWeight: 500 }}>Stock ({unitOfSaleInput}s) *</label>
                    <input type="number" value={stockQuantityInput} onChange={(e) => setStockQuantityInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                    <div style={{ marginTop: '0.25rem', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                      Total pieces: {(!isNaN(parseInt(stockQuantityInput)) && !isNaN(parseInt(piecesPerUnitInput))) ? parseInt(stockQuantityInput) * parseInt(piecesPerUnitInput) : 0}
                    </div>
                  </div>
                </div>
                {editingProduct && editingProduct.stock_quantity.toString() !== stockQuantityInput && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', gridColumn: '1 / -1' }}>
                    <label style={{ fontWeight: 500 }}>Reason for Stock Adjustment *</label>
                    <input type="text" value={stockReason} onChange={(e) => setStockReason(e.target.value)} placeholder="e.g., Inventory recount..." style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                  </div>
                )}

                <div style={{ border: '1px solid var(--color-border)', padding: '1.5rem', borderRadius: '4px', backgroundColor: '#fafafa', marginTop: '1rem' }}>
                  <h3 style={{ margin: '0 0 1rem 0' }}>Shipping Information</h3>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '1rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontWeight: 500 }}>Weight (g)</label>
                      <input type="number" step="0.1" value={weightInput} onChange={e => setWeightInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontWeight: 500 }}>Length (cm)</label>
                      <input type="number" step="0.1" value={lengthInput} onChange={e => setLengthInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontWeight: 500 }}>Width (cm)</label>
                      <input type="number" step="0.1" value={widthInput} onChange={e => setWidthInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontWeight: 500 }}>Height (cm)</label>
                      <input type="number" step="0.1" value={heightInput} onChange={e => setHeightInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                    </div>
                  </div>
                  <div style={{ marginTop: '1rem' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <input type="checkbox" checked={isFragileInput} onChange={e => setIsFragileInput(e.target.checked)} />
                      <span style={{ fontWeight: 500 }}>Fragile Product</span>
                    </label>
                  </div>
                </div>

                <div style={{ border: '1px solid var(--color-border)', padding: '1.5rem', borderRadius: '4px', backgroundColor: '#fafafa', marginTop: '1rem' }}>
                  <h3 style={{ margin: '0 0 1rem 0' }}>Wholesale Purchase Rules</h3>
                  {editingProduct && editingProduct.stock_quantity > 0 && (
                    <p style={{ fontSize: '0.875rem', color: '#B91C1C', marginBottom: '1rem' }}>
                      Packaging settings (Unit of Sale and Pieces per Unit) are locked for variants with existing stock or inventory history to prevent accounting errors. Create a new product or variant instead.
                    </p>
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '1rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontWeight: 500 }}>Unit of Sale</label>
                      <select value={unitOfSaleInput} disabled={!!(editingProduct && editingProduct.stock_quantity > 0)} onChange={e => {
                        const val = e.target.value;
                        setUnitOfSaleInput(val);
                        if (val === 'piece') setPiecesPerUnitInput('1');
                        if (val === 'dozen') setPiecesPerUnitInput('12');
                      }} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
                        <option value="piece">Piece</option>
                        <option value="pack">Pack</option>
                        <option value="dozen">Dozen</option>
                        <option value="box">Box</option>
                        <option value="set">Set</option>
                      </select>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontWeight: 500 }}>Pieces per Unit</label>
                      <input type="number" min="1" value={piecesPerUnitInput}
                      readOnly={unitOfSaleInput === 'piece' || unitOfSaleInput === 'dozen' || !!(editingProduct && editingProduct.stock_quantity > 0)}
                      onChange={e => setPiecesPerUnitInput(e.target.value)} style={{ padding: '0.75rem', backgroundColor: (unitOfSaleInput === 'piece' || unitOfSaleInput === 'dozen' || (editingProduct && editingProduct.stock_quantity > 0)) ? '#f3f4f6' : 'white', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontWeight: 500 }}>Min Order Quantity (MOQ)</label>
                      <input type="number" min="1" value={moqInput} onChange={e => setMoqInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <label style={{ fontWeight: 500 }}>Quantity Increment</label>
                      <input type="number" min="1" value={quantityIncrementInput} onChange={e => setQuantityIncrementInput(e.target.value)} style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                    </div>
                  </div>

                  <div style={{ marginTop: '2rem' }}>
                    <h4 style={{ margin: '0 0 1rem 0' }}>Bulk Pricing Tiers</h4>
                    {priceTiersInput.length > 0 && (
                      <table style={{ width: '100%', marginBottom: '1rem', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                        <thead>
                          <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
                            <th style={{ padding: '0.5rem' }}>Min Quantity ({unitOfSaleInput}s)</th>
                            <th style={{ padding: '0.5rem' }}>Price per {unitOfSaleInput} (₹)</th>
                            <th style={{ padding: '0.5rem' }}>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {priceTiersInput.map((tier, idx) => (
                            <tr key={idx} style={{ borderBottom: '1px solid var(--color-border)' }}>
                              <td style={{ padding: '0.5rem' }}>
                                <input type="number" min={isValidPositiveInt(moqInput) ? parseInt(moqInput, 10) : undefined} step={isValidPositiveInt(quantityIncrementInput) ? parseInt(quantityIncrementInput, 10) : undefined} value={tier.minQuantity} onChange={e => {
                                  const newTiers = [...priceTiersInput];
                                  newTiers[idx].minQuantity = e.target.value;
                                  setPriceTiersInput(newTiers);
                                }} style={{ width: '100%', padding: '0.25rem' }} required />
                              </td>
                              <td style={{ padding: '0.5rem' }}>
                                <input type="number" step="0.01" max={!isNaN(parseFloat(priceInput)) ? parseFloat(priceInput) - 0.01 : undefined} value={tier.unitPrice} onChange={e => {
                                  const newTiers = [...priceTiersInput];
                                  newTiers[idx].unitPrice = e.target.value;
                                  setPriceTiersInput(newTiers);
                                }} style={{ width: '100%', padding: '0.25rem' }} required />
                              </td>
                              <td style={{ padding: '0.5rem' }}>
                                <button type="button" onClick={() => {
                                  const newTiers = [...priceTiersInput];
                                  newTiers.splice(idx, 1);
                                  setPriceTiersInput(newTiers);
                                }} style={{ color: '#B91C1C', background: 'none', border: 'none', cursor: 'pointer' }}>Remove</button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    <button type="button" className="btn btn-secondary"
                        disabled={!isValidPositiveInt(moqInput) || !isValidPositiveInt(quantityIncrementInput) || !isValidPositiveFloat(priceInput)}
                        onClick={() => setPriceTiersInput([...priceTiersInput, { minQuantity: (parseInt(moqInput, 10) + parseInt(quantityIncrementInput, 10)).toString(), unitPrice: (parseFloat(priceInput) * 0.9).toFixed(2) }])}>
                      Add Tier
                    </button>
                  </div>
                </div>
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
                  <div style={{ marginTop: '2rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                      <h3 style={{ margin: 0 }}>Variants ({variants.length})</h3>
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <button type="button" className="btn btn-secondary" onClick={toggleAllVariants}>
                          {expandedVariantIds.size === variants.length && variants.length > 0 ? 'Collapse All' : 'Expand All'}
                        </button>
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                      {variants.map((variant, idx) => {
                        const vId = variant.id || variant._tempId!;
                        const isExpanded = expandedVariantIds.has(vId);

                        return (
                        <div key={vId} style={{ border: '1px solid var(--color-border)', borderRadius: '8px', overflow: 'hidden', backgroundColor: 'white' }}>
                          <div
                            style={{ padding: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', backgroundColor: isExpanded ? '#fafafa' : 'white', borderBottom: isExpanded ? '1px solid var(--color-border)' : 'none' }}
                            onClick={() => toggleVariantExpand(vId)}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                              <div style={{ fontWeight: 600 }}>
                                {!variant.id ? (
                                  Object.entries(variant.attributes).map(([k, v]) => `${k}: ${v}`).join(' / ') || 'New Combination'
                                ) : (
                                  Object.entries(variant.attributes).map(([k, v]) => `${k}: ${v}`).join(' / ')
                                )}
                              </div>
                              <div style={{ color: 'var(--color-text-muted)', fontSize: '0.875rem' }}>{variant.id ? variant.sku : 'Auto-generated'}</div>
                              <div style={{ fontWeight: 600, color: 'var(--color-primary)' }}>₹{Number(variant.price || 0).toFixed(2)}</div>
                              <div style={{ fontSize: '0.875rem', color: parseInt(variant.stockQuantity) > 0 ? 'green' : '#B91C1C' }}>Stock: {variant.stockQuantity}</div>
                              <div style={{ display: 'flex', gap: '0.5rem' }}>
                                {variant.isDefault && <span style={{ padding: '0.1rem 0.5rem', backgroundColor: '#e0f2fe', color: '#0369a1', fontSize: '0.75rem', borderRadius: '4px' }}>Default</span>}
                                {!variant.isActive && <span style={{ padding: '0.1rem 0.5rem', backgroundColor: '#fee2e2', color: '#991b1b', fontSize: '0.75rem', borderRadius: '4px' }}>Inactive</span>}
                                {(!variant.weight_g && !variant.length_cm && !variant.width_cm && !variant.height_cm) && <span style={{ padding: '0.1rem 0.5rem', backgroundColor: '#fef3c7', color: '#92400e', fontSize: '0.75rem', borderRadius: '4px' }}>Shipping Incomplete</span>}
                              </div>
                            </div>
                            <div>
                              <span style={{ transform: isExpanded ? 'rotate(180deg)' : 'rotate(0)', display: 'inline-block', transition: 'transform 0.2s' }}>▼</span>
                            </div>
                          </div>

                          {isExpanded && (
                            <div style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '2rem' }}>
                              {/* 1. Pricing & Inventory */}
                              <div>
                                <h4 style={{ margin: '0 0 1rem 0', color: 'var(--color-text)' }}>Pricing & Inventory</h4>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                      <input type="radio" name="defaultVariant" checked={variant.isDefault} onChange={() => updateVariant(idx, 'isDefault', true)} />
                                      Default Variant
                                    </label>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                      <input type="checkbox" checked={variant.isActive} onChange={e => updateVariant(idx, 'isActive', e.target.checked)} />
                                      Active
                                    </label>
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Price per {variant.unitOfSale} (₹) *</label>
                                    <input type="number" step="0.01" value={variant.price} onChange={e => updateVariant(idx, 'price', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                                    <div style={{ marginTop: '0.25rem', fontSize: '0.75rem', color: 'var(--color-text-muted)', display: 'flex', justifyContent: 'space-between' }}>
                                      <span>Effective: ₹{(!isNaN(parseFloat(variant.price)) && !isNaN(parseInt(variant.piecesPerUnit)) && parseInt(variant.piecesPerUnit) > 0) ? (parseFloat(variant.price) / parseInt(variant.piecesPerUnit)).toFixed(2) : '0.00'} / pc</span>
                                      <button type="button" onClick={() => updateVariant(idx, 'showCalc', !variant.showCalc)} style={{ background: 'none', border: 'none', color: 'var(--color-primary)', cursor: 'pointer', padding: 0 }}>Calc</button>
                                    </div>
                                    {variant.showCalc && (
                                      <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem', alignItems: 'center', backgroundColor: '#f9f9f9', padding: '0.5rem', borderRadius: '4px', border: '1px solid #ddd' }}>
                                        <input type="number" step="0.01" value={variant.calcPrice || ''} onChange={e => {
                                          updateVariant(idx, 'calcPrice', e.target.value);
                                          if (e.target.value) {
                                            if (!isNaN(parseFloat(e.target.value)) && !isNaN(parseInt(variant.piecesPerUnit))) updateVariant(idx, 'price', (parseFloat(e.target.value) * parseInt(variant.piecesPerUnit)).toFixed(2));
                                          }
                                        }} placeholder="₹/pc" style={{ padding: '0.25rem', border: '1px solid #ccc', borderRadius: '2px', width: '60px' }} />
                                        <span style={{ fontSize: '0.75rem', color: '#666' }}>× {variant.piecesPerUnit || '0'} = ₹{(!isNaN(parseFloat(variant.calcPrice as string)) && !isNaN(parseInt(variant.piecesPerUnit))) ? (parseFloat(variant.calcPrice as string) * parseInt(variant.piecesPerUnit)).toFixed(2) : '0.00'}</span>
                                      </div>
                                    )}
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Compare-at per {variant.unitOfSale} (₹)</label>
                                    <input type="number" step="0.01" value={variant.compareAtPrice} onChange={e => updateVariant(idx, 'compareAtPrice', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                  </div>

                                  <div style={{ gridColumn: '1 / -1', marginTop: '1rem', padding: '1rem', border: '1px solid var(--color-border)', borderRadius: '4px', backgroundColor: 'var(--color-bg)' }}>
                                    <h5 style={{ margin: '0 0 1rem 0' }}>Pricing & Tax Information</h5>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '1rem' }}>
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                        <label style={{ fontSize: '0.75rem', fontWeight: 600 }}>Cost Price (₹ per {variant.unitOfSale})</label>
                                        <input type="number" step="0.01" value={variant.costPrice} onChange={e => updateVariant(idx, 'costPrice', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                      </div>
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                        <label style={{ fontSize: '0.75rem', fontWeight: 600 }}>MRP (₹ per {variant.unitOfSale})</label>
                                        <input type="number" step="0.01" value={variant.mrp} onChange={e => updateVariant(idx, 'mrp', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                      </div>
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                        <label style={{ fontSize: '0.75rem', fontWeight: 600 }}>HSN Code</label>
                                        <input type="text" value={variant.hsnCode} onChange={e => updateVariant(idx, 'hsnCode', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                      </div>
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                        <label style={{ fontSize: '0.75rem', fontWeight: 600 }}>GST Rate (%)</label>
                                        <input type="number" step="0.01" value={variant.gstRate} onChange={e => updateVariant(idx, 'gstRate', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                      </div>
                                    </div>
                                    {variant.price && variant.gstRate && variant.costPrice && (
                                      <div style={{ marginTop: '1rem', fontSize: '0.75rem' }}>
                                        <strong>Estimated Profitability:</strong><br/>
                                        {(() => {
                                           const sp = parseFloat(variant.price);
                                           const gst = parseFloat(variant.gstRate);
                                           const cp = parseFloat(variant.costPrice);
                                           if (isNaN(sp) || isNaN(gst) || isNaN(cp)) return 'Invalid data';
                                           const taxable = sp / (1 + gst / 100);
                                           const profit = taxable - cp;
                                           const margin = (profit / taxable) * 100;
                                           
                                           const tiers = variant.priceTiers || [];

                                           return (
                                             <div style={{ marginTop: '0.5rem' }}>
                                               <div style={{ marginBottom: '0.5rem' }}>
                                                 <strong>Base Price:</strong> Taxable: ₹{taxable.toFixed(2)} | Profit: ₹{profit.toFixed(2)} | Margin: {margin.toFixed(2)}%
                                                 {profit < 0 && <span style={{ color: 'red', marginLeft: '1rem' }}>?? Selling below cost</span>}
                                               </div>
                                               {tiers.length > 0 && (
                                                 <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.5rem' }}>
                                                   <strong>Bulk Tiers:</strong>
                                                   <ul style={{ margin: '0.25rem 0 0 1.5rem', padding: 0, listStyleType: 'disc' }}>
                                                     {tiers.map((t, tidx) => {
                                                        const tPrice = parseFloat(t.unitPrice);
                                                        if (isNaN(tPrice)) return null;
                                                        const tTaxable = tPrice / (1 + gst / 100);
                                                        const tProfit = tTaxable - cp;
                                                        const tMargin = (tProfit / tTaxable) * 100;
                                                        return (
                                                          <li key={tidx}>
                                                            Qty {t.minQuantity}+: Taxable: ₹{tTaxable.toFixed(2)} | Profit: ₹{tProfit.toFixed(2)} | Margin: {tMargin.toFixed(2)}%
                                                            {tProfit < 0 && <span style={{ color: 'red', marginLeft: '0.5rem' }}>?? Selling below cost</span>}
                                                          </li>
                                                        );
                                                     })}
                                                   </ul>
                                                 </div>
                                               )}
                                             </div>
                                           );
                                        })()}
                                      </div>
                                    )}
                                  </div>

                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Stock ({variant.unitOfSale}s) *</label>
                                    <input type="number" value={variant.stockQuantity} onChange={e => updateVariant(idx, 'stockQuantity', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                                    <div style={{ marginTop: '0.25rem', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                                      Total: {(!isNaN(parseInt(variant.stockQuantity)) && !isNaN(parseInt(variant.piecesPerUnit))) ? parseInt(variant.stockQuantity) * parseInt(variant.piecesPerUnit) : 0} pcs
                                    </div>
                                  </div>
                                  {variant.id && variant.expectedStock?.toString() !== variant.stockQuantity && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                      <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Stock Reason *</label>
                                      <input type="text" placeholder="e.g., Inventory recount" value={variant.stockReason || ''} onChange={e => updateVariant(idx, 'stockReason', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                                    </div>
                                  )}
                                  {!variant.id && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                      <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Attributes</label>
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                        {attributes.filter(a => a.name).map(a => (
                                          <div key={a.name} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.75rem' }}>
                                            <span style={{ fontWeight: 500, minWidth: '60px' }}>{a.name}:</span>
                                            <input
                                              type="text"
                                              value={variant.attributes[a.name] || ''}
                                              onChange={e => updateVariantAttribute(idx, a.name, e.target.value)}
                                              style={{ padding: '0.25rem', flex: 1, border: '1px solid var(--color-border)', borderRadius: '2px' }}
                                            />
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* 2. Shipping Information */}
                              <div>
                                <h4 style={{ margin: '0 0 1rem 0', color: 'var(--color-text)' }}>Shipping Information</h4>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '1rem' }}>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Weight (g)</label>
                                    <input type="number" step="0.1" value={variant.weight_g} onChange={e => updateVariant(idx, 'weight_g', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Length (cm)</label>
                                    <input type="number" step="0.1" value={variant.length_cm} onChange={e => updateVariant(idx, 'length_cm', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Width (cm)</label>
                                    <input type="number" step="0.1" value={variant.width_cm} onChange={e => updateVariant(idx, 'width_cm', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Height (cm)</label>
                                    <input type="number" step="0.1" value={variant.height_cm} onChange={e => updateVariant(idx, 'height_cm', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} />
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center' }}>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.875rem' }}>
                                      <input type="checkbox" checked={variant.isFragile} onChange={e => updateVariant(idx, 'isFragile', e.target.checked)} />
                                      Fragile
                                    </label>
                                  </div>
                                </div>
                              </div>

                              {/* 3. Wholesale Purchase Rules */}
                              <div>
                                <h4 style={{ margin: '0 0 1rem 0', color: 'var(--color-text)' }}>Wholesale Purchase Rules</h4>
                                {variant.expectedStock && variant.expectedStock > 0 ? (
                                  <p style={{ fontSize: '0.75rem', color: '#B91C1C', marginBottom: '1rem' }}>
                                    Packaging settings locked for variants with existing stock/history. Create a new combination instead.
                                  </p>
                                ) : null}
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '1rem' }}>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Unit of Sale</label>
                                    <select value={variant.unitOfSale}
                                      disabled={!!(variant.expectedStock && variant.expectedStock > 0)}
                                      onChange={e => {
                                        const val = e.target.value;
                                        updateVariant(idx, 'unitOfSale', val);
                                        if (val === 'piece') updateVariant(idx, 'piecesPerUnit', '1');
                                        if (val === 'dozen') updateVariant(idx, 'piecesPerUnit', '12');
                                      }} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
                                      <option value="piece">Piece</option>
                                      <option value="pack">Pack</option>
                                      <option value="dozen">Dozen</option>
                                      <option value="box">Box</option>
                                      <option value="set">Set</option>
                                    </select>
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Pieces per Unit</label>
                                    <input type="number" min="1"
                                    value={variant.piecesPerUnit}
                                    readOnly={variant.unitOfSale === 'piece' || variant.unitOfSale === 'dozen' || !!(variant.expectedStock && variant.expectedStock > 0)}
                                    onChange={e => updateVariant(idx, 'piecesPerUnit', e.target.value)} style={{ padding: '0.5rem', backgroundColor: (variant.unitOfSale === 'piece' || variant.unitOfSale === 'dozen' || (variant.expectedStock && variant.expectedStock > 0)) ? '#f3f4f6' : 'white', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>MOQ</label>
                                    <input type="number" min="1" value={variant.moq} onChange={e => updateVariant(idx, 'moq', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                    <label style={{ fontWeight: 500, fontSize: '0.875rem' }}>Quantity Increment</label>
                                    <input type="number" min="1" value={variant.quantityIncrement} onChange={e => updateVariant(idx, 'quantityIncrement', e.target.value)} style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px' }} required />
                                  </div>
                                </div>
                              </div>

                              {/* 4. Bulk Pricing Tiers */}
                              <div>
                                <h4 style={{ margin: '0 0 1rem 0', color: 'var(--color-text)' }}>Bulk Pricing Tiers</h4>
                                {variant.priceTiers.length > 0 && (
                                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1rem', marginBottom: '1rem' }}>
                                    {variant.priceTiers.map((tier, tIdx) => (
                                      <div key={tIdx} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: '4px', backgroundColor: '#f9f9f9' }}>
                                        <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
                                          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Min Qty ({variant.unitOfSale}s)</label>
                                          <input type="number" min={isValidPositiveInt(variant.moq) ? parseInt(variant.moq, 10) : undefined} step={isValidPositiveInt(variant.quantityIncrement) ? parseInt(variant.quantityIncrement, 10) : undefined} value={tier.minQuantity} onChange={e => {
                                            const newVars = [...variants];
                                            newVars[idx].priceTiers[tIdx].minQuantity = e.target.value;
                                            setVariants(newVars);
                                          }} style={{ padding: '0.25rem', border: '1px solid #ddd' }} required />
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
                                          <label style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Price per {variant.unitOfSale} (₹)</label>
                                          <input type="number" step="0.01" max={!isNaN(parseFloat(variant.price)) ? parseFloat(variant.price) - 0.01 : undefined} value={tier.unitPrice} onChange={e => {
                                            const newVars = [...variants];
                                            newVars[idx].priceTiers[tIdx].unitPrice = e.target.value;
                                            setVariants(newVars);
                                          }} style={{ padding: '0.25rem', border: '1px solid #ddd' }} required />
                                          <div style={{ fontSize: '0.7rem', color: '#666', marginTop: '0.25rem' }}>
                                            ₹{(!isNaN(parseFloat(tier.unitPrice)) && !isNaN(parseInt(variant.piecesPerUnit)) && parseInt(variant.piecesPerUnit) > 0) ? (parseFloat(tier.unitPrice) / parseInt(variant.piecesPerUnit)).toFixed(2) : '0.00'} / pc
                                          </div>
                                        </div>
                                        <button type="button" onClick={() => {
                                          const newVars = [...variants];
                                          newVars[idx].priceTiers.splice(tIdx, 1);
                                          setVariants(newVars);
                                        }} style={{ color: '#B91C1C', background: 'none', border: 'none', cursor: 'pointer', padding: '0.25rem', marginTop: '0.75rem' }}>✕</button>
                                      </div>
                                    ))}
                                  </div>
                                )}
                                <button type="button" className="btn btn-secondary"
                                  disabled={!isValidPositiveInt(variant.moq) || !isValidPositiveInt(variant.quantityIncrement) || !isValidPositiveFloat(variant.price)}
                                  onClick={() => {
                                    const newVars = [...variants];
                                    newVars[idx].priceTiers.push({ minQuantity: (parseInt(variant.moq, 10) + parseInt(variant.quantityIncrement, 10)).toString(), unitPrice: (parseFloat(variant.price) * 0.9).toFixed(2) });
                                    setVariants(newVars);
                                  }}>Add Tier</button>
                              </div>

                              <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '1rem', display: 'flex', justifyContent: 'flex-end' }}>
                                {!variant.id && (
                                  <button type="button" onClick={() => removeVariant(idx)} style={{ color: '#B91C1C', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 500 }}>Remove Variant</button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', gridColumn: '1 / -1' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <label htmlFor="product-images-input" style={{ fontWeight: 500 }}>
                  Product Images ({images.length}/{MAX_PRODUCT_IMAGES})
                </label>
                {images.some((img) => img.uploadStatus === 'failed') && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleRetryFailedUploads}
                    disabled={isSaveBusy}
                    style={{ padding: '0.25rem 0.75rem', fontSize: '0.8rem' }}
                  >
                    Retry Failed Uploads
                  </button>
                )}
              </div>

              <div
                onDragOver={handleDropzoneDragOver}
                onDragEnter={handleDropzoneDragOver}
                onDragLeave={handleDropzoneDragLeave}
                onDrop={handleDropzoneDrop}
                style={{
                  border: isDragOverDropzone ? '2px dashed var(--color-primary)' : '2px dashed var(--color-border)',
                  backgroundColor: isDragOverDropzone ? 'var(--color-bg-cream)' : '#FAFAFA',
                  borderRadius: '6px',
                  padding: '1.25rem',
                  textAlign: 'center',
                  transition: 'border-color 0.15s ease, background-color 0.15s ease',
                }}
              >
                <input
                  id="product-images-input"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  onChange={handleFileChange}
                  ref={fileInputRef}
                  disabled={isSaveBusy || images.length >= MAX_PRODUCT_IMAGES}
                  style={{ display: 'none' }}
                />
                <p style={{ margin: '0 0 0.5rem 0', fontSize: '0.9rem', fontWeight: 500 }}>
                  Drag &amp; drop images here, or{' '}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isSaveBusy || images.length >= MAX_PRODUCT_IMAGES}
                    style={{ padding: '0.3rem 0.75rem', fontSize: '0.85rem', marginLeft: '0.25rem' }}
                  >
                    Select Files
                  </button>
                </p>
                <small style={{ color: 'var(--color-text-muted)' }}>
                  Max {MAX_PRODUCT_IMAGES} images total, up to 5 MiB each. JPEG, PNG, and WebP only. First image is Primary.
                </small>
              </div>

              {imageValidationErrors.length > 0 && (
                <div
                  role="alert"
                  style={{
                    backgroundColor: '#FEF3C7',
                    color: '#92400E',
                    border: '1px solid #F59E0B',
                    borderRadius: '4px',
                    padding: '0.75rem 1rem',
                    fontSize: '0.85rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                    <strong>Some selected files were skipped:</strong>
                    <button
                      type="button"
                      onClick={() => setImageValidationErrors([])}
                      aria-label="Dismiss image validation messages"
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}
                    >
                      ×
                    </button>
                  </div>
                  <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
                    {imageValidationErrors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {images.length > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(165px, 1fr))', gap: '0.85rem', marginTop: '0.25rem' }}>
                  {images.map((img, idx) => {
                    const isPrimary = idx === 0;
                    const statusLabel =
                      img.uploadStatus === 'existing'
                        ? 'Saved'
                        : img.uploadStatus === 'pending'
                        ? 'Pending'
                        : img.uploadStatus === 'uploading'
                        ? 'Uploading...'
                        : img.uploadStatus === 'uploaded'
                        ? 'Uploaded'
                        : 'Failed';
                    const statusColors =
                      img.uploadStatus === 'failed'
                        ? { bg: '#FEE2E2', fg: '#B91C1C' }
                        : img.uploadStatus === 'uploading'
                        ? { bg: '#DBEAFE', fg: '#1D4ED8' }
                        : img.uploadStatus === 'uploaded' || img.uploadStatus === 'existing'
                        ? { bg: '#D1FAE5', fg: '#065F46' }
                        : { bg: '#F3F4F6', fg: '#374151' };

                    return (
                      <div
                        key={img.clientId}
                        draggable={!isSaveBusy}
                        onDragStart={(e) => handleDragStart(e, idx)}
                        onDragOver={handleDragOver}
                        onDrop={(e) => handleDrop(e, idx)}
                        style={{
                          border: isPrimary ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                          borderRadius: '6px',
                          overflow: 'hidden',
                          backgroundColor: 'white',
                          opacity: draggedIndex === idx ? 0.5 : 1,
                          display: 'flex',
                          flexDirection: 'column',
                        }}
                      >
                        <div style={{ position: 'relative', width: '100%', aspectRatio: '1 / 1', backgroundColor: 'var(--color-bg-cream)' }}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={img.preview}
                            alt={`${name || 'Product'} preview ${idx + 1}`}
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                          />
                          <span
                            style={{
                              position: 'absolute',
                              top: 6,
                              left: 6,
                              backgroundColor: statusColors.bg,
                              color: statusColors.fg,
                              fontSize: '0.7rem',
                              fontWeight: 600,
                              padding: '2px 6px',
                              borderRadius: '999px',
                            }}
                          >
                            {statusLabel}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeImage(idx)}
                            disabled={isSaveBusy}
                            aria-label={`Remove image ${idx + 1}`}
                            title="Remove image"
                            style={{
                              position: 'absolute',
                              top: 6,
                              right: 6,
                              background: 'rgba(255,255,255,0.92)',
                              color: '#B91C1C',
                              border: '1px solid #B91C1C',
                              borderRadius: '50%',
                              width: '24px',
                              height: '24px',
                              cursor: isSaveBusy ? 'not-allowed' : 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontSize: '14px',
                              fontWeight: 'bold',
                            }}
                          >
                            ×
                          </button>
                          {isPrimary && (
                            <span
                              style={{
                                position: 'absolute',
                                bottom: 6,
                                left: 6,
                                backgroundColor: 'var(--color-primary)',
                                color: 'white',
                                fontSize: '0.7rem',
                                fontWeight: 600,
                                padding: '2px 7px',
                                borderRadius: '4px',
                              }}
                            >
                              Primary (#1)
                            </span>
                          )}
                        </div>

                        <div style={{ padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.75rem' }}>
                          {img.errorMessage && (
                            <div style={{ color: '#B91C1C', fontSize: '0.7rem', lineHeight: 1.3 }}>
                              {img.errorMessage}
                            </div>
                          )}
                          <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
                            <button
                              type="button"
                              onClick={() => moveImageBy(idx, -1)}
                              disabled={isSaveBusy || idx === 0}
                              aria-label={`Move image ${idx + 1} up`}
                              className="btn btn-secondary"
                              style={{ padding: '0.2rem 0.45rem', fontSize: '0.72rem' }}
                            >
                              ↑ Up
                            </button>
                            <button
                              type="button"
                              onClick={() => moveImageBy(idx, 1)}
                              disabled={isSaveBusy || idx === images.length - 1}
                              aria-label={`Move image ${idx + 1} down`}
                              className="btn btn-secondary"
                              style={{ padding: '0.2rem 0.45rem', fontSize: '0.72rem' }}
                            >
                              ↓ Down
                            </button>
                            {!isPrimary && (
                              <button
                                type="button"
                                onClick={() => setPrimaryImageAt(idx)}
                                disabled={isSaveBusy}
                                aria-label={`Set image ${idx + 1} as primary`}
                                className="btn btn-secondary"
                                style={{ padding: '0.2rem 0.45rem', fontSize: '0.72rem', marginLeft: 'auto' }}
                              >
                                Primary
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input
                type="checkbox"
                id="isActive"
                name="isActive"
                defaultChecked={editingProduct ? (!editingProduct.archived_at && editingProduct.is_active) : true}
                disabled={Boolean(editingProduct?.archived_at)}
                style={{ width: '1rem', height: '1rem' }}
              />
              <label htmlFor="isActive" style={{ fontWeight: 500, color: editingProduct?.archived_at ? 'var(--color-text-muted)' : undefined }}>
                Product is active and visible on store{editingProduct?.archived_at ? ' (Disabled while archived — restore first)' : ''}
              </label>
            </div>

            <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
              <button type="submit" className="btn btn-primary" disabled={isSaveBusy || Boolean(ambiguousCreate)} style={{ opacity: isSaveBusy || ambiguousCreate ? 0.7 : 1 }}>
                {isUploadingImages
                  ? 'Uploading Images...'
                  : isSaveBusy
                  ? 'Saving...'
                  : imageOnlyRecovery
                  ? 'Retry Image Save Only'
                  : 'Save Product'}
              </button>
              <button type="button" className="btn btn-secondary" onClick={handleCancel} disabled={isSaveBusy}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
