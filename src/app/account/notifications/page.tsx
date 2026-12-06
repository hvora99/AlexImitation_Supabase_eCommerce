import { connection } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import NotificationClient from './NotificationClient';
import Link from 'next/link';
import { redirect } from 'next/navigation';

export const metadata = {
  title: 'Notifications | My Account',
};

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ page?: string }> | { page?: string } }) {
  await connection();
  const resolvedParams = await searchParams;
  const page = parseInt(resolvedParams?.page || '1', 10);
  const limit = 20;
  const offset = (page - 1) * limit;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login');
  }

  const { data: notifications, count: totalCount } = await supabase
    .from('customer_notifications')
    .select('*, order_id', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  const { count: unreadCount } = await supabase
    .from('customer_notifications')
    .select('id', { count: 'exact', head: true })
    .is('read_at', null);

  const totalPages = totalCount ? Math.ceil(totalCount / limit) : 1;

  return (
    <div>
      <NotificationClient notifications={notifications || []} unreadCount={unreadCount || 0} />

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', gap: '1rem', marginTop: '2rem' }}>
          {page > 1 ? (
            <Link href={`/account/notifications?page=${page - 1}`} className="btn btn-outline" style={{ textDecoration: 'none' }}>
              Previous
            </Link>
          ) : (
            <button className="btn btn-outline" disabled style={{ opacity: 0.5 }}>Previous</button>
          )}

          <span style={{ display: 'flex', alignItems: 'center' }}>
            Page {page} of {totalPages}
          </span>

          {page < totalPages ? (
            <Link href={`/account/notifications?page=${page + 1}`} className="btn btn-outline" style={{ textDecoration: 'none' }}>
              Next
            </Link>
          ) : (
            <button className="btn btn-outline" disabled style={{ opacity: 0.5 }}>Next</button>
          )}
        </div>
      )}
    </div>
  );
}

export const instant = false;
