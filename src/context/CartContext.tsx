'use client';

import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { migrateLegacyCartAction } from '@/app/cart/actions';

export interface CartItem {
  productId: string;
  variantId: string;
  quantity: number;
}

interface CartContextType {
  cartItems: CartItem[];
  addToCart: (productId: string, variantId: string, quantity: number, maxStock: number) => void;
  updateQuantity: (variantId: string, quantity: number, maxStock: number) => void;
  removeFromCart: (variantId: string) => void;
  clearCart: () => void;
  cartCount: number;
  isHydrated: boolean;
  migrationMessages: string[];
  clearMigrationMessages: () => void;
  reconcileCart: (validItems: CartItem[], messages: string[]) => void;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

export function CartProvider({ children }: { children: ReactNode }) {
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [isHydrated, setIsHydrated] = useState(false);
  const [migrationMessages, setMigrationMessages] = useState<string[]>([]);

  useEffect(() => {
    async function hydrateCart() {
      try {
        const storedCart = localStorage.getItem('alex_imitation_cart');
        if (storedCart) {
          const parsed = JSON.parse(storedCart);

          if (parsed && typeof parsed === 'object' && parsed.version === 2 && Array.isArray(parsed.items)) {
            // Version 2 cart
            const validItems = parsed.items.filter((item: Record<string, unknown>) =>
              item && typeof item === 'object' &&
              typeof item.productId === 'string' &&
              typeof item.variantId === 'string' &&
              typeof item.quantity === 'number' &&
              item.quantity > 0
            ) as CartItem[];
            setCartItems(validItems);
          } else if (Array.isArray(parsed)) {
            // Legacy cart (v1)
            const legacyItems = parsed.filter(item =>
              item && typeof item === 'object' &&
              typeof item.productId === 'string' &&
              typeof item.quantity === 'number' &&
              item.quantity > 0
            );

            if (legacyItems.length > 0) {
              const { items: migratedItems, messages } = await migrateLegacyCartAction(legacyItems);
              setCartItems(migratedItems);
              if (messages.length > 0) {
                setMigrationMessages(messages);
              }
              // Save migrated cart immediately
              localStorage.setItem('alex_imitation_cart', JSON.stringify({ version: 2, items: migratedItems }));
            } else {
              setCartItems([]);
              localStorage.setItem('alex_imitation_cart', JSON.stringify({ version: 2, items: [] }));
            }
          }
        }
      } catch (e) {
        console.error('Failed to parse cart from local storage', e);
      } finally {
        setIsHydrated(true);
      }
    }

    hydrateCart();
  }, []);

  useEffect(() => {
    if (isHydrated) {
      localStorage.setItem('alex_imitation_cart', JSON.stringify({ version: 2, items: cartItems }));
    }
  }, [cartItems, isHydrated]);

  const addToCart = (productId: string, variantId: string, quantity: number, maxStock: number) => {
    if (quantity <= 0) return;

    setCartItems(prev => {
      const existingItemIndex = prev.findIndex(item => item.variantId === variantId);
      if (existingItemIndex >= 0) {
        const existingQuantity = prev[existingItemIndex].quantity;
        const newQuantity = Math.min(existingQuantity + quantity, maxStock);
        if (newQuantity === existingQuantity) return prev; // Avoid unnecessary re-render
        return prev.map((item, index) =>
          index === existingItemIndex ? { ...item, quantity: newQuantity } : item
        );
      } else {
        const newQuantity = Math.min(quantity, maxStock);
        if (newQuantity <= 0) return prev;
        return [...prev, { productId, variantId, quantity: newQuantity }];
      }
    });
  };

  const updateQuantity = (variantId: string, quantity: number, maxStock: number) => {
    if (quantity <= 0) {
      removeFromCart(variantId);
      return;
    }

    setCartItems(prev => prev.map(item => {
      if (item.variantId === variantId) {
        const newQuantity = Math.min(quantity, maxStock);
        return item.quantity === newQuantity ? item : { ...item, quantity: newQuantity };
      }
      return item;
    }));
  };

  const removeFromCart = (variantId: string) => {
    setCartItems(prev => prev.filter(item => item.variantId !== variantId));
  };

  const clearCart = () => {
    setCartItems([]);
  };

  const clearMigrationMessages = () => {
    setMigrationMessages([]);
  };

  const reconcileCart = (validItems: CartItem[], messages: string[]) => {
    setCartItems(validItems);
    if (messages.length > 0) {
      setMigrationMessages(prev => Array.from(new Set([...prev, ...messages])));
    }
  };

  const cartCount = cartItems.reduce((total, item) => total + item.quantity, 0);

  return (
    <CartContext.Provider value={{
      cartItems,
      addToCart,
      updateQuantity,
      removeFromCart,
      clearCart,
      cartCount,
      isHydrated,
      migrationMessages,
      clearMigrationMessages,
      reconcileCart
    }}>
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (context === undefined) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
