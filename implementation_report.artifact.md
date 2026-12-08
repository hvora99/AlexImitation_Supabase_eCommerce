# Phase 13C.2 Wholesale Purchase Management Report

## 1. Database Migrations
- Created `0019_wholesale_purchase_management.sql`.
- Added `moq`, `quantity_increment`, `unit_of_sale`, and `pieces_per_unit` fields directly to the `product_variants` table.
- Added `product_variant_price_tiers` with uniquely enforced unique rules mapping `(variant_id, min_quantity)` for bulk price thresholds.
- Snapshot added `unit_of_sale_snapshot` and `pieces_per_unit_snapshot` to `order_items` schema.
- Added V3 RPCs (`create_simple_product_with_variant_v3`, `update_simple_product_and_variant_v3`, `save_variable_product_v3`) enforcing tier constraints, price thresholds and updating the newly created fields natively.
- Re-adjusted `initiate_checkout` inside the database to fetch dynamic applicable tier pricing and strictly enforce MOQ & quantity increment requirements.

## 2. Customer Application Modifications
- **Product Detail Component (`ProductDetailClient.tsx`)**: Re-built logic to handle dynamic bulk tier boundaries. Sub-total automatically drops into a lower price bracket if enough are placed into cart. Included boundary constraints in quantity inputs to prevent arbitrary amounts outside `quantity_increment`.
- **Product Cards (`ProductCard.tsx`)**: Modified cards to clearly display minimum quantities (`moq`) and sale types. Dynamic "Add to Cart" button respects availability above `moq`.
- **Shopping Cart (`CartClient.tsx`)**: Refactored subtotal and UI loop to process each cart item with bulk increments and effective unit price checking.

## 3. Admin App Layout Replacement (Variant Editor UI)
- Migrated legacy horizontal variant table in `ProductsClient.tsx` to **Expandable Variant Cards**.
- Preserved legacy attribute definitions, Add Variant buttons, and generated auto-SKUs.
- Form states mapped directly inside `variants` mapping with new `expandedVariantIds` array for "Expand All" / "Collapse All" using random ID identifiers on unsaved items mapping.
- Each variant card includes dedicated modules for "Pricing & Inventory", "Shipping Information", "Wholesale Purchase Rules", and "Bulk Pricing Tiers" sections.

## 4. Tests
- Created `wholesale.test.mjs` applying test boundary logic covering Tier evaluation algorithms alongside Valid Quantity boundary inputs.
- Validated all types with ESLint (`npx eslint src/`) and a full `next build` returning `Compiled Successfully`.