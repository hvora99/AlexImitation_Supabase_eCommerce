'use server';

import { verifyAdminStatus } from '@/lib/admin';

export async function checkAdminStatus() {
  return await verifyAdminStatus();
}
