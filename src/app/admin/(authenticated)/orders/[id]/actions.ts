'use server';

import { requireAdminUser } from '@/lib/admin';
import { createClient } from '@/utils/supabase/server';
import { revalidatePath } from 'next/cache';

export async function updateOrderStatus(orderId: string, expectedStatus: string, newStatus: string, notes?: string) {
  await requireAdminUser();
  const supabase = await createClient();

  if (notes && notes.length > 1000) {
    return { error: 'Notes cannot exceed 1000 characters.' };
  }

  const { error } = await supabase.rpc('admin_update_order_status', {
    p_order_id: orderId,
    p_expected_status: expectedStatus,
    p_new_status: newStatus,
    p_notes: notes || null
  });

  if (error) {
    console.error('Update order status error:', error.message);
    if (error.message.includes('stale') || error.message.includes('expected status')) {
      return { error: 'Order status has changed. Please refresh the page.', refresh: true };
    }
    return { error: error.message };
  }

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath('/admin/orders');
  return { success: true };
}

export async function createShipment(orderId: string, expectedStatus: string, formData: FormData) {
  await requireAdminUser();
  const supabase = await createClient();

  const courier = formData.get('courier_company') as string;
  const trackingNumber = formData.get('tracking_number') as string;
  const trackingUrl = formData.get('tracking_url') as string;
  const estDelivery = formData.get('estimated_delivery_date') as string;
  const notes = formData.get('notes') as string;

  if (courier && courier.length > 150) return { error: 'Courier company cannot exceed 150 characters.' };
  if (trackingNumber && trackingNumber.length > 150) return { error: 'Tracking number cannot exceed 150 characters.' };
  if (trackingUrl && trackingUrl.length > 2048) return { error: 'Tracking URL cannot exceed 2048 characters.' };
  if (notes && notes.length > 1000) return { error: 'Notes cannot exceed 1000 characters.' };

  const validTrackingUrl = trackingUrl || null;
  if (validTrackingUrl) {
    try {
      const parsedUrl = new URL(validTrackingUrl);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { error: 'Tracking URL must be http or https.' };
      }
      if (parsedUrl.username || parsedUrl.password) {
        return { error: 'Tracking URL cannot contain credentials.' };
      }
    } catch {
      return { error: 'Invalid Tracking URL.' };
    }
  }

  const { error } = await supabase.rpc('admin_create_shipment', {
    p_order_id: orderId,
    p_expected_status: expectedStatus,
    p_courier_company: courier,
    p_tracking_number: trackingNumber,
    p_tracking_url: validTrackingUrl,
    p_estimated_delivery_date: estDelivery || null,
    p_notes: notes || null
  });

  if (error) {
    console.error('Create shipment error:', error.message);
    if (error.message.includes('stale') || error.message.includes('expected status')) {
      return { error: 'Order status has changed. Please refresh the page.', refresh: true };
    }
    return { error: error.message };
  }

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath('/admin/orders');
  return { success: true };
}

export async function updateShipmentDetails(orderId: string, expectedStatus: string, formData: FormData) {
  await requireAdminUser();
  const supabase = await createClient();

  const courier = formData.get('courier_company') as string;
  const trackingNumber = formData.get('tracking_number') as string;
  const trackingUrl = formData.get('tracking_url') as string;
  const estDelivery = formData.get('estimated_delivery_date') as string;
  const notes = formData.get('notes') as string;

  if (courier && courier.length > 150) return { error: 'Courier company cannot exceed 150 characters.' };
  if (trackingNumber && trackingNumber.length > 150) return { error: 'Tracking number cannot exceed 150 characters.' };
  if (trackingUrl && trackingUrl.length > 2048) return { error: 'Tracking URL cannot exceed 2048 characters.' };
  if (notes && notes.length > 1000) return { error: 'Notes cannot exceed 1000 characters.' };

  const validTrackingUrl = trackingUrl || null;
  if (validTrackingUrl) {
    try {
      const parsedUrl = new URL(validTrackingUrl);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { error: 'Tracking URL must be http or https.' };
      }
      if (parsedUrl.username || parsedUrl.password) {
        return { error: 'Tracking URL cannot contain credentials.' };
      }
    } catch {
      return { error: 'Invalid Tracking URL.' };
    }
  }

  const { error } = await supabase.rpc('admin_update_shipment_details', {
    p_order_id: orderId,
    p_expected_status: expectedStatus,
    p_courier_company: courier,
    p_tracking_number: trackingNumber,
    p_tracking_url: validTrackingUrl,
    p_estimated_delivery_date: estDelivery || null,
    p_notes: notes || null
  });

  if (error) {
    console.error('Update shipment error:', error.message);
    if (error.message.includes('stale') || error.message.includes('expected status')) {
      return { error: 'Order status has changed. Please refresh the page.', refresh: true };
    }
    return { error: error.message };
  }

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath('/admin/orders');
  return { success: true };
}

export async function markOrderDelivered(orderId: string, expectedStatus: string, formData: FormData) {
  await requireAdminUser();
  const supabase = await createClient();

  const notes = formData.get('notes') as string;

  if (notes && notes.length > 1000) {
    return { error: 'Notes cannot exceed 1000 characters.' };
  }

  const { error } = await supabase.rpc('admin_mark_delivered', {
    p_order_id: orderId,
    p_expected_status: expectedStatus,
    p_notes: notes || null
  });

  if (error) {
    console.error('Mark delivered error:', error.message);
    if (error.message.includes('stale') || error.message.includes('expected status')) {
      return { error: 'Order status has changed. Please refresh the page.', refresh: true };
    }
    return { error: error.message };
  }

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath('/admin/orders');
  return { success: true };
}
