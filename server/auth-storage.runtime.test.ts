// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TRPCClientError } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuth } from "../client/src/_core/hooks/useAuth";

// Only the tRPC hook boundary is mocked: real React rendering/effects, Storage,
// location and TRPCClientError run without a router, DB or credentials.
const authHarness = vi.hoisted(() => ({
  query: {
    data: undefined as unknown,
    error: null as Error | null,
    isLoading: false,
    refetch: vi.fn(),
  },
  mutation: {
    isPending: false,
    error: null as Error | null,
    mutateAsync: vi.fn(),
  },
  utils: { auth: { me: { setData: vi.fn(), invalidate: vi.fn() } } },
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => authHarness.utils,
    auth: {
      me: { useQuery: () => authHarness.query },
      logout: { useMutation: () => authHarness.mutation },
    },
  },
}));

const CACHE_KEY = "manus-runtime-user-info";
const THROTTLE_KEY = "_last_login_redirect";
const activeUser = { id: 7, name: "Runtime user", role: "user" };
const startUrl = "http://localhost:3000/dashboard";
const loginUrl = "http://localhost:3000/auth-target";
let root: Root;
let container: HTMLDivElement;
let snapshot: ReturnType<typeof useAuth> | undefined;
let rendering = false;
let redirectPath = loginUrl;
let redirectEnabled = true;
let uncaughtErrors: unknown[];
let restores: Array<() => void>;
let local: Storage;
let session: Storage;

function securityError(): DOMException {
  return new DOMException("Storage is blocked", "SecurityError");
}

function blockStorageGetter(name: "localStorage" | "sessionStorage") {
  // Vitest may expose a global accessor separately from window's accessor.
  for (const target of new Set<object>([globalThis, window])) {
    const descriptor = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, {
      configurable: true,
      get: () => {
        throw securityError();
      },
    });
    restores.push(() => {
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else Reflect.deleteProperty(target, name);
    });
  }
}

function blockMethodGetter(
  storage: Storage,
  method: "getItem" | "setItem" | "removeItem"
) {
  const descriptor = Object.getOwnPropertyDescriptor(storage, method);
  Object.defineProperty(storage, method, {
    configurable: true,
    get: () => {
      throw securityError();
    },
  });
  restores.push(() => {
    if (descriptor) Object.defineProperty(storage, method, descriptor);
    else Reflect.deleteProperty(storage, method);
  });
}

function Harness() {
  rendering = true;
  try {
    snapshot = useAuth({
      redirectOnUnauthenticated: redirectEnabled,
      redirectPath,
    });
    return createElement(
      "main",
      { "data-auth-root": true },
      snapshot.isAuthenticated ? "authenticated" : "not authenticated"
    );
  } finally {
    rendering = false;
  }
}

async function render() {
  await act(async () => {
    root.render(createElement(Harness));
  });
}

function expectMounted() {
  expect(uncaughtErrors).toEqual([]);
  expect(container.children.length).toBe(1);
  expect(container.querySelector("[data-auth-root]")).not.toBeNull();
}

function expectAuthenticated() {
  expectMounted();
  expect(snapshot).toMatchObject({
    user: activeUser,
    isAuthenticated: true,
    isUnauthenticated: false,
    loading: false,
    error: null,
  });
  expect(window.location.href).toBe(startUrl);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  restores = [];
  uncaughtErrors = [];
  local = window.localStorage;
  session = window.sessionStorage;
  local.clear();
  session.clear();
  window.history.replaceState({}, "", startUrl);
  authHarness.query.data = activeUser;
  authHarness.query.error = null;
  authHarness.query.isLoading = false;
  authHarness.mutation.isPending = false;
  authHarness.mutation.error = null;
  snapshot = undefined;
  rendering = false;
  redirectPath = loginUrl;
  redirectEnabled = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, {
    onUncaughtError: error => {
      uncaughtErrors.push(error);
    },
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  for (const restore of restores.reverse()) restore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useAuth runtime: localStorage is an optional cache, never auth authority", () => {
  it.each(["storage getter", "setItem", "setItem getter"] as const)(
    "%s SecurityError cannot unmount an authenticated root or redirect",
    async failure => {
      if (failure === "storage getter") blockStorageGetter("localStorage");
      else if (failure === "setItem getter")
        blockMethodGetter(local, "setItem");
      else
        vi.spyOn(local, "setItem").mockImplementation(() => {
          throw securityError();
        });
      await render();
      expectAuthenticated();
    }
  );

  it("JSON.stringify failure cannot change auth.me authentication or unmount the root", async () => {
    authHarness.query.data = {
      ...activeUser,
      toJSON: () => {
        throw new Error("Cannot serialize cached user");
      },
    };
    await render();
    expectAuthenticated();
    expect(snapshot?.user).toBe(authHarness.query.data);
    expect(local.getItem(CACHE_KEY)).toBeNull();
  });

  it("circular user data is authenticated even when JSON serialization fails", async () => {
    const cyclic = { ...activeUser, self: null as unknown };
    cyclic.self = cyclic;
    authHarness.query.data = cyclic;
    await render();
    expectAuthenticated();
    expect(snapshot?.user).toBe(cyclic);
  });

  it("persists after commit, never during render", async () => {
    const phases: boolean[] = [];
    const original = local.setItem.bind(local);
    const write = vi
      .spyOn(local, "setItem")
      .mockImplementation((key, value) => {
        phases.push(rendering);
        expect(container.querySelector("[data-auth-root]")).not.toBeNull();
        original(key, value);
      });
    await render();
    expectAuthenticated();
    expect(write).toHaveBeenCalledWith(CACHE_KEY, JSON.stringify(activeUser));
    expect(phases).toEqual([false]);
  });

  it("explicit null clears the cache after commit without changing auth state", async () => {
    redirectEnabled = false;
    local.setItem(CACHE_KEY, JSON.stringify(activeUser));
    authHarness.query.data = null;
    const phases: boolean[] = [];
    const original = local.removeItem.bind(local);
    const remove = vi.spyOn(local, "removeItem").mockImplementation(key => {
      phases.push(rendering);
      original(key);
    });
    await render();
    expectMounted();
    expect(snapshot).toMatchObject({
      user: null,
      isAuthenticated: false,
      isUnauthenticated: true,
      loading: false,
      error: null,
    });
    expect(remove).toHaveBeenCalledWith(CACHE_KEY);
    expect(phases).toEqual([false]);
    expect(local.getItem(CACHE_KEY)).toBeNull();
  });

  it.each(["storage getter", "removeItem", "removeItem getter"] as const)(
    "%s SecurityError during explicit null cannot unmount or prevent redirect",
    async failure => {
      authHarness.query.data = null;
      if (failure === "storage getter") blockStorageGetter("localStorage");
      else if (failure === "removeItem getter")
        blockMethodGetter(local, "removeItem");
      else
        vi.spyOn(local, "removeItem").mockImplementation(() => {
          throw securityError();
        });
      await render();
      expectMounted();
      expect(snapshot?.isUnauthenticated).toBe(true);
      expect(window.location.href).toBe(loginUrl);
    }
  );

  it.each(["loading", "undefined", "network error"] as const)(
    "%s preserves the cache and does not redirect even after 30 seconds",
    async status => {
      vi.useFakeTimers();
      local.setItem(CACHE_KEY, "existing-cache");
      authHarness.query.data = undefined;
      authHarness.query.isLoading = status === "loading";
      const error =
        status === "network error" ? new Error("Network timeout") : null;
      authHarness.query.error = error;
      const write = vi.spyOn(local, "setItem");
      const remove = vi.spyOn(local, "removeItem");
      await render();
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expectMounted();
      expect(snapshot).toMatchObject({
        user: null,
        isAuthenticated: false,
        isUnauthenticated: false,
        loading: status === "loading",
        error,
      });
      if (error) expect(snapshot?.isNetworkError).toBe(true);
      expect(local.getItem(CACHE_KEY)).toBe("existing-cache");
      expect(write).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(window.location.href).toBe(startUrl);
    }
  );

  it("loading does not persist even if query data is already present", async () => {
    authHarness.query.isLoading = true;
    const write = vi.spyOn(local, "setItem");
    await render();
    expectMounted();
    expect(snapshot).toMatchObject({
      loading: true,
      isAuthenticated: true,
      isUnauthenticated: false,
    });
    expect(write).not.toHaveBeenCalled();
    expect(window.location.href).toBe(startUrl);
  });

  it("cache content cannot authenticate an explicit null from auth.me", async () => {
    local.setItem(CACHE_KEY, JSON.stringify(activeUser));
    authHarness.query.data = null;
    await render();
    expectMounted();
    expect(snapshot?.isAuthenticated).toBe(false);
    expect(window.location.href).toBe(loginUrl);
  });
});

describe("useAuth runtime: sessionStorage failures preserve redirect guards", () => {
  it.each(["storage getter", "removeItem", "removeItem getter"] as const)(
    "%s SecurityError cannot unmount or redirect an active user",
    async failure => {
      if (failure === "storage getter") blockStorageGetter("sessionStorage");
      else if (failure === "removeItem getter")
        blockMethodGetter(session, "removeItem");
      else
        vi.spyOn(session, "removeItem").mockImplementation(() => {
          throw securityError();
        });
      await render();
      expectAuthenticated();
    }
  );

  it.each([
    "storage getter",
    "getItem",
    "getItem getter",
    "setItem",
    "setItem getter",
    "all methods",
  ] as const)(
    "%s blocked: redirects once, throttles below 3s and permits redirect at 3s",
    async failure => {
      vi.useFakeTimers();
      vi.setSystemTime(100_000);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      authHarness.query.data = null;
      if (failure === "storage getter") blockStorageGetter("sessionStorage");
      else if (failure === "getItem getter")
        blockMethodGetter(session, "getItem");
      else if (failure === "setItem getter")
        blockMethodGetter(session, "setItem");
      else {
        const methods =
          failure === "all methods"
            ? (["getItem", "setItem", "removeItem"] as const)
            : [failure];
        for (const method of methods) {
          vi.spyOn(session, method).mockImplementation(() => {
            throw securityError();
          });
        }
      }
      await render();
      expectMounted();
      expect(window.location.href).toBe(loginUrl);
      window.history.replaceState({}, "", startUrl);
      vi.setSystemTime(102_999);
      redirectPath = "http://localhost:3000/second-auth-target";
      await render();
      expectMounted();
      expect(window.location.href).toBe(startUrl);
      vi.setSystemTime(103_000);
      redirectPath = "http://localhost:3000/third-auth-target";
      await render();
      expectMounted();
      expect(window.location.href).toBe(redirectPath);
    }
  );

  it("a failed setItem cannot discard the newer in-memory throttle when old storage exists", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    session.setItem(THROTTLE_KEY, "90000");
    vi.spyOn(session, "setItem").mockImplementation(() => {
      throw securityError();
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    authHarness.query.data = null;
    await render();
    expectMounted();
    expect(window.location.href).toBe(loginUrl);
    window.history.replaceState({}, "", startUrl);
    redirectPath = "http://localhost:3000/second-auth-target";
    vi.setSystemTime(101_000);
    await render();
    expectMounted();
    expect(window.location.href).toBe(startUrl);
  });

  it("an active user resets the fallback throttle even if sessionStorage stays blocked", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    blockStorageGetter("sessionStorage");
    authHarness.query.data = null;
    await render();
    expectMounted();
    expect(window.location.href).toBe(loginUrl);
    window.history.replaceState({}, "", startUrl);
    authHarness.query.data = activeUser;
    await render();
    expectAuthenticated();
    authHarness.query.data = null;
    await render();
    expectMounted();
    expect(window.location.href).toBe(loginUrl);
  });

  it("failed removeItem on an active user cannot reuse a stale stored throttle on logout", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    session.setItem(THROTTLE_KEY, "99500");
    vi.spyOn(session, "removeItem").mockImplementation(() => {
      throw securityError();
    });
    await render();
    expectAuthenticated();
    authHarness.query.data = null;
    await render();
    expectMounted();
    expect(snapshot?.isUnauthenticated).toBe(true);
    expect(window.location.href).toBe(loginUrl);
  });

  it.each([
    "/api/oauth/callback",
    "/manus-oauth/start",
    "/login-error",
    "/login",
  ])(
    "blocked sessionStorage never bypasses auth-flow guard at %s",
    async path => {
      authHarness.query.data = null;
      window.history.replaceState({}, "", path);
      blockStorageGetter("sessionStorage");
      await render();
      expectMounted();
      expect(window.location.pathname).toBe(path);
    }
  );

  it("blocked Storage plus network timeout does not redirect after 30 seconds", async () => {
    vi.useFakeTimers();
    blockStorageGetter("localStorage");
    blockStorageGetter("sessionStorage");
    authHarness.query.data = undefined;
    const error = new Error("Network timeout");
    authHarness.query.error = error;
    await render();
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expectMounted();
    expect(snapshot).toMatchObject({
      user: null,
      loading: false,
      error,
      isUnauthenticated: false,
      isNetworkError: true,
    });
    expect(window.location.href).toBe(startUrl);
  });

  it("real TRPC UNAUTHORIZED remains an explicit auth failure, not a network timeout", async () => {
    authHarness.query.data = undefined;
    const error = new TRPCClientError("Unauthorized", {
      result: {
        error: {
          message: "Unauthorized",
          code: -32001,
          data: { code: "UNAUTHORIZED", httpStatus: 401 },
        },
      },
    });
    authHarness.query.error = error;
    blockStorageGetter("sessionStorage");
    await render();
    expectMounted();
    expect(snapshot).toMatchObject({
      error,
      isAuthenticated: false,
      isUnauthenticated: true,
      isNetworkError: false,
    });
    expect(window.location.href).toBe(loginUrl);
  });

  it("working sessionStorage honors its existing cross-mount 3-second throttle", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    session.setItem(THROTTLE_KEY, "99000");
    authHarness.query.data = null;
    await render();
    expectMounted();
    expect(window.location.href).toBe(startUrl);
    vi.setSystemTime(102_000);
    redirectPath = "http://localhost:3000/next-auth-target";
    await render();
    expectMounted();
    expect(window.location.href).toBe(redirectPath);
    expect(session.getItem(THROTTLE_KEY)).toBe("102000");
  });
});
