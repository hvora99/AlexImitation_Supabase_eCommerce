'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/utils/supabase/server';
import { requireAdminUser } from '@/lib/admin';
import {
  parseAdminShippingSettingsFromRpc,
  validateShippingSettingsInput,
  type AdminShippingSettings,
} from '@/lib/shipping';

export async function updateShippingSettingsAction(formData: FormData): Promise<{
  success?: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
  settings?: AdminShippingSettings;
}> {
  try {
    await requireAdminUser();

    const expectedVersionRaw = String(formData.get('expectedVersion') ?? '');
    const expectedVersion = Number(expectedVersionRaw);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      return { error: 'Invalid configuration version. Please reload the page and try again.' };
    }

    const shippingMode = String(formData.get('shippingMode') ?? '');
    const fixedChargeRaw = String(formData.get('fixedCharge') ?? '');
    const weightSlabGRaw = String(formData.get('weightSlabG') ?? '');
    const firstSlabChargeRaw = String(formData.get('firstSlabCharge') ?? '');
    const additionalSlabChargeRaw = String(formData.get('additionalSlabCharge') ?? '');

    const { errors, parsed } = validateShippingSettingsInput({
      shippingMode,
      fixedChargeRaw,
      weightSlabGRaw,
      firstSlabChargeRaw,
      additionalSlabChargeRaw,
    });

    if (Object.keys(errors).length > 0 || !parsed) {
      return {
        fieldErrors: errors,
        error: 'Please correct the highlighted shipping settings fields.',
      };
    }

    const supabase = await createClient();
    const { data, error } = await supabase.rpc('update_shipping_settings', {
      p_expected_version: expectedVersion,
      p_shipping_mode: parsed.shippingMode,
      p_fixed_charge: parsed.fixedCharge,
      p_weight_slab_g: parsed.weightSlabG,
      p_first_slab_charge: parsed.firstSlabCharge,
      p_additional_slab_charge: parsed.additionalSlabCharge,
    });

    if (error) {
      return { error: error.message };
    }

    revalidatePath('/admin/shipping');
    revalidatePath('/cart');
    revalidatePath('/checkout');

    return {
      success: true,
      settings: parseAdminShippingSettingsFromRpc(data),
    };
  } catch (e: unknown) {
    if (
      e &&
      typeof e === 'object' &&
      'digest' in e &&
      typeof e.digest === 'string' &&
      e.digest.startsWith('NEXT_REDIRECT')
    ) {
      throw e;
    }
    console.error('Error updating shipping settings:', e);
    return { error: 'An unexpected error occurred while saving shipping settings.' };
  }
}
