'use server';

import { createClient } from '@/utils/supabase/server';
import { revalidatePath } from 'next/cache';

export async function markAsRead(notificationId: string) {
  const supabase = await createClient();
  const { error } = await supabase.rpc('mark_notification_as_read', { notification_id: notificationId });

  if (error) {
    return { error: error.message };
  }

  revalidatePath('/account/notifications');
  revalidatePath('/account');
  return { success: true };
}

export async function markAllAsRead() {
  const supabase = await createClient();
  const { error } = await supabase.rpc('mark_all_notifications_as_read');

  if (error) {
    return { error: error.message };
  }

  revalidatePath('/account/notifications');
  revalidatePath('/account');
  return { success: true };
}
