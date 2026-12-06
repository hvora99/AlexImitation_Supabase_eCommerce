export const metadata = {
  title: 'Contact Us | Alex Imitation',
  description: 'Get in touch with Alex Imitation customer support.',
};

export default function ContactPage() {
  return (
    <>
      <h1 className="section-title">Contact Us</h1>
      <div style={{ color: 'var(--color-text-muted)', lineHeight: 1.8 }}>
        <p style={{ marginBottom: '1rem' }}>
          We would love to hear from you. Please reach out to us using the contact details below.
        </p>
        <div style={{ backgroundColor: '#FEF3C7', color: '#92400E', padding: '1rem', borderRadius: '4px', fontSize: '0.875rem', marginTop: '2rem' }}>
          <strong>Note:</strong> Content requiring client approval. Please provide your official contact email, phone number, physical business address, and operating hours.
        </div>
      </div>
    </>
  );
}
