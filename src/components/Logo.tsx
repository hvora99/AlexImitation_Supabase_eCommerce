import Image from 'next/image';
import Link from 'next/link';

export default function Logo() {
  return (
    <Link href="/" className="logo-link" aria-label="Alex Imitation Home">
      <div className="logo-container" style={{ display: 'flex', alignItems: 'center', height: '100%' }}>
        <Image
          src="/images/brand/alex-imitation-logo.png"
          alt="Alex Imitation Logo"
          width={180}
          height={60}
          style={{ objectFit: 'contain', maxHeight: '100%' }}
          priority
        />
        <span className="sr-only">Alex Imitation</span>
      </div>
    </Link>
  );
}
