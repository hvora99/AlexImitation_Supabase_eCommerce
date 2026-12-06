export const metadata = {
  title: 'Terms and Conditions | Alex Imitation',
  description: 'Terms and Conditions for Alex Imitation.',
};

export default function TermsPage() {
  return (
    <>
      <h1 className="section-title">Terms and Conditions</h1>
      <div style={{ color: 'var(--color-text-muted)', lineHeight: 1.8 }}>
        <p style={{ marginBottom: '1rem' }}>
          By accessing and using this website, you accept and agree to be bound by the terms and provision of this agreement.
        </p>
        <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '1rem', borderRadius: '4px', fontSize: '0.875rem', marginTop: '2rem' }}>
          <strong>Note:</strong> Content requiring client approval. Please provide your officially reviewed Terms and Conditions document.
        </div>
      </div>
    </>
  );
}
