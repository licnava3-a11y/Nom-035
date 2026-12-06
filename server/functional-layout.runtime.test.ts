// @vitest-environment node
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  chromium,
  webkit,
  devices,
  type Browser,
  type Page,
} from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Bell,
  ChevronDown,
  FileText,
  Languages,
  PanelLeft,
  Plus,
  Search,
} from "lucide-react";
import { Button } from "../client/src/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "../client/src/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../client/src/components/ui/table";

// Reduced real-browser CSS regression, not the application E2E harness.
// Static markup follows DashboardLayout and Rules' overflowing toolbar. All UI
// components, icons and CSS are local/real; no app, auth, DB, fixtures or network.
const root = resolve(import.meta.dirname, "..");
const layout = readFileSync(
  resolve(root, "client/src/components/DashboardLayout.tsx"),
  "utf8"
);
const contentClass = layout.match(/<main className="([^"]+)"/)![1];
const headerClass = layout.match(
  /<div className="([^"]*sticky top-0 z-40[^"]*)"/
)![1];
const projectRequire = createRequire(resolve(root, "package.json"));
const localRequire = createRequire(projectRequire.resolve("@tailwindcss/vite"));
const { compile } = localRequire("@tailwindcss/node") as {
  compile: (
    input: string,
    options: { base: string; onDependency: () => void }
  ) => Promise<{ build: (classes: string[]) => string }>;
};
const h = React.createElement;
let browsers: { chromium: Browser; webkit: Browser };
let cssCompiler: Awaited<ReturnType<typeof compile>>;

function staticPage(mainClass: string, mobile = true, rows = 3) {
  const header = h(
    "div",
    { className: headerClass, id: "mobile-header" },
    h(
      "div",
      { className: "flex items-center gap-2" },
      h(
        Button,
        {
          variant: "ghost",
          size: "icon",
          className: "h-9 w-9 rounded-lg bg-background",
          "aria-label": "Toggle Sidebar",
        },
        h(PanelLeft)
      ),
      h(
        "div",
        { className: "flex items-center gap-3" },
        h(
          "div",
          { className: "flex flex-col gap-1" },
          h("span", { className: "tracking-tight text-foreground" }, "Menu")
        )
      )
    ),
    h(
      "div",
      { className: "flex items-center gap-2" },
      h(
        "div",
        { className: "flex items-center gap-2" },
        h(Languages, { className: "h-4 w-4 text-muted-foreground" }),
        h(
          "button",
          {
            role: "combobox",
            "data-size": "default",
            className:
              "border-input flex w-[140px] items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs h-9",
          },
          h(ChevronDown, { className: "size-4 opacity-50" })
        )
      ),
      h(
        Button,
        {
          variant: "ghost",
          size: "icon",
          className: "relative",
          "aria-label": "Notificaciones",
        },
        h(Bell, { className: "h-5 w-5" })
      )
    )
  );
  const columns = [
    "Versión",
    "Fecha Vigencia",
    "Próxima Revisión",
    "Estado",
    "Creado Por",
    "Acciones",
  ];
  const page = h(
    "div",
    { className: "container mx-auto py-6 space-y-6" },
    h(
      "nav",
      {
        className:
          "flex items-center space-x-2 text-sm text-muted-foreground mb-4",
      },
      "Comité",
      "Bases de Funcionamiento"
    ),
    h(
      "div",
      { className: "flex justify-between items-center" },
      h(
        "div",
        null,
        h(
          "h1",
          { className: "text-3xl font-bold" },
          "Bases de Funcionamiento del Comité"
        ),
        h(
          "p",
          { className: "text-muted-foreground" },
          "Gestión de bases de funcionamiento con historial de versiones"
        )
      ),
      h(
        "div",
        { className: "flex gap-2" },
        h(
          Button,
          { variant: "outline" },
          h(Search, { className: "h-4 w-4 mr-2" }),
          "Buscar"
        ),
        h(
          Button,
          { variant: "outline" },
          h(FileText, { className: "h-4 w-4 mr-2" }),
          "Crear desde Plantilla"
        ),
        h(
          Button,
          { id: "create" },
          h(Plus, { className: "h-4 w-4 mr-2" }),
          "Nueva Base de Funcionamiento"
        )
      )
    ),
    h(
      Card,
      null,
      h(
        CardHeader,
        null,
        h(CardTitle, null, "Bases de Funcionamiento Registradas")
      ),
      h(
        CardContent,
        null,
        h(
          Table,
          null,
          h(
            TableHeader,
            null,
            h(
              TableRow,
              null,
              ...columns.map(name => h(TableHead, { key: name }, name))
            )
          ),
          h(
            TableBody,
            null,
            ...Array.from({ length: rows }, (_, index) =>
              h(
                TableRow,
                { key: index },
                ...[
                  "Versión local",
                  "06/12/2026",
                  "-",
                  "Borrador",
                  "Administrador local",
                  "Ver",
                ].map((value, col) => h(TableCell, { key: col }, value))
              )
            )
          )
        )
      )
    )
  );
  const markup = renderToStaticMarkup(
    h(
      "div",
      { className: "group/sidebar-wrapper flex min-h-svh w-full" },
      h("div", { className: "relative" }),
      h(
        "main",
        {
          className: "bg-background relative flex w-full flex-1 flex-col",
          "data-slot": "sidebar-inset",
        },
        mobile ? header : null,
        h("main", { className: mainClass, id: "content" }, page),
        h(
          "footer",
          { className: "border-t bg-muted/30 px-6 py-3" },
          h(
            "div",
            {
              className:
                "flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-muted-foreground",
            },
            h(
              "div",
              { className: "flex items-center gap-1" },
              h("span", null, "© 2026 Plataforma NOM-035 STPS 2018."),
              h("span", null, "Todos los derechos reservados.")
            ),
            h(
              "div",
              { className: "flex items-center gap-3" },
              h("a", { href: "#legal" }, "Aviso Legal y Privacidad"),
              "|",
              h("a", { href: "#terms" }, "Términos de Uso"),
              "|",
              h("span", null, "NOM-035-STPS-2018 • LFPDPPP")
            )
          )
        )
      )
    )
  );
  const classes = [...markup.matchAll(/class="([^"]+)"/g)].flatMap(match =>
    match[1].split(/\s+/)
  );
  const css = cssCompiler.build(classes);
  return `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1"><style>${css}</style><style>body { font-family: 'Inter', system-ui, sans-serif; background: #f8fafc; }</style></head><body>${markup}<script>document.getElementById('create').addEventListener('click',()=>document.body.dataset.clicked='yes')</script></body></html>`;
}

async function metrics(page: Page) {
  return page.evaluate(() => {
    const target = document.getElementById("create")!;
    const header = document.getElementById("mobile-header");
    const content = document.getElementById("content")!;
    const rect = target.getBoundingClientRect();
    const top = header?.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2
    );
    return {
      innerWidth,
      innerHeight,
      visualWidth: visualViewport?.width,
      visualHeight: visualViewport?.height,
      bodyWidth: document.documentElement.scrollWidth,
      scrollX,
      scrollY,
      contentScrollLeft: content.scrollLeft,
      contentHeight: content.clientHeight,
      contentScrollHeight: content.scrollHeight,
      target: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      header: top
        ? { x: top.x, y: top.y, width: top.width, height: top.height }
        : null,
      targetIsHit: hit === target || target.contains(hit),
      clicked: document.body.dataset.clicked ?? null,
    };
  });
}

async function clickNormally(page: Page) {
  await page
    .getByRole("button", { name: "Nueva Base de Funcionamiento", exact: true })
    .click({ timeout: 3000 });
  const result = await metrics(page);
  console.log("normal click", JSON.stringify(result));
  expect(result.clicked).toBe("yes");
  expect(result.targetIsHit).toBe(true);
  return result;
}

beforeAll(async () => {
  cssCompiler = await compile(
    readFileSync(resolve(root, "client/src/index.css"), "utf8"),
    { base: resolve(root, "client/src"), onDependency() {} }
  );
  browsers = {
    chromium: await chromium.launch({ headless: true }),
    webkit: await webkit.launch({ headless: true }),
  };
});
afterAll(async () => {
  await browsers?.chromium.close();
  await browsers?.webkit.close();
});

describe("shell layout in real browsers, static isolated DOM", () => {
  it("reproduces the pre-fix Pixel 5 viewport divergence and header interception", async () => {
    const page = await browsers.chromium.newPage({ ...devices["Pixel 5"] });
    try {
      await page.route("**/*", route => route.abort());
      await page.setContent(staticPage("flex-1 p-4"));
      const before = await metrics(page);
      console.log("pre-fix", JSON.stringify(before));
      expect(before.innerWidth).toBeGreaterThan(before.visualWidth!);
      expect(before.target.y).toBeGreaterThan(before.header!.height);
      const failure = await page
        .getByRole("button", {
          name: "Nueva Base de Funcionamiento",
          exact: true,
        })
        .click({ timeout: 1600 })
        .then(
          () => "unexpected success",
          error => String(error)
        );
      console.log("pre-fix click failure", failure);
      expect(failure).toMatch(/intercepts pointer events/);
      expect(failure).toContain('id="mobile-header"');
      expect((await metrics(page)).clicked).toBeNull();
    } finally {
      await page.close();
    }
  });

  it("keeps Pixel 5 viewport aligned and lets normal scrollIntoView/click reach wide content", async () => {
    const page = await browsers.chromium.newPage({ ...devices["Pixel 5"] });
    try {
      await page.route("**/*", route => route.abort());
      await page.setContent(staticPage(contentClass));
      const before = await metrics(page);
      expect(before.innerWidth).toBe(393);
      expect(before.bodyWidth).toBe(393);
      expect(before.target.x).toBeGreaterThan(393); // Content remains available, not hidden/resized.
      const after = await clickNormally(page);
      expect(after.contentScrollLeft).toBeGreaterThan(0);
      expect(after.scrollX).toBe(0);
      expect(after.header).toEqual({ x: 0, y: 0, width: 393, height: 56 });
      expect(after.visualWidth).toBe(after.innerWidth);
    } finally {
      await page.close();
    }
  });

  it("preserves the same normal interaction in mobile WebKit", async () => {
    const page = await browsers.webkit.newPage({ ...devices["iPhone 12"] });
    try {
      await page.route("**/*", route => route.abort());
      await page.setContent(staticPage(contentClass));
      const after = await clickNormally(page);
      expect(after.bodyWidth).toBe(390);
      expect(after.innerWidth).toBe(390);
      expect(after.header?.height).toBe(56);
    } finally {
      await page.close();
    }
  });

  it("preserves desktop clicks without unnecessary horizontal scrolling", async () => {
    const page = await browsers.chromium.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      await page.route("**/*", route => route.abort());
      await page.setContent(staticPage(contentClass, false));
      const after = await clickNormally(page);
      expect(after.innerWidth).toBe(1440);
      expect(after.bodyWidth).toBe(1440);
      expect(after.contentScrollLeft).toBe(0);
      expect(
        await page
          .locator("#content")
          .evaluate(element => getComputedStyle(element).overflowX)
      ).toBe("visible");
      expect(after.header).toBeNull();
    } finally {
      await page.close();
    }
  });

  it("retains document vertical scrolling and visible sticky header with long mobile content", async () => {
    const page = await browsers.chromium.newPage({ ...devices["Pixel 5"] });
    try {
      await page.route("**/*", route => route.abort());
      await page.setContent(staticPage(contentClass, true, 50));
      await clickNormally(page);
      await page.evaluate(() => window.scrollTo(0, 500));
      const after = await metrics(page);
      console.log("long page", JSON.stringify(after));
      expect(after.scrollY).toBeGreaterThan(0);
      expect(after.contentHeight).toBe(after.contentScrollHeight);
      expect(after.header).toEqual({ x: 0, y: 0, width: 393, height: 56 });
      await clickNormally(page); // Native scrollIntoView must also restore a target above the viewport.
    } finally {
      await page.close();
    }
  });
});
