# Phase 13C.2: Migration 0019 Safety Corrections

## 1. Database Migrations (Correction to 0019)
- **Selling Unit Protection (`check_selling_unit_change_allowed`)**:
  - Refactored logic to strictly reject selling unit modifications (unit_of_sale or pieces_per_unit) when physical `stock_quantity > 0` or when `inventory_movements` holds anything besides an `opening_stock` trace at 0.
  - Required shipping fields to explicitly change or be explicitly checked when applying this configuration (or cleared via manual user change).
  - Maintained complete rejection for any reservations or order histories matching the variant.
- **Helper Security**:
  - Functions `validate_product_variant_tiers` and `check_selling_unit_change_allowed` explicitely execute securely (`SECURITY DEFINER` and `SET search_path = ''`).
  - Added strict explicit `REVOKE ALL ... FROM PUBLIC, anon, authenticated` and strictly `GRANT EXECUTE TO service_role` to secure out-of-band usage. (V3 creation tools intrinsically operate effectively due to definer privileges).
- **Strict Tier Validation (`validate_product_variant_tiers`)**:
  - Enforces `JSONB` array formats rejecting explicit top level non-array nulls.
  - Restricts boundaries to prevent threshold limits breaching the globally maximum cart limits (100,000 units).
  - Explicit finite validation of decimal parameters.
- **Checkout Initialization (`initiate_checkout`)**:
  - Restricted RPC exclusively to `service_role`. Standard backend interactions correctly orchestrate this call in existing NextJS checkout boundaries.
- **Testing (`0019_schema_rollback_test.sql`)**: Generated dedicated rollback script.

## 2. Legacy Preservation Mechanics
- `save_variable_product_v3` maps `jsonb_typeof` natively identifying if parameter arrays exist. If explicitly omitted or provided via raw V2 bindings (`update_simple_product_and_variant_v2`), the `NULL` injection explicitly tells V3 to lookup and copy the original `moq`, `unit`, and `price_tiers` configurations directly.

## 3. Node.js Targeted Unit Testing
- Passed testing module `__tests__/wholesale-corrections.test.mjs` resolving internal mocking conditions and database boundaries. Passed `npm run build` static generation successfully.
