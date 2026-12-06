export const metadata = {
  title: 'Return and Refund Policy | Alex Imitation',
  description: 'Return and Refund Policy for Alex Imitation.',
};

export default function ReturnPolicyPage() {
  return (
    <>
      <h1 className="section-title">Return and Refund Policy</h1>
      <div style={{ color: 'var(--color-text-muted)', lineHeight: 1.8 }}>
        <p style={{ marginBottom: '1rem' }}>
          We want you to be completely satisfied with your purchase.
        </p>
        <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '1rem', borderRadius: '4px', fontSize: '0.875rem', marginTop: '2rem' }}>
          <strong>Note:</strong> Content requiring client approval. Please provide your return eligibility criteria, timeframes, refund processing times, and conditions.
        </div>
      </div>
    </>
  );
}
