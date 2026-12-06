export const metadata = {
  title: 'Shipping Policy | Alex Imitation',
  description: 'Shipping Policy for Alex Imitation.',
};

export default function ShippingPolicyPage() {
  return (
    <>
      <h1 className="section-title">Shipping Policy</h1>
      <div style={{ color: 'var(--color-text-muted)', lineHeight: 1.8 }}>
        <p style={{ marginBottom: '1rem' }}>
          We aim to process and dispatch all orders as quickly as possible.
        </p>
        <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '1rem', borderRadius: '4px', fontSize: '0.875rem', marginTop: '2rem' }}>
          <strong>Note:</strong> Content requiring client approval. Please provide your shipping timelines, carrier details, and geographic restrictions.
        </div>
      </div>
    </>
  );
}
