import { connection } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import ProfileForm from './ProfileForm';

export const metadata = {
  title: 'My Profile | Alex Imitation',
};

export default async function ProfilePage() {
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  return (
    <div className="surface" style={{ padding: '2rem' }}>
      <h1 className="section-title" style={{ fontSize: '1.75rem', marginBottom: '1.5rem' }}>My Profile</h1>

      <ProfileForm initialName={profile?.full_name || ''} email={user.email || ''} />
    </div>
  );
}

export const instant = false;
