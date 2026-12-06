import { Metadata } from 'next';
import CartClient from './CartClient';

export const metadata: Metadata = {
  title: 'Shopping Cart | Alex Imitation',
  description: 'Review your cart items.',
};

export const instant = false;

export default function CartPage() {
  return (
    <div className="container" style={{ padding: '2rem 1rem' }}>
      <h1 className="section-title">Shopping Cart</h1>
      <CartClient />
    </div>
  );
}
