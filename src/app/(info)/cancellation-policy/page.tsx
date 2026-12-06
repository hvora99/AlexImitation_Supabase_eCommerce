export const metadata = {
  title: 'Cancellation Policy | Alex Imitation',
  description: 'Cancellation Policy for Alex Imitation.',
};

export default function CancellationPolicyPage() {
  return (
    <>
      <h1 className="section-title">Cancellation Policy</h1>
      <div style={{ color: 'var(--color-text-muted)', lineHeight: 1.8 }}>
        <p style={{ marginBottom: '1rem' }}>
          We understand that sometimes you may need to cancel an order.
        </p>
        <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '1rem', borderRadius: '4px', fontSize: '0.875rem', marginTop: '2rem' }}>
          <strong>Note:</strong> Content requiring client approval. Please provide your exact cancellation windows, conditions, and process.
        </div>
      </div>
    </>
  );
}
