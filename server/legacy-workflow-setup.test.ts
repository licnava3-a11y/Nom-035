import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

function getBlock(step: string, field: "run" | "script") {
  const block = step.match(
    new RegExp(`^([ \\t]*)${field}: \\|\\n([\\s\\S]*)`, "m")
  );
  expect(block).not.toBeNull();
  const indentation = block![1].length + 2;
  return block![2]
    .split("\n")
    .map(line => line.slice(indentation))
    .join("\n");
}

function getTypeScriptStep(name: string) {
  const step = getSteps(
    getJob(readWorkflow("ci-typescript.yml"), "typescript-check")
  ).find(step => step.includes(`- name: ${name}\n`));
  expect(step).toBeDefined();
  return step!;
}

type TypeScriptResult = {
  compilerOutcome: string;
  compilerExitCode: string;
  countOutcome: string;
  errorCount: string;
};

function renderTypeScriptExpressions(source: string, result: TypeScriptResult) {
  const expressions: Record<string, string> = {
    "steps.tsc.outcome": result.compilerOutcome,
    "steps.tsc.outputs.exit_code": result.compilerExitCode,
    "steps.count-errors.outcome": result.countOutcome,
    "steps.count-errors.outputs.error_count": result.errorCount,
  };
  return source.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression: string) => {
    expect(Object.keys(expressions)).toContain(expression);
    return expressions[expression];
  });
}

function compilerComment(result: TypeScriptResult) {
  const step = getTypeScriptStep("Comment PR with TypeScript results");
  const script = getBlock(step, "script");
  expect(step).toContain(
    "TS_ERROR_COUNT: ${{ steps.count-errors.outputs.error_count }}"
  );
  expect(step).toContain("TS_COMPILER_OUTCOME: ${{ steps.tsc.outcome }}");
  expect(step).toContain(
    "TS_COMPILER_EXIT_CODE: ${{ steps.tsc.outputs.exit_code }}"
  );
  expect(step).toContain("TS_COUNT_OUTCOME: ${{ steps.count-errors.outcome }}");
  // Ejecuta la construcción real del mensaje, sin llamar a GitHub ni simular el compilador.
  const messageScript = script.split("github.rest.issues.createComment({")[0];
  return new Function("process", `${messageScript}\nreturn message;`)({
    env: {
      TS_ERROR_COUNT: result.errorCount,
      TS_COMPILER_OUTCOME: result.compilerOutcome,
      TS_COMPILER_EXIT_CODE: result.compilerExitCode,
      TS_COUNT_OUTCOME: result.countOutcome,
    },
  }) as string;
}

function shouldFailTypeScript(result: TypeScriptResult) {
  const step = getTypeScriptStep("Fail if TypeScript errors found");
  const condition = step.match(/^        if: (.*)$/m)?.[1];
  expect(condition).toBeDefined();
  expect(condition).toContain("always()");
  const expression = condition!
    .replace("always()", "true")
    .replace(/steps\.[\w-]+\.(?:outputs\.[\w_]+|outcome)/g, reference =>
      JSON.stringify(
        renderTypeScriptExpressions(`\${{ ${reference} }}`, result)
      )
    );
  return new Function(`return ${expression};`)() as boolean;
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
    expect(typescript).toMatch(/^\s+pnpm exec tsc --noEmit(?:\s|$)/m);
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
    expect(workflow).toContain(
      'run: bash scripts/e2e/run-real.sh "${{ runner.temp }}/nom035-e2e-real" 3306'
    );
    const runner = readFileSync(
      resolve(process.cwd(), "scripts/e2e/run-real.sh"),
      "utf8"
    );
    expect(runner).toContain("exec env -i");
    expect(runner).toContain(
      "node node_modules/tsx/dist/cli.mjs server/_core/index.ts"
    );
    expect(runner).toContain("http://127.0.0.1:3000/api/health");
    expect(runner).toContain("node scripts/e2e/verify-http-auth.mjs");
    expect(runner).toContain(
      'node node_modules/@playwright/test/cli.js test --config=scripts/e2e/playwright.real.config.ts "$@"'
    );
    expect(runner).toContain('wait "$TEST_PID"');
    expect(runner).toContain("trap cleanup EXIT");
    expect(runner).not.toMatch(
      /--grep|--project|--exclude|--pass-with-no-tests|continue-on-error/
    );
    expect(workflow).toContain("uses: actions/upload-artifact@v4");
  });
});

describe("resultados honestos del compilador TypeScript", () => {
  it("ejecuta tsc una sola vez y conserva su log y código de salida", () => {
    const steps = getSteps(
      getJob(readWorkflow("ci-typescript.yml"), "typescript-check")
    );
    const compiler = getTypeScriptStep("Run TypeScript compiler");
    const count = getTypeScriptStep("Count TypeScript errors");
    const compilerRun = getBlock(compiler, "run");
    const countRun = getBlock(count, "run");

    const commands = steps
      .filter(step => /^        run: \|/m.test(step))
      .map(step => getBlock(step, "run"))
      .join("\n");
    expect(commands.match(/pnpm exec tsc --noEmit/g)).toHaveLength(1);
    expect(compilerRun).toContain('pnpm exec tsc --noEmit > "$TSC_LOG" 2>&1');
    expect(compilerRun).toContain("|| TSC_EXIT_CODE=$?");
    expect(compilerRun).toContain('cat "$TSC_LOG"');
    expect(compilerRun).toContain("printf 'exit_code=%s\\n'");
    expect(compilerRun).toContain('exit "$TSC_EXIT_CODE"');
    expect(compiler).toContain("continue-on-error: true");
    expect(count).toContain(
      "if: always() && steps.tsc.outputs.exit_code != ''"
    );
    expect(countRun).toContain('"$RUNNER_TEMP/typescript-check.log"');
    expect(countRun).not.toContain("pnpm exec");
  });

  it.each([
    { name: "log vacío", log: "", expected: "0" },
    {
      name: "cero coincidencias",
      log: "Compilation completed.\n",
      expected: "0",
    },
    {
      name: "dos errores TS",
      log: "a.ts(1,1): error TS2322: Type mismatch\nb.ts(1,1): error TS2345: Invalid argument\n",
      expected: "2",
    },
    {
      name: "fallo no TS por memoria",
      log: "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\nAborted (core dumped)\n",
      expected: "0",
    },
    {
      name: "fallo no TS por dependencias",
      log: 'ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL Command "tsc" not found\n',
      expected: "0",
    },
  ])(
    "cuenta $name con un único output de una línea en Bash estricto",
    ({ log, expected }) => {
      const directory = mkdtempSync(resolve(tmpdir(), "typescript-count-"));
      const output = resolve(directory, "github-output");
      try {
        // Alimenta el log como datos; ejecuta sin reemplazos el shell de conteo del workflow.
        const result = spawnSync(
          "bash",
          [
            "--noprofile",
            "--norc",
            "-e",
            "-o",
            "pipefail",
            "-c",
            `printf '%s' "$COMPILER_LOG" > "$RUNNER_TEMP/typescript-check.log"\n${getBlock(getTypeScriptStep("Count TypeScript errors"), "run")}`,
          ],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              RUNNER_TEMP: directory,
              GITHUB_OUTPUT: output,
              COMPILER_LOG: log,
            },
          }
        );
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(output, "utf8")).toBe(`error_count=${expected}\n`);
        expect(result.stdout).toBe(`TypeScript errors found: ${expected}\n`);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  it.each([
    { compilerExitCode: "1", reason: "dependencias" },
    { compilerExitCode: "134", reason: "OOM" },
    { compilerExitCode: "137", reason: "proceso terminado" },
  ])(
    "falla y no comenta éxito con cero TS tras fallo de $reason",
    ({ compilerExitCode }) => {
      const result: TypeScriptResult = {
        compilerOutcome: "failure",
        compilerExitCode,
        countOutcome: "success",
        errorCount: "0",
      };
      expect(shouldFailTypeScript(result)).toBe(true);
      const message = compilerComment(result);
      expect(message).toContain("TypeScript compiler failed");
      expect(message).toContain(`exit code: ${compilerExitCode}`);
      expect(message).toContain("TypeScript errors counted: 0");
      expect(message).toContain("Validation has not passed");
      expect(message).not.toContain("No TypeScript errors found!");
    }
  );

  it("considera el outcome aunque el código de salida indique cero", () => {
    const result: TypeScriptResult = {
      compilerOutcome: "failure",
      compilerExitCode: "0",
      countOutcome: "success",
      errorCount: "0",
    };
    expect(shouldFailTypeScript(result)).toBe(true);
    expect(compilerComment(result)).not.toContain(
      "No TypeScript errors found!"
    );
  });

  it("considera el código de salida aunque el outcome indique éxito", () => {
    const result: TypeScriptResult = {
      compilerOutcome: "success",
      compilerExitCode: "137",
      countOutcome: "success",
      errorCount: "0",
    };
    expect(shouldFailTypeScript(result)).toBe(true);
    expect(compilerComment(result)).toContain("TypeScript compiler failed");
  });

  it("falla con dos errores TS aun si el compilador informase éxito", () => {
    const result: TypeScriptResult = {
      compilerOutcome: "success",
      compilerExitCode: "0",
      countOutcome: "success",
      errorCount: "2",
    };
    expect(shouldFailTypeScript(result)).toBe(true);
    expect(compilerComment(result)).toContain("Found 2 TypeScript errors");
  });

  it.each([
    { countOutcome: "failure", errorCount: "0" },
    { countOutcome: "skipped", errorCount: "" },
    { countOutcome: "success", errorCount: "0\n0" },
  ])(
    "rechaza conteo fallido, ausente o multilínea: $countOutcome / $errorCount",
    ({ countOutcome, errorCount }) => {
      const result: TypeScriptResult = {
        compilerOutcome: "success",
        compilerExitCode: "0",
        countOutcome,
        errorCount,
      };
      expect(shouldFailTypeScript(result)).toBe(true);
      const message = compilerComment(result);
      expect(message).toContain("Validation has not passed");
      expect(message).not.toContain("No TypeScript errors found!");
    }
  );

  it("no comenta éxito si la compilación fue omitida o no produjo exit code", () => {
    const result: TypeScriptResult = {
      compilerOutcome: "skipped",
      compilerExitCode: "",
      countOutcome: "skipped",
      errorCount: "",
    };
    expect(shouldFailTypeScript(result)).toBe(true);
    expect(compilerComment(result)).toContain("exit code: unavailable");
    expect(compilerComment(result)).not.toContain(
      "No TypeScript errors found!"
    );
  });

  it("sólo anuncia éxito con compilador y conteo exitosos y ambos outputs cero", () => {
    const result: TypeScriptResult = {
      compilerOutcome: "success",
      compilerExitCode: "0",
      countOutcome: "success",
      errorCount: "0",
    };
    expect(shouldFailTypeScript(result)).toBe(false);
    expect(compilerComment(result)).toContain("No TypeScript errors found!");
  });
});
