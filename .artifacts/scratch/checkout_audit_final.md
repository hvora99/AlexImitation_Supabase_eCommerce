# Checkout & Inventory Implementation Specification Audit (Final)

## A. Exact Current Checkout Flow (File Paths)

1. **Client Submission**: `src/app/checkout/CheckoutClient.tsx`
   - Gathers form data (shipping address, user details).
   - Maps `cartItems` from React Context and passes them to the server action.
2. **Server Validation**: `src/app/checkout/actions.ts`
   - Validates address input.
   - Cross-checks client cart items against server-side truths via `getProductsByIds`.
   - Validates active status, positive quantities, positive pricing, and ensures `quantity <= product.stockQuantity`.
3. **Execution Halt**: `src/app/checkout/actions.ts`
   - Explicitly returns a hard stop error: `"Order creation halted: Safe e-commerce transactions require a PostgreSQL RPC to atomically decrement stock and create the order records."`
   - No DB records (orders, payments, order_items) are currently being inserted.

---

## B & C. Proposed SQL RPC Signatures, Parameters & Returns

### 1. `create_checkout_and_reserve_stock`
- **Parameters:**
  - `p_idempotency_key` (UUID): To prevent duplicate checkouts on retry.
  - `p_profile_id` (UUID): The authenticated user ID (can be NULL for guests).
  - `p_guest_email` (TEXT): Guest checkout email.
  - `p_shipping_address` (JSONB): Formatted address data to insert/link in `addresses`.
  - `p_billing_address` (JSONB): Formatted address data to insert/link in `addresses`.
  - `p_items` (JSONB): Array `[{ variant_id: UUID, quantity: INT }]`.
- **Returns:** `order_id` (UUID), `total_amount` (NUMERIC)
- **Logic:** Executes a `SELECT ... FOR UPDATE` lock on required variants. Validates sufficient stock. Deducts `stock_quantity` (reserving it). Inserts into `orders` (status: 'pending') and `order_items`. Inserts records into `inventory_movements` (type: 'reservation').

### 2. `create_gateway_payment_record`
- **Parameters:**
  - `p_order_id` (UUID): The order created above.
  - `p_provider` (TEXT): e.g., `'razorpay'`.
  - `p_provider_reference` (TEXT): The Razorpay Order ID.
  - `p_amount` (NUMERIC): Must exactly match the order total.
- **Returns:** `payment_id` (UUID)
- **Logic:** Inserts a row into `payments` table with `status = 'pending'`.

### 3. `confirm_payment_and_deduct_stock`
- **Parameters:**
  - `p_provider_reference` (TEXT): Razorpay Order ID.
  - `p_provider_payment_id` (TEXT): Razorpay Payment ID.
- **Returns:** `success` (BOOLEAN)
- **Logic:** Idempotently checks if payment is already 'successful'. Updates `payments` status to 'successful' and sets the `provider_reference` to the payment ID. Updates `orders` status to 'processing'. Marks `inventory_movements` reservation as 'fulfilled'.

### 4. `release_expired_reservation`
- **Parameters:**
  - `p_order_id` (UUID)
- **Returns:** `success` (BOOLEAN)
- **Logic:** Validates order is still 'pending' and older than the timeout threshold (e.g., 15 minutes). Increments variant `stock_quantity`. Inserts `inventory_movements` (type: 'release'). Updates `orders.status` to 'cancelled'. Updates `payments.status` to 'failed'.

### 5. `cancel_order_and_restore_stock`
- **Parameters:**
  - `p_order_id` (UUID)
  - `p_admin_id` (UUID) - For auditing the user who executed the cancellation.
- **Returns:** `success` (BOOLEAN)
- **Logic:** For 'processing' orders, updates `orders.status` to 'cancelled' and `payments.status` to 'refunded'. Restores variant `stock_quantity` using a locking read. Inserts `inventory_movements` (type: 'restoration').

---

## D. Idempotency and Concurrency Strategy

- **Idempotency**: Implement a unique `idempotency_key` column on the `orders` table. When the user loads the checkout page, a UUID is generated client-side. Submitting the form twice passes the same UUID; the RPC catches the `UNIQUE` constraint violation and gracefully returns the existing `order_id` instead of duplicating deductions.
- **Concurrency**: Inside `create_checkout_and_reserve_stock` and `cancel_order_and_restore_stock`, PostgreSQL must use `SELECT ... FOR UPDATE` when reading `stock_quantity`. This row-level lock forces concurrent transactions attempting to buy the exact same variant to process sequentially, preventing negative stock (overselling).

---

## E. Payment Webhook Verification and Retry Handling

- **Verification**: A new Next.js Route Handler (e.g., `src/app/api/webhooks/razorpay/route.ts`) must be created. It must compute the HMAC SHA256 signature using the raw request body and the Razorpay Webhook Secret, and strictly compare it against the `x-razorpay-signature` header before invoking RPCs.
- **Retries**: Webhooks can fire concurrently with the user's browser returning to the success URL. The `confirm_payment_and_deduct_stock` RPC must handle this by silently returning `SUCCESS` if `payments.status` is already 'successful'.
- If the RPC fails (e.g., database timeout), the webhook endpoint must return a `500` status, signaling Razorpay to utilize its exponential backoff retry mechanism.

---

## F. Expired Reservation and Late Payment Recovery Strategy

- **Expiration Automation**: Use Supabase `pg_cron` (if enabled) or an external chron job service (e.g., Vercel Cron) to hit a secured API endpoint every 5 minutes. This endpoint calls `release_expired_reservation` for any 'pending' order older than 15 minutes.
- **Late Payment Collision**: If a user completes a payment *after* the cron job has released their reservation, the Razorpay webhook will fire for a 'cancelled' order. The `confirm_payment_and_deduct_stock` RPC must detect this conflict. It should attempt to re-deduct the stock. If stock is now insufficient, it flags the order as `'paid_but_unfulfilled'` (needs to be added to ENUM) and alerts the administrator to issue a manual refund or backorder.

---

## G. Exact Application Files That Will Need Modification

1. `package.json` (Needs `razorpay` Node SDK installed).
2. `src/app/checkout/actions.ts` (Implement Razorpay order creation and RPC integrations).
3. `src/app/checkout/CheckoutClient.tsx` (Mount Razorpay modal via window injection).
4. `src/lib/data.tsx` (Cart hydration logic must be updated for variants).
5. `src/app/api/webhooks/razorpay/route.ts` (Requires new file creation).
6. `src/app/admin/products/actions.ts` & `ProductsClient.tsx` (Must be refactored from flat product logic to nested variant management).

---

## H. Missing Information or Design Conflicts Discovered

1. **Schema Conflict (Variant ID vs Product ID):** The existing `order_items` table references `product_id`. Once variants are introduced, this must reference `variant_id` (or both).
2. **Missing Columns:** The `orders` table lacks an `idempotency_key` column required for robust e-commerce checkout.
3. **Identity Tracking Gap:** `placeOrderAction` doesn't read the Supabase Auth session. It purely reads `FormData` strings. This must be updated to securely fetch `auth.getUser()` so that `profile_id` is reliably passed to the checkout RPC.
4. **Missing Inventory Movement Table:** The `0000_initial_schema.sql` lacks an `inventory_movements` table, which was requested in the spec. Migration 0005 will need to create this for audit logging.
5. **Payment Provider Constraints:** The `payments` table lacks `amount_captured` and `refund_status` logic, which is crucial for Razorpay partial refunds or delayed captures.