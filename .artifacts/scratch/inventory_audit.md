# Alex Imitation – Inventory and Checkout Architecture Audit

## 1. Relevant File Paths

**Product Management:**
- `src/app/admin/products/ProductsClient.tsx`
- `src/app/admin/products/actions.ts`
- `supabase/migrations/0004_product_sku_sequence.sql`

**Cart System:**
- `src/context/CartContext.tsx`
- `src/app/cart/CartClient.tsx`
- `src/app/cart/actions.ts`

**Checkout System:**
- `src/app/checkout/actions.ts`
- `src/app/checkout/CheckoutClient.tsx`

**Storefront:**
- `src/app/products/[slug]/ProductDetailClient.tsx`
- `src/components/ProductCard.tsx`
- `src/lib/data.tsx`

**Database Schema:**
- `supabase/migrations/0000_initial_schema.sql`

---

## 2. Existing Cart Architecture

- **Data Structure:** The cart manages state as an array of `CartItem` objects: `{ productId: string, quantity: number }`.
- **Persistence:** Items are stored entirely on the client-side via `localStorage` using the key `alex_imitation_cart`. There is no server-side cart or database persistence for active sessions.
- **Quantities:** Supports multiple quantities via `updateQuantity` but strictly limits it to `Math.min(item.quantity, product.stockQuantity)` upon render or checkout.
- **Pricing:** Prices are **not** snapshotted in `localStorage`. The cart dynamically fetches real-time prices (and `stockQuantity`) from the database via `getProductsByIds` in `src/lib/data.tsx`.

---

## 3. Existing Checkout and Order Creation Flow

- **Flow Validation:** `src/app/checkout/actions.ts` accepts the address and cart payload. It retrieves the server's source of truth for products via `getProductsByIds`.
- **Pre-flight Checks:** It iterates through cart items validating `quantity > 0`, `isActive == true`, and `quantity <= product.stockQuantity`. It calculates the `subtotal` securely on the server.
- **Halted Order Creation:** The checkout flow deliberately halts **before** processing any inserts. It returns an explicit stop-check error: 
  > *"Order creation halted: Safe e-commerce transactions require a PostgreSQL RPC to atomically decrement stock and create the order records..."*

---

## 4. Does Stock Currently Deduct?

**No.** Because order creation is structurally halted pending a PostgreSQL RPC migration, stock is never deducted. 

---

## 5. Is Stock Restored After Cancellation?

**No.** Because orders cannot currently be placed, there is no admin Order Management UI, and no cancellation flow or stock restoration logic exists.

---

## 6. Every place where `stock_quantity` is read or updated

- **Database:** Defined as `INTEGER NOT NULL` on `products`.
- **Backend Reads (`src/lib/data.tsx`):**
  - `getActiveProducts()`
  - `getActiveProductBySlug()`
  - `getProductsByIds()`
- **Admin Updates (`src/app/admin/products/actions.ts`):** 
  - `saveProduct` parses it from `FormData` and updates the `products` table directly.
- **Admin UI (`src/app/admin/products/ProductsClient.tsx`):** 
  - Displays inside the product table.
  - Edited in `<input name="stockQuantity" />`.
- **Storefront Validations:**
  - `src/app/products/[slug]/ProductDetailClient.tsx`: Determines the "In Stock/Out of Stock" UI badge and bounds the maximum value of the quantity input field.
  - `src/components/ProductCard.tsx`: Disables the "Add to Cart" button if `< 1`.
  - `src/app/cart/CartClient.tsx`: Math bounding limits in `subtotal` calculation and UI quantity adjustments.
  - `src/app/checkout/actions.ts`: Checkout pre-flight validation blocks purchase if `quantity > stock_quantity`.

---

## 7. Every place where product SKU and price are used

- **Price:**
  - Used in all storefront components for display.
  - Used securely inside `src/app/checkout/actions.ts` to accumulate the total amount (client-submitted prices are ignored).
  - Stored dynamically in JS context; historically intended for `purchase_price` column in `order_items`.
- **SKU:**
  - **Generation:** Managed exclusively by PostgreSQL function `generate_next_sku()` (`migrations/0004_product_sku_sequence.sql`) which generates `ALEX[YYMM][4-digits]`.
  - **Reads:** Displayed in the storefront `ProductDetailClient.tsx` footer, and the admin product list.
  - **Snapshots:** The DB schema allocates `product_sku_snapshot` in `order_items` for historical tracking.

---

## 8. Compatibility Risks for Product Variants

Introducing a `product_variants` table fundamentally disrupts the 1:1 Product-to-SKU/Price/Stock relationship:
1. **Cart Context:** `localStorage` currently keys exclusively by `productId`. Adding variants requires cart items to be keyed by `variantId` (or a combination of both).
2. **Pricing and Stock Location:** The codebase heavily relies on `product.price` and `product.stockQuantity`. These fields will become obsolete or represent "baseline" values if migrated to the variant level.
3. **Database SKU Constraints:** Migration 0004 assumes `sku` lives on the `products` table and assigns the default generator directly to it. If `sku` moves to `product_variants`, the generator function must be remapped.
4. **Checkout Integrity:** `getProductsByIds` must be updated to explicitly join and resolve prices based on the selected variant, otherwise the backend will validate against the wrong stock count.

---

## 9. Recommended Minimal Code Changes for Future Variant Support

1. **Database:** Create `product_variants` table (`id`, `product_id`, `sku`, `price`, `stock_quantity`, `attributes`). Drop/deprecate these columns from `products`.
2. **SKU Generator Migration:** Remap `ALTER TABLE public.products ALTER COLUMN sku DROP DEFAULT` and apply the `generate_next_sku()` default to `product_variants.sku`.
3. **Cart Interface Update:** Modify `CartItem` interface in `CartContext.tsx` to `{ productId: string, variantId: string, quantity: number }`.
4. **Fetch Logic Layer:** Rewrite `src/lib/data.tsx` queries to join `product_variants`. Ensure the frontend maps the selected variant's price and stock instead of the parent product.
5. **Admin UI Refactoring:** Split the `ProductsClient.tsx` form. The primary form handles Product metadata, while a nested dynamic array form manages the creation/editing of associated variants.