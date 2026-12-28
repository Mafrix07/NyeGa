-- ====================================================================
-- MIGRATION NYEGA : verrouillage de check_and_increment_rate_limit
-- PostgreSQL accorde EXECUTE à PUBLIC par défaut : le REVOKE précédent, limité à
-- anon et authenticated, laissait la fonction appelable par n'importe quel client
-- (réinitialisation de son quota IA ou épuisement de celui d'un autre étudiant).
-- ====================================================================

REVOKE EXECUTE ON FUNCTION public.check_and_increment_rate_limit(UUID, INT, INTERVAL)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_increment_rate_limit(UUID, INT, INTERVAL)
    TO service_role;
