import Link from 'next/link';

export const instant = false;

export default function NotFound() {
  return (
    <div className="container section-padding text-center">
      <h2>Not Found</h2>
      <p>Could not find requested resource</p>
      <Link href="/" className="btn btn-primary" style={{ marginTop: '1rem' }}>Return Home</Link>
    </div>
  );
}
