// @vitest-environment happy-dom
import * as React from "react";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalSearch, useGlobalSearch } from "../client/src/components/GlobalSearch";
import { Dialog, DialogContent, DialogTitle } from "../client/src/components/ui/dialog";

// Only routing and the RPC hook are local boundaries. React, GlobalSearch,
// shared Dialog, Radix Presence/DismissableLayer, CSS and DOM events are real.
// No browser, HTTP, DB, credentials, seed or E2E fixture is used.
const boundary = vi.hoisted(() => ({ useQuery: vi.fn(), navigate: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: { committeeOperatingRules: { searchOperatingRules: {
    useQuery: (...args: unknown[]) => {
      boundary.useQuery(...args);
      return { data: undefined, isLoading: false, isError: false };
    },
  } } },
}));
vi.mock("wouter", () => ({ useLocation: () => ["/dashboard", boundary.navigate] }));

let animationStyles: HTMLStyleElement;

function SearchSurface() {
  const { showSearch, setShowSearch } = useGlobalSearch();
  return createElement(React.Fragment, null,
    createElement("button", { onClick: () => setShowSearch(true) }, "Abrir búsqueda local"),
    createElement(GlobalSearch, { open: showSearch, onOpenChange: setShowSearch }),
  );
}

function openSearch() {
  render(createElement(SearchSurface));
  fireEvent.click(screen.getByRole("button", { name: "Abrir búsqueda local" }));
  return screen.getByPlaceholderText("Buscar bases de funcionamiento...");
}

function expectClosed() {
  // Require actual removal, not hidden CSS, a missing accessible name or state=closed.
  expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Model the installed animate-in/animate-out CSS names. happy-dom computes
  // styles but does not emit animationend: this recreates a missing completion
  // event with real Radix Presence, without mocking its state or forcing hidden.
  animationStyles = document.createElement("style");
  animationStyles.textContent = `
    [data-slot="dialog-content"][data-state="open"],
    [data-slot="dialog-overlay"][data-state="open"] {
      animation-name: enter; animation-duration: 200ms;
    }
    [data-slot="dialog-content"][data-state="closed"],
    [data-slot="dialog-overlay"][data-state="closed"] {
      animation-name: exit; animation-duration: 200ms;
    }
  `;
  document.head.append(animationStyles);
});

afterEach(() => {
  cleanup();
  animationStyles.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GlobalSearch: immediate keyboard palette lifecycle", () => {
  it("keeps the named accessible dialog, input autofocus and instant content/overlay", () => {
    const input = openSearch();
    const dialog = screen.getByRole("dialog", { name: "Búsqueda Global" });
    expect(dialog).toBeVisible();
    expect(input).toHaveFocus();
    expect(getComputedStyle(dialog).animationName).toBe("none");
    expect(getComputedStyle(document.querySelector('[data-slot="dialog-overlay"]')!).animationName).toBe("none");
  });

  it("Escape really unmounts content and overlay without an animationend event and can reopen empty", () => {
    const input = openSearch();
    fireEvent.change(input, { target: { value: "consulta" } });
    expect(boundary.useQuery).toHaveBeenLastCalledWith({ query: "consulta" }, { enabled: true });
    fireEvent.keyDown(input, { key: "Escape" });
    expectClosed();
    expect(boundary.useQuery).toHaveBeenLastCalledWith({ query: "" }, { enabled: false });
    expect(boundary.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Abrir búsqueda local" }));
    expect(screen.getByPlaceholderText("Buscar bases de funcionamiento...")).toHaveValue("");
    expect(screen.getByPlaceholderText("Buscar bases de funcionamiento...")).toHaveFocus();
  });

  it.each(["ctrlKey", "metaKey"] as const)("preserves %s+K open/close/reopen and clearing", modifier => {
    render(createElement(SearchSurface));
    fireEvent.keyDown(window, { key: "k", [modifier]: true });
    const input = screen.getByPlaceholderText("Buscar bases de funcionamiento...");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "consulta" } });
    fireEvent.keyDown(input, { key: "k", [modifier]: true });
    expectClosed();
    fireEvent.keyDown(window, { key: "k", [modifier]: true });
    expect(screen.getByPlaceholderText("Buscar bases de funcionamiento...")).toHaveValue("");
  });

  it("keeps the Radix close button functional without exit-animation completion", () => {
    openSearch();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expectClosed();
    expect(boundary.navigate).not.toHaveBeenCalled();
  });

  it("preserves Escape IME protection before a regular Escape closes", async () => {
    const input = openSearch();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(screen.getByRole("dialog", { name: "Búsqueda Global" })).toBeVisible();
    fireEvent.compositionEnd(input);
    // The existing shared Input has a 100ms Safari composition guard.
    await new Promise(resolve => setTimeout(resolve, 120));
    fireEvent.keyDown(input, { key: "Escape" });
    expectClosed();
  });

  it("releases modal pointer-event blocking after Escape", async () => {
    const input = openSearch();
    expect(document.body.style.pointerEvents).toBe("none");
    fireEvent.keyDown(input, { key: "Escape" });
    expectClosed();
    await waitFor(() => expect(document.body.style.pointerEvents).not.toBe("none"));
  });

  it("removes the global keyboard shortcut listener on unmount", () => {
    const remove = vi.spyOn(window, "removeEventListener");
    const view = render(createElement(SearchSurface));
    view.unmount();
    expect(remove).toHaveBeenCalledWith("keydown", expect.any(Function));
  });
});

describe("shared Dialog compatibility", () => {
  it("retains animations by default and proves missing completion suspends real Presence", () => {
    function StandardDialog() {
      const [open, setOpen] = React.useState(true);
      return createElement(Dialog, { open, onOpenChange: setOpen },
        createElement(DialogContent, { "aria-describedby": undefined },
          createElement(DialogTitle, null, "Diálogo estándar"),
        ),
      );
    }
    render(createElement(StandardDialog));
    const dialog = screen.getByRole("dialog", { name: "Diálogo estándar" });
    expect(getComputedStyle(dialog).animationName).toBe("enter");
    expect(getComputedStyle(document.querySelector('[data-slot="dialog-overlay"]')!).animationName).toBe("enter");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute("data-state", "closed");
    expect(getComputedStyle(dialog).animationName).toBe("exit");
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeInTheDocument();
  });
});
