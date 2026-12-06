import { useEffect, useState } from "react";
import {
  operatingRulesDraftKey,
  readOperatingRulesDraft,
  writeOperatingRulesDraft,
  type OperatingRulesForm,
} from "@/lib/operatingRulesForm";

export function useOperatingRulesDraft({ userId, ruleId, active, form, baseline, ownerId }: {
  userId: number | undefined;
  ruleId: number | null;
  active: boolean;
  form: OperatingRulesForm;
  baseline: OperatingRulesForm;
  ownerId: number | undefined;
}) {
  const key = operatingRulesDraftKey(userId, ruleId);
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline);
  const [status, setStatus] = useState("");
  const canSave = active && ownerId === userId && !!key;

  useEffect(() => {
    setStatus("");
    if (!canSave || !dirty || !key) return;
    setStatus("Guardando...");
    const timer = window.setTimeout(() => {
      try {
        writeOperatingRulesDraft(window.localStorage, key, form);
        setStatus("Guardado");
      } catch {
        setStatus("No se pudo guardar el borrador en este navegador");
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [canSave, dirty, key, form]);

  useEffect(() => {
    if (!canSave || !dirty || !key) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      try {
        writeOperatingRulesDraft(window.localStorage, key, form);
      } catch {
        // El aviso nativo sigue protegiendo los cambios aunque Storage falle.
      }
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [canSave, dirty, key, form]);

  const recover = (targetRuleId: number | null) => {
    const targetKey = operatingRulesDraftKey(userId, targetRuleId);
    if (!targetKey) return null;
    try {
      return readOperatingRulesDraft(window.localStorage, targetKey);
    } catch {
      return null;
    }
  };

  const clear = () => {
    if (!key || ownerId !== userId) return;
    try {
      window.localStorage.removeItem(key);
    } catch {
      setStatus("No se pudo eliminar el borrador de este navegador");
    }
  };

  return { dirty, status, recover, clear };
}
