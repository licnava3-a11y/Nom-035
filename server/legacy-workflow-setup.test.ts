import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const legacyJobs = [
  { workflow: "ci-lint.yml", job: "lint" },
  { workflow: "ci-lint.yml", job: "format" },
  { workflow: "ci-typescript.yml", job: "typescript-check" },
  { workflow: "ci-e2e-tests.yml", job: "e2e-tests" },
];

function readWorkflow(filename: string) {
  return readFileSync(
    resolve(process.cwd(), ".github/workflows", filename),
    "utf8"
  );
}

// Delimita cada job y step: un setup correcto en lint no debe ocultar un fallo en format.
function getJob(workflow: string, jobId: string) {
  const jobs = workflow.split(/^jobs:\s*$/m)[1];
  expect(jobs).toBeDefined();
  const job = jobs?.match(
    new RegExp(
      `^  ${jobId}:\\s*\\n([\\s\\S]*?)(?=^  [\\w-]+:|$(?![\\s\\S]))`,
      "m"
    )
  )?.[1];
  expect(job).toBeDefined();
  return job!;
}

function getSteps(job: string) {
  return (
    job.match(/^      - name:[\s\S]*?(?=^      - name:|$(?![\s\S]))/gm) ?? []
  );
}

describe.each(legacyJobs)(
  "infraestructura heredada: $workflow / $job",
  ({ workflow: filename, job: jobId }) => {
    it("instala pnpm v4 antes de setup-node con caché y de las dependencias congeladas", () => {
      const steps = getSteps(getJob(readWorkflow(filename), jobId));
      const checkout = steps.findIndex(step =>
        step.includes("uses: actions/checkout@v4")
      );
      const pnpm = steps.findIndex(step =>
        step.includes("uses: pnpm/action-setup@v4")
      );
      const node = steps.findIndex(step =>
        step.includes("uses: actions/setup-node@v4")
      );
      const install = steps.findIndex(step =>
        step.includes("run: pnpm install --frozen-lockfile")
      );

      expect(checkout).toBeGreaterThanOrEqual(0);
      expect(pnpm).toBeGreaterThan(checkout);
      expect(node).toBeGreaterThan(pnpm);
      expect(install).toBeGreaterThan(node);
      expect(steps[node]).toMatch(/^          cache:\s*['"]?pnpm['"]?\s*$/m);
      expect(steps[node]).toMatch(
        /^          node-version:\s*['"]?22['"]?\s*$/m
      );
    });

    it("usa una sola acción pnpm v4 sin version que compita con packageManager", () => {
      const steps = getSteps(getJob(readWorkflow(filename), jobId));
      const pnpmSteps = steps.filter(step =>
        /uses:\s*pnpm\/action-setup@/.test(step)
      );
      const packageJson = JSON.parse(
        readFileSync(resolve(process.cwd(), "package.json"), "utf8")
      );

      expect(pnpmSteps).toHaveLength(1);
      expect(pnpmSteps[0]).toMatch(/^        uses: pnpm\/action-setup@v4\s*$/m);
      expect(pnpmSteps[0]).not.toMatch(/^\s*version\s*:/m);
      expect(pnpmSteps[0]).not.toMatch(
        /^\s*(?:run_install|package_json_file)\s*:/m
      );
      expect(packageJson.packageManager).toMatch(
        /^pnpm@\d+\.\d+\.\d+(?:\+sha512\.[a-f0-9]+)?$/
      );
    });

    it("define sólo permisos de lectura de contenido y escritura de comentarios", () => {
      const workflow = readWorkflow(filename);
      const permissions = workflow.match(
        /^permissions:\s*\n((?:^  [\w-]+:\s*\w+\s*\n)+)/m
      )?.[1];
      expect(permissions).toBeDefined();
      const entries = permissions
        ?.trim()
        .split("\n")
        .map(line => line.trim())
        .sort();
      expect(entries).toEqual([
        "contents: read",
        "issues: write",
        "pull-requests: write",
      ]);
      const job = getJob(workflow, jobId);
      expect(job).not.toMatch(/^    permissions:/m);
      expect(job).toContain("uses: actions/github-script@v7");
      expect(job).toContain("github.rest.issues.createComment({");
    });
  }
);

describe("preservación de validaciones reales heredadas", () => {
  it("conserva ESLint, Prettier y TypeScript sin sustituir sus comandos", () => {
    const lint = readWorkflow("ci-lint.yml");
    const typescript = readWorkflow("ci-typescript.yml");
    expect(lint).toContain(
      "run: pnpm exec eslint . --ext .ts,.tsx,.js,.jsx --max-warnings 0"
    );
    expect(lint).toContain(
      'run: pnpm exec prettier --check "**/*.{ts,tsx,js,jsx,json,css,md}"'
    );
    expect(typescript).toContain("run: pnpm exec tsc --noEmit");
    expect(typescript).toContain("- name: Fail if TypeScript errors found");
    expect(typescript).toContain("exit 1");
  });

  it("mantiene instalación, navegadores, servidor y tests E2E sin saltarse scripts", () => {
    const workflow = readWorkflow("ci-e2e-tests.yml");
    const steps = getSteps(getJob(workflow, "e2e-tests"));
    const install = steps.find(step =>
      step.includes("- name: Install dependencies")
    );
    expect(install).toMatch(
      /^        run: pnpm install --frozen-lockfile\s*$/m
    );
    expect(workflow).not.toContain("--ignore-scripts");
    expect(workflow).not.toContain("PUPPETEER_SKIP_DOWNLOAD");
    expect(workflow).not.toContain("continue-on-error");
    expect(workflow).toContain(
      "run: pnpm exec playwright install --with-deps chromium firefox webkit"
    );
    expect(workflow).toContain("pnpm run dev &");
    expect(workflow).toContain("http://localhost:3000");
    expect(workflow).toContain("run: pnpm exec playwright test");
    expect(workflow).toContain("uses: actions/upload-artifact@v4");
  });
});
