import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { TermsAcceptanceModal } from "@/components/TermsAcceptanceModal";

/** Único propietario del modal; la aceptación siempre procede del backend. */
export function TermsGuard() {
  const { user, loading } = useAuth();
  const { data: termsData, isLoading } = trpc.terms.hasAccepted.useQuery(
    undefined,
    {
      enabled: !!user && !loading,
    }
  );

  if (loading || !user || isLoading || termsData?.accepted !== false)
    return null;

  return (
    <TermsAcceptanceModal
      key={user.id}
      open
      onAccepted={() => {
        // El modal invalida terms.hasAccepted tras terms.accept; no cerrar
        // mediante estado local antes de recibir la confirmación del backend.
      }}
    />
  );
}
