export const metadata = {
  title: 'About Us | Alex Imitation',
  description: 'Learn more about Alex Imitation, our mission, and our values.',
};

export default function AboutPage() {
  return (
    <>
      <h1 className="section-title">About Us</h1>
      <div style={{ color: 'var(--color-text-muted)', lineHeight: 1.8 }}>
        <p style={{ marginBottom: '1rem' }}>
          Welcome to Alex Imitation. We are dedicated to providing you with the best products, with a focus on dependability and customer service.
        </p>
        <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '1rem', borderRadius: '4px', fontSize: '0.875rem', marginTop: '2rem' }}>
          <strong>Note:</strong> Content requiring client approval. Please provide your business history, mission statement, and core values to be published here.
        </div>
      </div>
    </>
  );
}
