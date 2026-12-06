// @vitest-environment happy-dom
import * as React from "react";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DashboardLayout from "../client/src/components/DashboardLayout";
import { TermsGuard } from "../client/src/components/TermsGuard";

// UI unit boundaries only: real React, DashboardLayout, TermsAcceptanceModal,
// Radix dialog/checkbox and DOM events. No E2E mocks, HTTP, DB or credentials.
const harness = vi.hoisted(() => ({
  auth: {
    user: { id: 7, name: "Runtime user", role: "student" } as {
      id: number;
      name: string;
      role: string;
    } | null,
    loading: false,
    isUnauthenticated: false,
    logout: vi.fn(),
  },
  terms: {
    data: { accepted: false } as { accepted: boolean } | undefined,
    isLoading: false,
  },
  termsQuery: vi.fn(),
  mutate: vi.fn(),
  invalidate: vi.fn(),
  onSuccess: undefined as (() => void) | undefined,
  onError: undefined as ((error: Error) => void) | undefined,
  successToast: vi.fn(),
  errorToast: vi.fn(),
}));

vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => harness.auth }));
vi.mock("@/hooks/useWebSocket", () => ({
  useWebSocket: () => ({
    isConnected: false,
    lastAlert: null,
    requestNotificationPermission: () => {},
  }),
}));
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => false }));
vi.mock("../client/src/components/NotificationsDropdown", () => ({
  NotificationsDropdown: () => null,
}));
vi.mock("../client/src/components/AlertBadge", () => ({
  AlertBadge: () => null,
}));
vi.mock("../client/src/components/LanguageSelector", () => ({
  LanguageSelector: () => null,
}));
vi.mock("sonner", () => ({
  toast: { success: harness.successToast, error: harness.errorToast },
}));
vi.mock("@/lib/trpc", () => {
  const emptyQuery = { useQuery: () => ({ data: undefined }) };
  return {
    trpc: {
      useUtils: () => ({
        terms: { hasAccepted: { invalidate: harness.invalidate } },
      }),
      terms: {
        hasAccepted: {
          useQuery: (...args: unknown[]) => {
            harness.termsQuery(...args);
            return harness.terms;
          },
        },
        accept: {
          useMutation: (options: {
            onSuccess: () => void;
            onError: (error: Error) => void;
          }) => {
            harness.onSuccess = options.onSuccess;
            harness.onError = options.onError;
            return { mutate: harness.mutate, isPending: false };
          },
        },
      },
      menuCounters: { getAll: emptyQuery },
      postCaseSurveys: { getUrgentPendingCount: emptyQuery },
      smtpConfig: { getEmailStatus: emptyQuery, getEmailQueue: emptyQuery },
      recognitions: { getUnreadCount: emptyQuery },
      internalMailbox: { getUnreadCount: emptyQuery },
    },
  };
});

let root: Root;
let container: HTMLDivElement;
let uncaughtErrors: unknown[];

async function render() {
  await act(async () => {
    // Same ownership as App: the route layout and one global guard are siblings.
    root.render(
      createElement(
        Fragment,
        null,
        createElement(DashboardLayout, {
          children: createElement("p", null, "Page content"),
        }),
        createElement(TermsGuard)
      )
    );
  });
  expect(uncaughtErrors).toEqual([]);
}

function expectModalCount(count: number) {
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(count);
  expect(document.querySelectorAll("#terms-check")).toHaveLength(count);
}

function checkbox() {
  return document.querySelector<HTMLButtonElement>("#terms-check")!;
}

function acceptButton() {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    button => button.textContent === "Acepto los Términos y Aviso de Privacidad"
  )!;
}

async function scrollToEnd() {
  const scroll = document.querySelector<HTMLElement>(
    '[data-slot="scroll-area"]'
  )!;
  // happy-dom has no layout; provide dimensions but use the real scroll handler.
  Object.defineProperties(scroll, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 200 },
    scrollTop: { configurable: true, value: 800 },
  });
  await act(async () => {
    scroll.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React); // Vitest's TSX transform uses classic JSX.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, "", "http://localhost:3000/dashboard");
  harness.auth.user = { id: 7, name: "Runtime user", role: "student" };
  harness.auth.loading = false;
  harness.auth.isUnauthenticated = false;
  harness.terms.data = { accepted: false };
  harness.terms.isLoading = false;
  harness.onSuccess = undefined;
  harness.onError = undefined;
  uncaughtErrors = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, {
    onUncaughtError: error => uncaughtErrors.push(error),
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TermsGuard runtime: unique ownership and backend authority", () => {
  it("App owns exactly one guard; DashboardLayout plus guard mount exactly one modal/query", async () => {
    const app = readFileSync("client/src/App.tsx", "utf8");
    const layout = readFileSync(
      "client/src/components/DashboardLayout.tsx",
      "utf8"
    );
    expect(app.match(/<TermsGuard\s*\/>/g)).toHaveLength(1);
    expect(app).not.toContain("TermsAcceptanceModal");
    expect(layout).not.toContain("TermsAcceptanceModal");
    expect(layout).not.toContain("terms.hasAccepted");
    await render();
    expectModalCount(1);
    expect(harness.termsQuery).toHaveBeenCalledTimes(1);
    expect(harness.termsQuery).toHaveBeenCalledWith(undefined, {
      enabled: true,
    });
    expect(harness.mutate).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "Aviso de Privacidad y Términos de Uso"
    );
    expect(document.body.textContent).toContain("Versión 1.0");
  });

  it.each(["accepted", "terms loading", "auth loading", "no user", "unknown"])(
    "%s cannot mount an acceptance modal or accept automatically",
    async state => {
      if (state === "accepted") harness.terms.data = { accepted: true };
      if (state === "terms loading") harness.terms.isLoading = true;
      if (state === "auth loading") harness.auth.loading = true;
      if (state === "no user") harness.auth.user = null;
      if (state === "unknown") harness.terms.data = undefined;
      await render();
      expectModalCount(0);
      expect(harness.mutate).not.toHaveBeenCalled();
      if (state === "no user" || state === "auth loading") {
        expect(harness.termsQuery).toHaveBeenCalledWith(undefined, {
          enabled: false,
        });
      }
    }
  );

  it("false → true → false follows server data without a stale visibility latch", async () => {
    await render();
    expectModalCount(1);
    harness.terms.data = { accepted: true };
    await render();
    expectModalCount(0);
    harness.terms.data = { accepted: false };
    await render();
    expectModalCount(1);
    expect(checkbox()).toHaveAttribute("aria-checked", "false");
    expect(checkbox()).toBeDisabled();
    expect(harness.mutate).not.toHaveBeenCalled();
  });

  it("logout/relogin with accepted=true does not revive a previous false latch", async () => {
    await render();
    expectModalCount(1);
    harness.auth.user = null;
    await render();
    expectModalCount(0);
    harness.auth.user = { id: 8, name: "Second runtime user", role: "student" };
    harness.terms.data = { accepted: true };
    await render();
    expectModalCount(0);
    harness.terms.data = { accepted: false };
    await render();
    expectModalCount(1);
    expect(checkbox()).toHaveAttribute("aria-checked", "false");
    expect(checkbox()).toBeDisabled();
    expect(harness.mutate).not.toHaveBeenCalled();
  });

  it("changing users while terms are false resets scroll and checkbox consent", async () => {
    await render();
    await scrollToEnd();
    await act(async () => checkbox().click());
    expect(checkbox()).toHaveAttribute("aria-checked", "true");
    harness.auth.user = { id: 8, name: "Second runtime user", role: "student" };
    await render();
    expectModalCount(1);
    expect(checkbox()).toHaveAttribute("aria-checked", "false");
    expect(checkbox()).toBeDisabled();
    expect(acceptButton()).toBeDisabled();
    expect(harness.mutate).not.toHaveBeenCalled();
  });

  it("Escape, outside interaction and the close button cannot dismiss or accept", async () => {
    await render();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      document
        .querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!
        .click();
    });
    expectModalCount(1);
    expect(harness.mutate).not.toHaveBeenCalled();
  });

  it("requires scroll + checkbox + button, uses the unchanged endpoint/version, and waits for hasAccepted", async () => {
    await render();
    expect(checkbox()).toBeDisabled();
    expect(acceptButton()).toBeDisabled();
    await act(async () => acceptButton().click());
    expect(harness.mutate).not.toHaveBeenCalled();
    await scrollToEnd();
    expect(checkbox()).not.toBeDisabled();
    expect(acceptButton()).toBeDisabled();
    await act(async () => checkbox().click());
    expect(acceptButton()).not.toBeDisabled();
    expect(harness.mutate).not.toHaveBeenCalled();
    await act(async () => acceptButton().click());
    expect(harness.mutate).toHaveBeenCalledTimes(1);
    expect(harness.mutate).toHaveBeenCalledWith({
      version: "1.0",
      userAgent: navigator.userAgent,
    });
    await act(async () => harness.onSuccess!());
    expect(harness.invalidate).toHaveBeenCalledTimes(1);
    await render();
    expectModalCount(1); // A mutation callback alone is not an acceptance authority.
    harness.terms.data = { accepted: true };
    await render();
    expectModalCount(0);
  });

  it("failed acceptance preserves the mandatory modal and does not invalidate acceptance", async () => {
    await render();
    await scrollToEnd();
    await act(async () => checkbox().click());
    await act(async () => acceptButton().click());
    await act(async () =>
      harness.onError!(new Error("Acceptance could not be saved"))
    );
    await render();
    expectModalCount(1);
    expect(harness.invalidate).not.toHaveBeenCalled();
    expect(harness.errorToast).toHaveBeenCalledWith(
      "Error al registrar aceptación: Acceptance could not be saved"
    );
  });
});
