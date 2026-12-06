import React from 'react';

export interface Category {
  id: string;
  slug: string;
  title: string;
  description: string;
  icon: React.ReactNode;
  imageUrl?: string;
}

export const CATEGORIES: Category[] = [
  {
    id: "cat_jewellery",
    title: "Imitation Jewellery",
    slug: "imitation-jewellery",
    description: "High-quality designs at bulk prices.",
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="8"></circle><circle cx="12" cy="12" r="3"></circle></svg>
  },
  {
    id: "cat_keychains",
    title: "Keychains",
    slug: "sample-keychain",
    description: "Trendy and custom keychains.",
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="15.5" cy="8.5" r="5.5"></circle><path d="M11.64 12.36L4 20h4v-4h4v-4l1.36-1.36"></path></svg>,
    imageUrl: "/images/categories/category02.png"
  },
  {
    id: "cat_etinity",
    title: "Etinity Stationery",
    slug: "jjj",
    description: "Lunch boxes, compass boxes and stationery.",
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="15.5" cy="8.5" r="5.5"></circle><path d="M11.64 12.36L4 20h4v-4h4v-4l1.36-1.36"></path></svg>,
    imageUrl: "/images/categories/category01.png"
  },
  {
    id: "cat_kitchenware",
    title: "Kitchenware",
    slug: "kitchenware",
    description: "Essential tools for every kitchen.",
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 8h14"></path><path d="M7 8v8a4 4 0 0 0 8 0V8"></path><path d="M12 2v2"></path><path d="M15 2v2"></path><path d="M9 2v2"></path></svg>
  },
  {
    id: "cat_gifts",
    title: "Gifts & Accessories",
    slug: "gifts-accessories",
    description: "Perfect items for all occasions.",
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="8" width="18" height="14" rx="2"></rect><path d="M12 5a3 3 0 1 0-3 3"></path><path d="M15 8a3 3 0 1 0-3-3"></path><path d="M12 8v14"></path><path d="M3 15h18"></path></svg>
  },
  {
    id: "cat_home",
    title: "Home Essentials",
    slug: "home-essentials",
    description: "Everyday items for home and living.",
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>
  },
  {
    id: "cat_everyday",
    title: "More Everyday Items",
    slug: "more-everyday-items",
    description: "Miscellaneous goods for daily use.",
    icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
  }
];
