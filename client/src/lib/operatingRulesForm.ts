export function emptyOperatingRulesForm() {
  return {
    version: "V1.0",
    effectiveDate: new Date().toISOString().split("T")[0],
    reviewDate: "",
    nextReviewDate: "",
    objectives: "",
    structure: "",
    roles: "",
    meetingFrequency: "",
    quorum: "",
    decisionMaking: "",
    communication: "",
    caseHandling: "",
    confidentiality: "",
    amendments: "",
    signatures: "",
    changeDescription: "",
  };
}

export type OperatingRulesForm = ReturnType<typeof emptyOperatingRulesForm>;
export type OperatingRulesErrors = Partial<Record<keyof OperatingRulesForm, string>>;

export function operatingRuleIdFromSearch(search: string): number | null {
  const params = new URLSearchParams(search);
  for (const key of ["edit", "id"]) {
    const raw = params.get(key);
    if (raw && /^[1-9]\d*$/.test(raw)) {
      const id = Number(raw);
      if (Number.isSafeInteger(id)) return id;
    }
  }
  return null;
}

function dateField(value: unknown): string {
  if (!value) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString().slice(0, 10);
  return typeof value === "string" ? value.slice(0, 10) : "";
}

export function operatingRulesFormFromRule(rule: Record<string, unknown>): OperatingRulesForm {
  const form = emptyOperatingRulesForm();
  for (const field of Object.keys(form) as Array<keyof OperatingRulesForm>) {
    if (typeof rule[field] === "string") form[field] = rule[field] as string;
  }
  form.effectiveDate = dateField(rule.effectiveDate);
  form.reviewDate = dateField(rule.reviewDate);
  form.nextReviewDate = dateField(rule.nextReviewDate);
  form.changeDescription = "";
  return form;
}

export function validateOperatingRulesForm(form: OperatingRulesForm): OperatingRulesErrors {
  const errors: OperatingRulesErrors = {};
  if (!form.version.trim() || form.version.length > 10) errors.version = "La versión debe tener entre 1 y 10 caracteres";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.effectiveDate)) errors.effectiveDate = "Indique una fecha de vigencia válida";
  if (form.objectives.trim().length < 50) errors.objectives = "El objetivo debe tener al menos 50 caracteres";
  for (const field of ["structure", "roles", "meetingFrequency", "quorum", "decisionMaking", "communication", "caseHandling", "confidentiality", "signatures"] as const) {
    if (!form[field].trim()) errors[field] = "Este campo es obligatorio";
  }
  return errors;
}

export function operatingRulesPayload(form: OperatingRulesForm) {
  return {
    ...form,
    // MySQL DATE no admite cadenas vacías. Omitir únicamente fechas opcionales.
    reviewDate: form.reviewDate || undefined,
    nextReviewDate: form.nextReviewDate || undefined,
  };
}

export function operatingRulesDraftKey(userId: number | undefined, ruleId: number | null): string | null {
  if (!Number.isSafeInteger(userId) || (userId ?? 0) <= 0) return null;
  if (ruleId !== null && (!Number.isSafeInteger(ruleId) || ruleId <= 0)) return null;
  return `nom035:operating-rules:draft:v1:user:${userId}:rule:${ruleId ?? "new"}`;
}

export function readOperatingRulesDraft(storage: Pick<Storage, "getItem">, key: string): OperatingRulesForm | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (draft?.version !== 1 || draft?.scope !== key || !draft.form || typeof draft.form !== "object") return null;
    const form = emptyOperatingRulesForm();
    for (const field of Object.keys(form) as Array<keyof OperatingRulesForm>) {
      if (typeof draft.form[field] !== "string") return null;
      form[field] = draft.form[field];
    }
    return form;
  } catch {
    return null;
  }
}

export function writeOperatingRulesDraft(storage: Pick<Storage, "setItem">, key: string, form: OperatingRulesForm): void {
  storage.setItem(key, JSON.stringify({ version: 1, scope: key, form }));
}

export type CommitteeApproverMember = {
  userId: number | null;
  userName: string | null;
  userEmail?: string | null;
  isActive: boolean;
};

export function operatingRulesApproverOptions(members: readonly CommitteeApproverMember[] = []) {
  const seen = new Set<number>();
  return members.flatMap(member => {
    if (!member.isActive || !Number.isSafeInteger(member.userId) || (member.userId ?? 0) <= 0 || seen.has(member.userId!)) return [];
    seen.add(member.userId!);
    return [{ userId: member.userId!, userName: member.userName || member.userEmail || `Usuario ${member.userId}` }];
  });
}
