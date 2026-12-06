// @vitest-environment happy-dom
import * as React from "react";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CommitteeOperatingRules from "../client/src/pages/CommitteeOperatingRules";
import ApprovalWorkflow from "../client/src/components/ApprovalWorkflow";
import {
  emptyOperatingRulesForm,
  operatingRuleIdFromSearch,
  operatingRulesApproverOptions,
  operatingRulesDraftKey,
  operatingRulesFormFromRule,
  operatingRulesPayload,
  readOperatingRulesDraft,
  validateOperatingRulesForm,
  writeOperatingRulesDraft,
} from "../client/src/lib/operatingRulesForm";

// Solo límites locales unit/runtime: no servidor, base de datos, HTTP ni servicios externos.
const harness = vi.hoisted(() => ({
  user: { id: 707, name: "Aprobadora Runtime" } as { id: number; name: string } | null,
  rules: [] as any[],
  members: [] as any[],
  selectedQueries: [] as number[],
  approvalStatus: { approvals: [] as any[], summary: { total: 0, signed: 0, allApproved: false } },
  mutate: {} as Record<string, ReturnType<typeof vi.fn>>,
  options: {} as Record<string, any>,
  refetch: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("@/lib/trpc", () => {
  const query = (getData: (...args: any[]) => unknown) => ({
    useQuery: (...args: any[]) => ({ data: getData(...args), refetch: harness.refetch, isLoading: false }),
  });
  const mutation = (name: string) => ({
    useMutation: (options: any) => {
      harness.options[name] = options;
      return { mutate: harness.mutate[name], isPending: false };
    },
  });
  return {
    trpc: {
      auth: { me: query(() => harness.user) },
      useUtils: () => ({ committeeOperatingRules: {
        getById: { invalidate: harness.invalidate }, list: { invalidate: harness.invalidate },
      } }),
      committee: { list: query(() => harness.members) },
      committeeOperatingRules: {
        list: query(() => harness.rules),
        getById: query((input, options) => {
          if (!options?.enabled) return undefined;
          harness.selectedQueries.push(input.id);
          return harness.rules.find(rule => rule.id === input.id);
        }),
        listVersions: query(() => []), getVersion: query(() => undefined), compareVersions: query(() => undefined),
        getApprovalStatus: query(() => harness.approvalStatus),
        ...Object.fromEntries(["create", "update", "generatePDF", "restoreVersion", "approve", "requestApprovals", "signApproval", "rejectApproval"].map(name => [name, mutation(name)])),
      },
      operatingRulesTemplates: { list: query(() => []), createFromTemplate: mutation("createFromTemplate") },
    },
  };
});
vi.mock("@/components/VersionComparison", () => ({ default: () => null }));
vi.mock("@/components/OperatingRulesTimeline", () => ({ OperatingRulesTimeline: () => null }));
vi.mock("@/components/SearchOperatingRules", () => ({ SearchOperatingRules: () => null }));
vi.mock("@/lib/toasts", () => ({ showSuccessToast: vi.fn(), showErrorToast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// Adaptador nativo de Select como límite UI unitario; ApprovalWorkflow conserva su lógica real.
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: any) => createElement("select", { value, onChange: (event: any) => onValueChange(event.target.value) }, createElement("option", { value: "" }, "Seleccionar"), children),
  SelectContent: ({ children }: any) => createElement(React.Fragment, null, children),
  SelectItem: ({ value, children }: any) => createElement("option", { value }, children),
  SelectTrigger: () => null,
  SelectValue: () => null,
}));
vi.mock("@/components/DigitalSignaturePad", () => ({
  default: ({ onSignatureComplete }: any) => createElement("button", { onClick: () => onSignatureComplete("data:image/png;base64,runtime-only") }, "Confirmar Firma Runtime"),
}));

const validObjectives = "Objetivos completos de prevención y atención de riesgos psicosociales para el funcionamiento del comité.";
function validForm() {
  const form = emptyOperatingRulesForm();
  form.objectives = validObjectives;
  form.signatures = "[]";
  for (const field of ["structure", "roles", "meetingFrequency", "quorum", "decisionMaking", "communication", "caseHandling", "confidentiality"] as const) form[field] = `Contenido válido para ${field}`;
  return form;
}
function rule(id: number) {
  return { ...validForm(), id, version: `R${id}`, effectiveDate: new Date("2026-12-01T00:00:00Z"), status: "draft", creatorName: "Autora Runtime" };
}
function input(id: string) { return document.getElementById(id) as HTMLInputElement; }
function fill(id: string, value: string) { fireEvent.change(input(id), { target: { value } }); }
function openNew() {
  render(createElement(CommitteeOperatingRules));
  fireEvent.click(screen.getByRole("button", { name: "Nueva Base de Funcionamiento", exact: true }));
  expect(input("objectives")).toBeVisible();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  window.history.replaceState({}, "", "http://localhost:3000/committee-operating-rules");
  harness.user = { id: 707, name: "Aprobadora Runtime" };
  harness.rules = [];
  harness.members = [{ id: 12, userId: 707, userName: "Aprobadora Runtime", isActive: true }];
  harness.selectedQueries = [];
  harness.approvalStatus = { approvals: [], summary: { total: 0, signed: 0, allApproved: false } };
  harness.options = {};
  harness.mutate = Object.fromEntries(["create", "update", "generatePDF", "restoreVersion", "approve", "requestApprovals", "signApproval", "rejectApproval", "createFromTemplate"].map(name => [name, vi.fn()]));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("rules: navegación y formulario runtime", () => {
  it.each(["edit", "id"])("?%s selecciona y muestra el detalle real del registro", parameter => {
    harness.rules = [rule(93), rule(94)];
    window.history.replaceState({}, "", `http://localhost:3000/committee-operating-rules?${parameter}=94`);
    render(createElement(CommitteeOperatingRules));
    expect(screen.getByText("Bases de Funcionamiento - R94", { exact: true })).toBeVisible();
    expect(screen.queryByText("Bases de Funcionamiento - R93", { exact: true })).toBeNull();
    expect(harness.selectedQueries).toContain(94);
    expect(harness.mutate.update).not.toHaveBeenCalled();
  });

  it("rechaza IDs inválidos y conserva IDs dinámicos positivos", () => {
    for (const search of ["?id=0", "?id=-2", "?edit=NaN", "?edit=1.1", "?id=9007199254740992"]) expect(operatingRuleIdFromSearch(search)).toBeNull();
    expect(operatingRuleIdFromSearch("?edit=9281")).toBe(9281);
    expect(operatingRuleIdFromSearch("?id=5827")).toBe(5827);
  });

  it("valida objetivos en tiempo real, pinta error accesible y lo retira al corregir", () => {
    openNew();
    fill("objectives", "Texto corto");
    expect(screen.getByText(/debe tener al menos 50 caracteres/)).toBeVisible();
    expect(input("objectives")).toHaveClass("border-red-500");
    expect(input("objectives")).toHaveAttribute("aria-invalid", "true");
    fill("objectives", validObjectives);
    expect(screen.queryByText(/debe tener al menos 50 caracteres/)).toBeNull();
    expect(input("objectives")).not.toHaveClass("border-red-500");
    expect(input("objectives")).toHaveAttribute("aria-invalid", "false");
  });

  it("mínimo 50 cuenta texto útil y bloquea creación incompleta sin API", () => {
    expect(validateOperatingRulesForm({ ...validForm(), objectives: "x".repeat(49) }).objectives).toMatch(/50/);
    expect(validateOperatingRulesForm({ ...validForm(), objectives: "x".repeat(50) })).toEqual({});
    expect(validateOperatingRulesForm({ ...validForm(), objectives: " ".repeat(55) }).objectives).toMatch(/50/);
    openNew();
    fireEvent.click(screen.getByRole("button", { name: "Crear", exact: true }));
    expect(screen.getByText("Revise los campos indicados antes de guardar")).toBeVisible();
    expect(harness.mutate.create).not.toHaveBeenCalled();
  });

  it("envía contenido válido y omite fechas opcionales vacías; borra borrador sólo al éxito", async () => {
    openNew();
    const form = validForm();
    for (const field of ["version", "objectives", "structure", "roles", "meetingFrequency", "quorum", "decisionMaking", "communication", "caseHandling", "confidentiality", "signatures"] as const) fill(field, form[field]);
    const key = operatingRulesDraftKey(707, null)!;
    writeOperatingRulesDraft(localStorage, key, form);
    fireEvent.click(screen.getByRole("button", { name: "Crear", exact: true }));
    expect(harness.mutate.create).toHaveBeenCalledWith(operatingRulesPayload(form));
    await act(async () => harness.options.create.onError(new Error("Fallo local de guardado")));
    expect(screen.getByText("Fallo local de guardado")).toBeVisible();
    expect(localStorage.getItem(key)).not.toBeNull();
    await act(async () => harness.options.create.onSuccess({ success: true, id: 528 }));
    expect(localStorage.getItem(key)).toBeNull();
    expect(screen.queryByText("Crear Bases de Funcionamiento", { exact: true })).toBeNull();
  });

  it("Cancelar permite continuar sin perder contenido y descartar elimina borrador sin mutar", () => {
    openNew();
    fill("objectives", validObjectives);
    const key = operatingRulesDraftKey(707, null)!;
    writeOperatingRulesDraft(localStorage, key, { ...emptyOperatingRulesForm(), objectives: validObjectives });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar", exact: true }));
    const dialog = screen.getByRole("alertdialog", { name: "¿Descartar cambios?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Continuar editando" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(input("objectives")).toHaveValue(validObjectives);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar", exact: true }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Descartar cambios", exact: true }));
    expect(input("objectives")).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    expect(harness.mutate.create).not.toHaveBeenCalled();
  });

  it("Escape también confirma y Ctrl+S valida durante creación", () => {
    openNew();
    fill("objectives", "Corto");
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(harness.mutate.create).not.toHaveBeenCalled();
    expect(screen.getByText("Revise los campos indicados antes de guardar")).toBeVisible();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("alertdialog", { name: "¿Descartar cambios?" })).toBeVisible();
  });

  it("autoguarda realmente en local y recupera al remontar sin escrituras de API", async () => {
    vi.useFakeTimers();
    openNew();
    fill("objectives", validObjectives);
    expect(screen.getByText("Guardando...", { exact: true })).toBeVisible();
    await act(async () => { vi.advanceTimersByTime(1100); });
    expect(screen.getByText("Guardado", { exact: true })).toBeVisible();
    const key = operatingRulesDraftKey(707, null)!;
    expect(readOperatingRulesDraft(localStorage, key)?.objectives).toBe(validObjectives);
    cleanup();
    openNew();
    expect(input("objectives")).toHaveValue(validObjectives);
    expect(screen.getByText("Borrador recuperado", { exact: true })).toBeVisible();
    expect(harness.mutate.create).not.toHaveBeenCalled();
    expect(harness.mutate.update).not.toHaveBeenCalled();
  });

  it("beforeunload protege cambios y Storage bloqueado no informa Guardado", async () => {
    vi.useFakeTimers();
    openNew();
    fill("objectives", validObjectives);
    const blockedStorage = { setItem: () => { throw new Error("Storage bloqueado"); } };
    vi.spyOn(window, "localStorage", "get").mockReturnValue(blockedStorage as unknown as Storage);
    await act(async () => { vi.advanceTimersByTime(1100); });
    expect(screen.getByText("No se pudo guardar el borrador en este navegador")).toBeVisible();
    expect(screen.queryByText("Guardado", { exact: true })).toBeNull();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("aísla borradores por usuario y base; cambiar sesión no revela el anterior", () => {
    const otherKey = operatingRulesDraftKey(909, null)!;
    writeOperatingRulesDraft(localStorage, otherKey, { ...validForm(), objectives: "Contenido privado de otra persona" });
    const view = render(createElement(CommitteeOperatingRules));
    fireEvent.click(screen.getByRole("button", { name: "Nueva Base de Funcionamiento", exact: true }));
    expect(input("objectives")).toHaveValue("");
    expect(operatingRulesDraftKey(707, 98)).not.toBe(operatingRulesDraftKey(707, null));
    fill("objectives", validObjectives);
    harness.user = { id: 909, name: "Otra persona" };
    view.rerender(createElement(CommitteeOperatingRules));
    expect(input("objectives")).toBeNull();
    expect(screen.queryByDisplayValue(validObjectives)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Nueva Base de Funcionamiento", exact: true }));
    expect(input("objectives")).toHaveValue("Contenido privado de otra persona");
    expect(localStorage.getItem(operatingRulesDraftKey(707, null)!)).toBeNull();
  });

  it("edición normaliza Date y recupera únicamente el borrador de esa base", () => {
    harness.rules = [rule(93)];
    window.history.replaceState({}, "", "http://localhost:3000/committee-operating-rules?id=93");
    writeOperatingRulesDraft(localStorage, operatingRulesDraftKey(707, 94)!, { ...validForm(), objectives: "No corresponde a esta base" });
    render(createElement(CommitteeOperatingRules));
    fireEvent.click(screen.getByRole("button", { name: "Editar", exact: true }));
    expect(input("effectiveDate")).toHaveValue("2026-12-01");
    expect(input("objectives")).toHaveValue(validObjectives);
    expect(operatingRulesFormFromRule(rule(93)).effectiveDate).toBe("2026-12-01");
    fireEvent.click(screen.getByRole("button", { name: "Guardar Cambios", exact: true }));
    expect(harness.mutate.update).toHaveBeenCalledWith({ id: 93, ...operatingRulesPayload(operatingRulesFormFromRule(rule(93))) });
  });

  it("cambiar querystring no mueve el borrador ni el guardado de una edición a otra base", async () => {
    vi.useFakeTimers();
    harness.rules = [rule(93), rule(94)];
    window.history.replaceState({}, "", "http://localhost:3000/committee-operating-rules?id=93");
    render(createElement(CommitteeOperatingRules));
    fireEvent.click(screen.getByRole("button", { name: "Editar", exact: true }));
    fill("objectives", validObjectives + " Modificación local de la base 93.");
    await act(async () => {
      window.history.pushState({}, "", "/committee-operating-rules?id=94");
    });
    await act(async () => { vi.advanceTimersByTime(1100); });
    expect(readOperatingRulesDraft(localStorage, operatingRulesDraftKey(707, 93)!)?.objectives).toContain("base 93");
    expect(localStorage.getItem(operatingRulesDraftKey(707, 94)!)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Guardar Cambios", exact: true }));
    expect(harness.mutate.update).toHaveBeenCalledWith(expect.objectContaining({ id: 93 }));
  });

  it("rechaza borradores corruptos, de otro scope o sin identidad", () => {
    expect(operatingRulesDraftKey(undefined, null)).toBeNull();
    expect(operatingRulesDraftKey(0, null)).toBeNull();
    const key = operatingRulesDraftKey(707, null)!;
    localStorage.setItem(key, "no JSON");
    expect(readOperatingRulesDraft(localStorage, key)).toBeNull();
    localStorage.setItem(key, JSON.stringify({ version: 1, scope: "otra persona", form: validForm() }));
    expect(readOperatingRulesDraft(localStorage, key)).toBeNull();
    localStorage.setItem(key, JSON.stringify({ version: 1, scope: key, form: { objectives: "incompleto" } }));
    expect(readOperatingRulesDraft(localStorage, key)).toBeNull();
  });
});

describe("rules: aprobaciones con identidad de usuario", () => {
  it("selección muestra userName y envía userId dinámico distinto del membership.id", () => {
    render(createElement(ApprovalWorkflow, { operatingRuleId: 381, operatingRuleVersion: "R381" }));
    fireEvent.click(screen.getByRole("button", { name: "Solicitar Aprobaciones", exact: true }));
    const dialog = screen.getByRole("dialog", { name: "Solicitar Aprobaciones", exact: true });
    const userSelect = within(dialog).getAllByRole("combobox")[0];
    expect(within(userSelect).getByRole("option", { name: "Aprobadora Runtime", exact: true })).toHaveValue("707");
    fireEvent.change(userSelect, { target: { value: "707" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Enviar Solicitudes" }));
    expect(harness.mutate.requestApprovals).toHaveBeenCalledWith({
      operatingRuleId: 381,
      approvers: [{ approverId: 707, approverRole: "president", approverRoleDescription: undefined, approvalOrder: 1 }],
      deadline: undefined,
    });
  });

  it("no ofrece membresías inactivas ni usa membership.id como alternativa", () => {
    expect(operatingRulesApproverOptions([
      { userId: 707, userName: "Activa", isActive: true },
      { userId: 707, userName: "Duplicada", isActive: true },
      { userId: 909, userName: "Inactiva", isActive: false },
      { userId: null, userName: "Sin usuario", isActive: true },
    ])).toEqual([{ userId: 707, userName: "Activa" }]);
    render(createElement(ApprovalWorkflow, { operatingRuleId: 381, operatingRuleVersion: "R381" }));
    fireEvent.click(screen.getByRole("button", { name: "Solicitar Aprobaciones", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar Solicitudes" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Debe seleccionar un usuario activo");
    expect(harness.mutate.requestApprovals).not.toHaveBeenCalled();
  });

  it("firma envía approval.id y refresca el estado persistido de la base sólo al éxito", async () => {
    harness.approvalStatus = {
      approvals: [{ id: 417, approverId: 707, approverName: "Aprobadora Runtime", status: "pending", approverRole: "president" }],
      summary: { total: 1, signed: 0, allApproved: false },
    };
    render(createElement(ApprovalWorkflow, { operatingRuleId: 381, operatingRuleVersion: "R381" }));
    fireEvent.click(screen.getByRole("button", { name: "Firmar", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar Firma Runtime" }));
    expect(harness.mutate.signApproval).toHaveBeenCalledWith({ approvalId: 417, signatureData: "data:image/png;base64,runtime-only", signatureMethod: "digital_pad", comments: undefined });
    expect(harness.invalidate).not.toHaveBeenCalled();
    await act(async () => harness.options.signApproval.onSuccess({ allApproved: true }));
    expect(harness.invalidate).toHaveBeenCalledWith({ id: 381 });
    expect(harness.invalidate).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog", { name: "Firmar Aprobación" })).toBeNull();
  });
});
