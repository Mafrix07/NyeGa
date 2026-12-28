-- ====================================================================
-- MIGRATION NYEGA : alignement du dépôt sur la base de production
-- Fonctions, triggers et contraintes repris de l'export du 27/12/2026.
-- Déjà en place en production : sert à recréer une base neuve, après schema.sql.
-- Non présents dans l'export, donc déduits du code : le type des colonnes
-- closed_at / closing_* et la définition de l'index budgets_one_active_per_user.
-- ====================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1. CYCLE DE VIE DES BUDGETS
ALTER TABLE public.budgets
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS closing_leftover BIGINT,
    ADD COLUMN IF NOT EXISTS closing_overspend BIGINT;

CREATE UNIQUE INDEX IF NOT EXISTS budgets_one_active_per_user
    ON public.budgets (user_id) WHERE status = 'active';

-- 2. CONTRAINTES
DO $do$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budgets_monthly_amount_positive' AND conrelid = 'public.budgets'::regclass) THEN
        ALTER TABLE public.budgets ADD CONSTRAINT budgets_monthly_amount_positive
            CHECK ((monthly_amount > (0)::numeric));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budgets_status_check' AND conrelid = 'public.budgets'::regclass) THEN
        ALTER TABLE public.budgets ADD CONSTRAINT budgets_status_check
            CHECK ((status = ANY (ARRAY['active'::text, 'closed'::text])));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_budgets_closed_at_iff_closed' AND conrelid = 'public.budgets'::regclass) THEN
        ALTER TABLE public.budgets ADD CONSTRAINT chk_budgets_closed_at_iff_closed
            CHECK ((((status = 'closed'::text) AND (closed_at IS NOT NULL)) OR ((status <> 'closed'::text) AND (closed_at IS NULL))));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_budgets_closing_leftover_gte0' AND conrelid = 'public.budgets'::regclass) THEN
        ALTER TABLE public.budgets ADD CONSTRAINT chk_budgets_closing_leftover_gte0
            CHECK ((closing_leftover >= 0));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_budgets_closing_overspend_gte0' AND conrelid = 'public.budgets'::regclass) THEN
        ALTER TABLE public.budgets ADD CONSTRAINT chk_budgets_closing_overspend_gte0
            CHECK ((closing_overspend >= 0));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_budgets_period_order' AND conrelid = 'public.budgets'::regclass) THEN
        ALTER TABLE public.budgets ADD CONSTRAINT chk_budgets_period_order
            CHECK ((period_end >= period_start));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'excl_budgets_no_overlap' AND conrelid = 'public.budgets'::regclass) THEN
        ALTER TABLE public.budgets ADD CONSTRAINT excl_budgets_no_overlap
            EXCLUDE USING gist (user_id WITH =, daterange(period_start, period_end, '[]'::text) WITH &&);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'caisse_movements_check' AND conrelid = 'public.caisse_movements'::regclass) THEN
        ALTER TABLE public.caisse_movements ADD CONSTRAINT caisse_movements_check
            CHECK ((((type = 'leftover'::text) AND (amount > 0)) OR ((type = 'withdrawal'::text) AND (amount < 0)) OR (type = 'adjustment'::text)));
    END IF;
END $do$;

-- 3. FONCTIONS
CREATE OR REPLACE FUNCTION public.budgets_no_past_period()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.period_end < (now() AT TIME ZONE 'Africa/Lome')::date THEN
    RAISE EXCEPTION 'La période du budget est déjà terminée';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.expenses_no_closed_period()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Changer seulement la catégorie ou la description reste autorisé
  IF TG_OP = 'UPDATE'
     AND NEW.expense_date IS NOT DISTINCT FROM OLD.expense_date
     AND NEW.amount       IS NOT DISTINCT FROM OLD.amount THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.budgets b
    WHERE b.user_id = NEW.user_id AND b.status = 'closed'
      AND NEW.expense_date BETWEEN b.period_start AND b.period_end
  ) THEN
    RAISE EXCEPTION 'Cette période est terminée, choisis une date plus récente.';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.close_expired_budgets()
 RETURNS TABLE(closed_budget_id uuid, leftover_amount bigint, overspend_amount bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'Africa/Lome')::date;
  b       record;
  v_spent bigint;
  v_rest  bigint;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Non authentifié'; END IF;

  -- Deux appels simultanés du même utilisateur passent l'un après l'autre
  PERFORM pg_advisory_xact_lock(hashtextextended('close_budgets:' || v_uid::text, 0));

  FOR b IN
    SELECT * FROM public.budgets
    WHERE user_id = v_uid AND status = 'active' AND period_end < v_today
    ORDER BY period_end
    FOR UPDATE
  LOOP
    SELECT COALESCE(round(sum(amount)), 0)::bigint INTO v_spent
    FROM public.expenses
    WHERE user_id = v_uid
      AND expense_date BETWEEN b.period_start AND b.period_end;

    v_rest := round(b.monthly_amount)::bigint - v_spent;

    UPDATE public.budgets
    SET status = 'closed',
        closed_at = now(),
        closing_leftover  = GREATEST(v_rest, 0),
        closing_overspend = GREATEST(-v_rest, 0),
        updated_at = now()
    WHERE id = b.id;

    IF v_rest > 0 THEN
      INSERT INTO public.caisse_movements (user_id, amount, type, budget_id, note)
      VALUES (v_uid, v_rest, 'leftover', b.id, 'Reste du budget')
      ON CONFLICT DO NOTHING;
    END IF;

    closed_budget_id := b.id;
    leftover_amount  := GREATEST(v_rest, 0);
    overspend_amount := GREATEST(-v_rest, 0);
    RETURN NEXT;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.caisse_balance()
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(sum(amount), 0)::bigint
  FROM public.caisse_movements
  WHERE user_id = (select auth.uid());
$function$;

CREATE OR REPLACE FUNCTION public.withdraw_from_caisse(p_amount bigint, p_note text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_balance bigint;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Non authentifié'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Montant invalide'; END IF;

  -- Verrou par utilisateur : deux retraits simultanés ne peuvent pas dépasser le solde
  PERFORM pg_advisory_xact_lock(hashtextextended('caisse:' || v_uid::text, 0));

  SELECT COALESCE(sum(amount), 0) INTO v_balance
  FROM public.caisse_movements WHERE user_id = v_uid;

  IF p_amount > v_balance THEN RAISE EXCEPTION 'Solde insuffisant'; END IF;

  INSERT INTO public.caisse_movements (user_id, amount, type, note)
  VALUES (v_uid, -p_amount, 'withdrawal', left(p_note, 200));

  RETURN v_balance - p_amount;
END $function$;

CREATE OR REPLACE FUNCTION public.delete_user_account()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Non authentifié';
  END IF;

  DELETE FROM public.caisse_movements WHERE user_id = v_uid;
  DELETE FROM public.expenses         WHERE user_id = v_uid;
  DELETE FROM public.category_rules   WHERE user_id = v_uid;
  DELETE FROM public.categories       WHERE user_id = v_uid;
  DELETE FROM public.budgets          WHERE user_id = v_uid;
  DELETE FROM public.rate_limits      WHERE user_id = v_uid;
  DELETE FROM public.profiles         WHERE id = v_uid;

  -- Suppression du compte lui-même (e-mail, connexion)
  DELETE FROM auth.users WHERE id = v_uid;
END;
$function$;

-- 4. TRIGGERS
DROP TRIGGER IF EXISTS trg_budgets_no_past_period ON public.budgets;
CREATE TRIGGER trg_budgets_no_past_period BEFORE INSERT ON public.budgets FOR EACH ROW EXECUTE FUNCTION public.budgets_no_past_period();

DROP TRIGGER IF EXISTS trg_expenses_no_closed_period ON public.expenses;
CREATE TRIGGER trg_expenses_no_closed_period BEFORE INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.expenses_no_closed_period();

-- 5. DROITS D'EXÉCUTION
REVOKE EXECUTE ON FUNCTION public.close_expired_budgets() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_expired_budgets() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.caisse_balance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caisse_balance() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.withdraw_from_caisse(BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_from_caisse(BIGINT, TEXT) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.delete_user_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_user_account() TO authenticated;
