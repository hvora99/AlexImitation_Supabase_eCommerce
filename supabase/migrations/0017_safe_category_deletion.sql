BEGIN;

ALTER TABLE public.products
    DROP CONSTRAINT products_category_id_fkey,
    ADD CONSTRAINT products_category_id_fkey
        FOREIGN KEY (category_id)
        REFERENCES public.categories(id)
        ON DELETE RESTRICT;

COMMIT;