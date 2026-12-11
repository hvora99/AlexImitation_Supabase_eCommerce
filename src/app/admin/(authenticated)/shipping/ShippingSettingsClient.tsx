'use client';

import React, { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { updateShippingSettingsAction } from './actions';
import {
  calculateShippingPreview,
  formatWeightGrams,
  validateShippingSettingsInput,
  type AdminShippingSettings,
  type ShippingMode,
} from '@/lib/shipping';
import { formatCurrency } from '@/lib/format';

export interface MissingWeightVariantSummary {
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
}

export default function ShippingSettingsClient({
  initialSettings,
  missingWeightVariants,
  error,
}: {
  initialSettings: AdminShippingSettings | null;
  missingWeightVariants: MissingWeightVariantSummary[];
  error?: string;
}) {
  const [configVersion, setConfigVersion] = useState<number>(initialSettings?.configVersion ?? 1);
  const [updatedAt, setUpdatedAt] = useState<string | null>(initialSettings?.updatedAt ?? null);
  const [shippingMode, setShippingMode] = useState<ShippingMode>(initialSettings?.shippingMode ?? 'fixed');
  const [fixedCharge, setFixedCharge] = useState<string>(
    initialSettings ? initialSettings.fixedCharge.toFixed(2) : '100.00'
  );
  const [weightSlabG, setWeightSlabG] = useState<string>(
    initialSettings?.weightSlabG != null ? String(initialSettings.weightSlabG) : ''
  );
  const [firstSlabCharge, setFirstSlabCharge] = useState<string>(
    initialSettings?.firstSlabCharge != null ? initialSettings.firstSlabCharge.toFixed(2) : ''
  );
  const [additionalSlabCharge, setAdditionalSlabCharge] = useState<string>(
    initialSettings?.additionalSlabCharge != null ? initialSettings.additionalSlabCharge.toFixed(2) : ''
  );

  const [previewWeightInput, setPreviewWeightInput] = useState<string>('500');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>('');
  const [successMsg, setSuccessMsg] = useState<string>('');
  const [isPending, startTransition] = useTransition();
  const submittingRef = useRef(false);

  if (error || !initialSettings) {
    return (
      <div className="surface" style={{ padding: '2rem', textAlign: 'center', color: '#B91C1C', backgroundColor: '#FEE2E2' }}>
        <p>Error loading shipping settings: {error || 'Configuration unavailable.'}</p>
        <Link href="/admin" className="btn btn-secondary" style={{ marginTop: '1rem' }}>
          Back to Dashboard
        </Link>
      </div>
    );
  }

  const parsedWeightSlab = weightSlabG.trim() ? Number(weightSlabG) : null;
  const parsedFirstSlab = firstSlabCharge.trim() ? Number(firstSlabCharge) : null;
  const parsedAdditionalSlab = additionalSlabCharge.trim() ? Number(additionalSlabCharge) : null;
  const parsedFixed = Number(fixedCharge);
  const parsedPreviewWeight = Number(previewWeightInput);

  const previewResult = calculateShippingPreview({
    shippingMode,
    fixedCharge: parsedFixed,
    weightSlabG: parsedWeightSlab,
    firstSlabCharge: parsedFirstSlab,
    additionalSlabCharge: parsedAdditionalSlab,
    totalWeightG: parsedPreviewWeight,
  });

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingRef.current || isPending) return;

    setFieldErrors({});
    setFormError('');
    setSuccessMsg('');

    const { errors } = validateShippingSettingsInput({
      shippingMode,
      fixedChargeRaw: fixedCharge,
      weightSlabGRaw: weightSlabG,
      firstSlabChargeRaw: firstSlabCharge,
      additionalSlabChargeRaw: additionalSlabCharge,
    });

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setFormError('Please correct the highlighted fields before saving.');
      return;
    }

    const formData = new FormData();
    formData.set('expectedVersion', String(configVersion));
    formData.set('shippingMode', shippingMode);
    formData.set('fixedCharge', fixedCharge.trim());
    formData.set('weightSlabG', weightSlabG.trim());
    formData.set('firstSlabCharge', firstSlabCharge.trim());
    formData.set('additionalSlabCharge', additionalSlabCharge.trim());

    submittingRef.current = true;
    startTransition(async () => {
      try {
        const result = await updateShippingSettingsAction(formData);
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
        if (result.error) {
          setFormError(result.error);
          return;
        }
        if (result.success && result.settings) {
          setConfigVersion(result.settings.configVersion);
          setUpdatedAt(result.settings.updatedAt);
          setShippingMode(result.settings.shippingMode);
          setFixedCharge(result.settings.fixedCharge.toFixed(2));
          setWeightSlabG(result.settings.weightSlabG != null ? String(result.settings.weightSlabG) : '');
          setFirstSlabCharge(
            result.settings.firstSlabCharge != null ? result.settings.firstSlabCharge.toFixed(2) : ''
          );
          setAdditionalSlabCharge(
            result.settings.additionalSlabCharge != null ? result.settings.additionalSlabCharge.toFixed(2) : ''
          );
          setSuccessMsg(
            `Shipping settings saved (Configuration v${result.settings.configVersion}). New checkouts will immediately use the updated calculation.`
          );
        }
      } finally {
        submittingRef.current = false;
      }
    });
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <Link href="/admin" style={{ fontSize: '0.875rem', marginBottom: '0.5rem', display: 'inline-block' }}>
            &larr; Back to Dashboard
          </Link>
          <h1 className="section-title" style={{ margin: 0 }}>Shipping Settings</h1>
        </div>
        <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', textAlign: 'right' }}>
          <div>
            <strong>Config Version:</strong> v{configVersion}
          </div>
          {updatedAt && (
            <div>
              <strong>Last Updated:</strong> {new Date(updatedAt).toLocaleString()}
            </div>
          )}
        </div>
      </div>

      {successMsg && (
        <div style={{ backgroundColor: '#D1FAE5', color: '#065F46', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem', fontWeight: 500, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{successMsg}</span>
          <button type="button" onClick={() => setSuccessMsg('')} style={{ background: 'none', border: 'none', color: '#065F46', cursor: 'pointer', fontSize: '1.25rem', padding: '0 0.5rem' }}>&times;</button>
        </div>
      )}

      {formError && (
        <div style={{ backgroundColor: '#FEE2E2', color: '#B91C1C', padding: '1rem', borderRadius: '4px', marginBottom: '1.5rem', fontWeight: 500 }}>
          {formError}
        </div>
      )}

      {missingWeightVariants.length > 0 && (
        <div
          className="surface"
          style={{
            padding: '1rem 1.25rem',
            marginBottom: '1.5rem',
            backgroundColor: shippingMode === 'weight_based' ? '#FEF3C7' : 'var(--color-bg-cream)',
            borderColor: shippingMode === 'weight_based' ? '#F59E0B' : 'var(--color-border)',
            color: '#92400E',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <strong>
              {missingWeightVariants.length} active variant{missingWeightVariants.length === 1 ? '' : 's'} missing weight (weight_g)
            </strong>
            <Link href="/admin/products" style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-primary)' }}>
              Update Product Weights &rarr;
            </Link>
          </div>
          <p style={{ margin: '0.5rem 0', fontSize: '0.875rem' }}>
            {shippingMode === 'weight_based'
              ? 'In weight-based mode, customers cannot place orders containing items without valid positive weights.'
              : 'In fixed mode, products without weights can still be ordered. Populate weights before switching to weight-based shipping.'}
          </p>
          <div style={{ fontSize: '0.8125rem', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            {missingWeightVariants.slice(0, 8).map((v) => (
              <span key={v.variantId} style={{ backgroundColor: 'rgba(255,255,255,0.75)', padding: '0.2rem 0.5rem', borderRadius: '4px', border: '1px solid rgba(146,64,14,0.2)' }}>
                {v.productName} ({v.sku})
              </span>
            ))}
            {missingWeightVariants.length > 8 && (
              <span>+{missingWeightVariants.length - 8} more</span>
            )}
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '2rem', alignItems: 'start' }}>
        <form onSubmit={handleSubmit} className="surface" style={{ padding: '2rem', display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          <h2 style={{ fontSize: '1.25rem', margin: 0, borderBottom: '1px solid var(--color-border)', paddingBottom: '0.75rem' }}>
            Shipping Calculation Mode
          </h2>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <label style={{
              display: 'flex', alignItems: 'flex-start', gap: '0.75rem', padding: '1rem',
              borderRadius: '4px', cursor: 'pointer',
              border: shippingMode === 'fixed' ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
              backgroundColor: shippingMode === 'fixed' ? 'var(--color-bg-cream)' : 'transparent',
            }}>
              <input
                type="radio"
                name="shippingMode"
                value="fixed"
                checked={shippingMode === 'fixed'}
                onChange={() => {
                  setShippingMode('fixed');
                  setFieldErrors({});
                }}
                style={{ marginTop: '0.2rem' }}
              />
              <div>
                <div style={{ fontWeight: 600 }}>Fixed Shipping</div>
                <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
                  Charges a flat shipping rate per order regardless of weight. Works even if some products lack weight data.
                </div>
              </div>
            </label>

            <label style={{
              display: 'flex', alignItems: 'flex-start', gap: '0.75rem', padding: '1rem',
              borderRadius: '4px', cursor: 'pointer',
              border: shippingMode === 'weight_based' ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
              backgroundColor: shippingMode === 'weight_based' ? 'var(--color-bg-cream)' : 'transparent',
            }}>
              <input
                type="radio"
                name="shippingMode"
                value="weight_based"
                checked={shippingMode === 'weight_based'}
                onChange={() => {
                  setShippingMode('weight_based');
                  setFieldErrors({});
                }}
                style={{ marginTop: '0.2rem' }}
              />
              <div>
                <div style={{ fontWeight: 600 }}>Weight-Based Slab Shipping</div>
                <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
                  Sums the selling-unit weights across all items, then applies first-slab and additional-slab rates. Blocks checkout if any cart item lacks a valid weight.
                </div>
              </div>
            </label>
            {fieldErrors.shippingMode && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{fieldErrors.shippingMode}</span>}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <label htmlFor="fixedCharge" style={{ fontWeight: 500 }}>
              Fixed Shipping Charge (₹) *
            </label>
            <input
              id="fixedCharge"
              name="fixedCharge"
              type="number"
              step="0.01"
              min="0"
              value={fixedCharge}
              onChange={(e) => setFixedCharge(e.target.value)}
              style={{
                padding: '0.75rem',
                border: fieldErrors.fixedCharge ? '1px solid #B91C1C' : '1px solid var(--color-border)',
                borderRadius: '4px',
              }}
              required
            />
            {fieldErrors.fixedCharge && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{fieldErrors.fixedCharge}</span>}
          </div>

          <div style={{
            padding: '1.25rem',
            borderRadius: '4px',
            border: '1px solid var(--color-border)',
            backgroundColor: shippingMode === 'weight_based' ? '#FFFFFF' : 'var(--color-bg-main)',
            display: 'flex',
            flexDirection: 'column',
            gap: '1rem',
          }}>
            <div style={{ fontWeight: 600, fontSize: '1rem' }}>
              Weight-Based Slab Configuration {shippingMode === 'weight_based' ? '(Required)' : '(Optional in Fixed Mode)'}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <label htmlFor="weightSlabG" style={{ fontWeight: 500 }}>
                Weight Slab Size (grams) {shippingMode === 'weight_based' ? '*' : ''}
              </label>
              <input
                id="weightSlabG"
                name="weightSlabG"
                type="number"
                step="0.001"
                min="0.001"
                placeholder="e.g. 500"
                value={weightSlabG}
                onChange={(e) => setWeightSlabG(e.target.value)}
                required={shippingMode === 'weight_based'}
                style={{
                  padding: '0.75rem',
                  border: fieldErrors.weightSlabG ? '1px solid #B91C1C' : '1px solid var(--color-border)',
                  borderRadius: '4px',
                }}
              />
              {fieldErrors.weightSlabG && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{fieldErrors.weightSlabG}</span>}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label htmlFor="firstSlabCharge" style={{ fontWeight: 500 }}>
                  First Slab Charge (₹) {shippingMode === 'weight_based' ? '*' : ''}
                </label>
                <input
                  id="firstSlabCharge"
                  name="firstSlabCharge"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="e.g. 60.00"
                  value={firstSlabCharge}
                  onChange={(e) => setFirstSlabCharge(e.target.value)}
                  required={shippingMode === 'weight_based'}
                  style={{
                    padding: '0.75rem',
                    border: fieldErrors.firstSlabCharge ? '1px solid #B91C1C' : '1px solid var(--color-border)',
                    borderRadius: '4px',
                  }}
                />
                {fieldErrors.firstSlabCharge && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{fieldErrors.firstSlabCharge}</span>}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label htmlFor="additionalSlabCharge" style={{ fontWeight: 500 }}>
                  Additional Slab Charge (₹) {shippingMode === 'weight_based' ? '*' : ''}
                </label>
                <input
                  id="additionalSlabCharge"
                  name="additionalSlabCharge"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="e.g. 40.00"
                  value={additionalSlabCharge}
                  onChange={(e) => setAdditionalSlabCharge(e.target.value)}
                  required={shippingMode === 'weight_based'}
                  style={{
                    padding: '0.75rem',
                    border: fieldErrors.additionalSlabCharge ? '1px solid #B91C1C' : '1px solid var(--color-border)',
                    borderRadius: '4px',
                  }}
                />
                {fieldErrors.additionalSlabCharge && <span style={{ color: '#B91C1C', fontSize: '0.875rem' }}>{fieldErrors.additionalSlabCharge}</span>}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '1rem' }}>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isPending}
              style={{ padding: '0.75rem 1.75rem', fontSize: '1rem' }}
            >
              {isPending ? 'Saving Settings...' : 'Save Settings'}
            </button>
          </div>
        </form>

        <div className="surface" style={{ padding: '2rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <h2 style={{ fontSize: '1.25rem', margin: 0, borderBottom: '1px solid var(--color-border)', paddingBottom: '0.75rem' }}>
            Interactive Shipping Preview
          </h2>
          <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
            Test how the currently entered settings calculate shipping for any combined shipment weight. Variant weights already represent one selling unit.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <label htmlFor="previewWeight" style={{ fontWeight: 500 }}>
              Sample Combined Shipment Weight (grams)
            </label>
            <input
              id="previewWeight"
              type="number"
              min="1"
              step="1"
              value={previewWeightInput}
              onChange={(e) => setPreviewWeightInput(e.target.value)}
              style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '4px' }}
            />
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {[100, 500, 501, 1000, 1500, 2000, 5000].map((w) => (
              <button
                key={w}
                type="button"
                className="btn btn-secondary"
                onClick={() => setPreviewWeightInput(String(w))}
                style={{ padding: '0.35rem 0.75rem', fontSize: '0.8125rem' }}
              >
                {w} g
              </button>
            ))}
          </div>

          <div style={{
            padding: '1.25rem',
            borderRadius: '4px',
            backgroundColor: 'var(--color-bg-cream)',
            border: '1px solid var(--color-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.5rem',
          }}>
            {previewResult.valid && previewResult.shippingCharge != null ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem' }}>
                  <span>Mode:</span>
                  <strong>{shippingMode === 'weight_based' ? 'Weight-Based' : 'Fixed'}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem' }}>
                  <span>Sample Weight:</span>
                  <strong>{formatWeightGrams(parsedPreviewWeight)}</strong>
                </div>
                {shippingMode === 'weight_based' && previewResult.slabCount != null && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem' }}>
                    <span>Calculated Slabs:</span>
                    <strong>
                      {previewResult.slabCount} {previewResult.slabCount === 1 ? 'slab' : 'slabs'} (
                      {parsedWeightSlab} g each)
                    </strong>
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '1.125rem', fontWeight: 700, borderTop: '1px solid var(--color-border)', paddingTop: '0.5rem', marginTop: '0.25rem', color: 'var(--color-primary)' }}>
                  <span>Estimated Shipping:</span>
                  <span>{formatCurrency(previewResult.shippingCharge)}</span>
                </div>
              </>
            ) : (
              <div style={{ color: '#92400E', fontSize: '0.875rem' }}>
                {previewResult.errorMessage || 'Enter valid settings and sample weight to preview.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
