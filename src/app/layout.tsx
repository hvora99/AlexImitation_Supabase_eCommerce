import type { Metadata, Viewport } from "next";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import { CartProvider } from "@/context/CartContext";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'https://www.aleximitation.com'),
  title: "Alex Imitation | Wholesale Prices for Everyday Needs",
  description: "Wholesale e-commerce store for imitation jewellery, keychains, kitchenware, gifts, home essentials, and everyday products.",
  openGraph: {
    title: 'Alex Imitation',
    description: 'Wholesale Prices for Everyday Needs',
    url: '/',
    siteName: 'Alex Imitation',
    locale: 'en_IN',
    type: 'website',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "name": "Alex Imitation",
    "url": process.env.NEXT_PUBLIC_SITE_URL || 'https://www.aleximitation.com',
    "logo": `${process.env.NEXT_PUBLIC_SITE_URL || 'https://www.aleximitation.com'}/icon.png`,
  };

  return (
    <html lang="en">
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body>
        <CartProvider>
          <Header />
          <main>{children}</main>
          <Footer />
        </CartProvider>
      </body>
    </html>
  );
}
