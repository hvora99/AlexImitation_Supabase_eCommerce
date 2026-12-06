# Supabase Integration Documentation

This directory contains the foundational integration for Supabase into the Alex Imitation Next.js project.

## 1. Database Schema
The database is structured to support a small wholesale e-commerce business. The initial migration file `migrations/0000_initial_schema.sql` creates the following tables:
- `categories`
- `products`
- `product_images`
- `profiles`
- `addresses`
- `orders` (supports both authenticated and guest checkouts)
- `order_items` (stores snapshots of price, name, and sku at time of purchase)
- `payments`

### Object Mapping (Database to TypeScript)
The PostgreSQL database uses `snake_case` while the Next.js frontend uses `camelCase` (as defined in `src/types/product.ts`). When querying data with the Supabase client, you will map these properties. For example:
- `category_id` ➔ `categoryId`
- `compare_at_price` ➔ `compareAtPrice`
- `stock_quantity` ➔ `stockQuantity`
- `is_active` ➔ `isActive`
- `image_urls` ➔ (Combined from relational `product_images` table via joins/views in future queries)

## 2. Security & RLS (Row Level Security)
Row Level Security is enabled on all tables to ensure data safety.
- **Public access** is strictly limited to `SELECT` operations on `categories`, `products`, and `product_images` where `is_active = true`.
- **Customer access** is scoped so that authenticated users (`auth.uid()`) can only `SELECT` and `UPDATE` their own `profiles`, `addresses`, `orders`, and `payments`.
- **Guest access** for orders should be handled securely on the server-side, preventing unauthenticated clients from searching arbitrary order records.

### Admin Authorization
Admin functionality is strictly secured using a dedicated `admin_users` table and a `is_admin()` checking function.
**We do not trust client-supplied role values (e.g., `is_admin` booleans) in JWT metadata sent directly from the client.**

To provision an initial administrator:
1. Since the `admin_users` table has no client insert policies, you must insert the first admin manually.
2. Go to the Supabase Dashboard > SQL Editor.
3. Run the following command with your admin's User ID (retrieved from Authentication > Users):
   ```sql
   INSERT INTO admin_users (id) VALUES ('your-auth-user-uuid');
   ```
4. Once provisioned, this user automatically bypasses standard read/write limits on categories, products, orders, and payments due to the `is_admin(auth.uid())` RLS checks.

## 3. Product Storage Bucket
For storing product photos, do not save binaries in the database. Instead:
1. Log in to your Supabase Dashboard.
2. Navigate to **Storage** and ensure your bucket is named: `product-images`.
3. The bucket is intentionally kept **Private** to prevent unauthorized scraping or direct hotlinking.
4. Execute the SQL migration `migrations/0001_storage_policies.sql` to strictly enforce admin-only control over the files. This policy uses the `public.is_admin(auth.uid())` function to verify authorization.

> [!WARNING]  
> **PostgreSQL Permissive Policy Behavior:** PostgreSQL evaluates permissive policies using a boolean `OR`. The `0001_storage_policies.sql` migration creates four strict administrative rules. However, because we cannot audit your live remote state, **you must ensure no other permissive policies on `storage.objects` grant write or read access to the `product-images` bucket.** If a broad remote policy exists, it will stack with ours and bypass these restrictions.

### Image Display Strategy
Because the bucket is private, the Next.js storefront cannot use `supabase.storage.from(...).getPublicUrl()`. The future application will securely display images using the following approach:

1. **Metadata Reading:** The storefront reads image metadata records from the PostgreSQL `product_images` table. RLS ensures it only receives metadata for `is_active` products.
2. **Server-Side Validation:** A trusted Next.js API Route or Server Action receives a request for an image path. **Crucially, the endpoint must validate that the requested image path actually belongs to an active product in the database.** It must never sign arbitrary storage paths supplied by a caller.
3. **Signed URL Generation:** Only after successful validation does the server-side code use the Supabase **Service Role Key** (which is strictly kept out of browser-facing code) to call `createSignedUrl(...)` or securely stream the image binary.
4. **Short-Lived Expiration & Refreshing:** The signed URLs are generated with a short expiration time. The application must not persist these expiring signed URLs permanently in PostgreSQL. Instead, they are generated on the fly during Server-Side Rendering (SSR) or refreshed dynamically by the client when rendering the page.

### Understanding Storage vs. Database Security Risks
It is important to distinguish between database metadata and actual binary storage objects:
- The database policy (`CREATE POLICY "Public can view active product images" ON product_images`) only prevents the public from querying the *metadata* (like URLs and alt text) of inactive products.
- **A database policy alone does not prevent direct storage downloads.** If the storage bucket were public, anyone who guessed or found the URL could download the binary image.
- Because the `product-images` bucket is **Private** and its `SELECT` policy is restricted strictly to administrators, the actual binary blobs are fully protected. Only a trusted server holding the Service Role Key can bypass this to generate a Signed URL after validating the product is active.

### Administrator Upload Readiness
Administrator login and upload UI are not yet implemented. 
**Important:** Upload operations require a verified authenticated administrator. Before testing file uploads (either via the Supabase Dashboard or future admin tooling), you must securely provision an admin user by manually inserting their UUID into the `admin_users` table (as described in Section 2 above).

## 4. Usage
Currently, the Supabase browser and server clients are set up in `src/utils/supabase/client.ts` and `src/utils/supabase/server.ts`. No mock products have been injected, and the existing Native CSS storefront continues to operate independently while the backend foundation takes shape.
