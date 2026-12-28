-- ====================================================================
-- MIGRATION NYEGA : répartition du budget par catégorie
-- Ex. {"Alimentation": 20000, "Transport": 10000}. NULL = répartition proposée par défaut.
-- La colonne suit les politiques RLS déjà actives sur budgets.
-- ====================================================================

ALTER TABLE public.budgets
    ADD COLUMN IF NOT EXISTS category_allocations JSONB
    CHECK (category_allocations IS NULL OR jsonb_typeof(category_allocations) = 'object');

GRANT SELECT (category_allocations), UPDATE (category_allocations) ON public.budgets TO authenticated;

NOTIFY pgrst, 'reload schema';
