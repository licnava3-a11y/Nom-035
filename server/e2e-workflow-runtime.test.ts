// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const workflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/ci-e2e-tests.yml"),
  "utf8"
);
const steps: string[] =
  workflow.match(/^      - name:[\s\S]*?(?=^      - name:|$(?![\s\S]))/gm) ??
  [];

function step(name: string) {
  const value = steps.find(value =>
    value.startsWith(`      - name: ${name}\n`)
  );
  if (!value) throw new Error(`Missing workflow step: ${name}`);
  return value;
}

const commentStep = step("Comment PR with test results");
const scriptBlock = commentStep.match(/^          script: \|\n([\s\S]*)/m)?.[1];
if (!scriptBlock) throw new Error("Missing github-script JavaScript");
const commentScript = scriptBlock.replace(/^            /gm, "");

function report(stats: Record<string, unknown> = {}) {
  return {
    stats: {
      startTime: new Date(Date.now() - 500).toISOString(),
      expected: 3,
      unexpected: 0,
      flaky: 0,
      skipped: 0,
      ...stats,
    },
    errors: [] as unknown[],
    suites: [] as unknown[],
  };
}

type CommentOptions = {
  outcome?: string;
  report?: unknown;
  rawReport?: string;
  missingReport?: boolean;
  startedAt?: string;
  resultFile?: string;
};

type CommentPayload = {
  issue_number: number;
  owner: string;
  repo: string;
  body: string;
};

// This fake API only captures the comment body. It does not replace/run any real E2E test.
async function renderComment(options: CommentOptions = {}) {
  const createComment = vi.fn(async (_payload: CommentPayload) => ({}));
  const readFile = vi.fn((path: string, encoding: string) => {
    expect(path).toBe(options.resultFile ?? "test-results/results.json");
    expect(encoding).toBe("utf8");
    if (options.missingReport) throw new Error("ENOENT");
    return options.rawReport ?? JSON.stringify(options.report ?? report());
  });
  const env = {
    E2E_OUTCOME: options.outcome ?? "success",
    E2E_REPORTS_STARTED_AT:
      options.startedAt ?? new Date(Date.now() - 2000).toISOString(),
    E2E_RESULT_FILE: options.resultFile,
  };
  await runInNewContext(
    `(async () => {\n${commentScript}\n})()`,
    {
      require: (module: string) => {
        expect(module).toBe("fs");
        return { readFileSync: readFile };
      },
      process: { env },
      context: {
        issue: { number: 42 },
        repo: { owner: "example-owner", repo: "example-repo" },
      },
      github: { rest: { issues: { createComment } } },
    },
    { timeout: 1000 }
  );
  expect(createComment).toHaveBeenCalledTimes(1);
  const payload = createComment.mock.calls[0][0];
  expect(payload).toMatchObject({
    issue_number: 42,
    owner: "example-owner",
    repo: "example-repo",
  });
  return { body: payload.body, readFile };
}

function expectNoSuccess(body: string) {
  expect(body).not.toContain("E2E tests passed.");
  expect(body).not.toContain("Passed: 0/0");
  expect(body).not.toContain("✅");
}

describe("E2E workflow infrastructure regression", () => {
  it("pins the compatible runner without upgrading Playwright", () => {
    expect(workflow).toMatch(/^    runs-on: ubuntu-24\.04\s*$/m);
    expect(workflow).not.toMatch(/runs-on:.*(?:ubuntu-latest|ubuntu-26\.04)/);
    const packageJson = JSON.parse(
      readFileSync(resolve(process.cwd(), "package.json"), "utf8")
    );
    expect(packageJson.devDependencies["@playwright/test"]).toBe("^1.58.2");
  });

  it("preserves enabled PR/push triggers and real unrestricted E2E commands", () => {
    expect(workflow).toMatch(
      /^on:\n  pull_request:\n    branches: \[main, develop\]\n  push:\n    branches: \[main, develop\]/m
    );
    expect(step("Install dependencies")).toMatch(
      /^        run: pnpm install --frozen-lockfile\s*$/m
    );
    expect(step("Install Playwright browsers")).toMatch(
      /^        run: pnpm exec playwright install --with-deps chromium firefox webkit\s*$/m
    );
    const run = step("Run E2E tests");
    expect(run).toMatch(/^        id: e2e_tests\s*$/m);
    expect(run).toContain(
      'run: bash scripts/e2e/run-real.sh "${{ runner.temp }}/nom035-e2e-real" 3306'
    );
    expect(run).not.toMatch(/^        if:/m);
    expect(workflow).not.toMatch(
      /continue-on-error|--ignore-scripts|--pass-with-no-tests|--grep|--project|--exclude|testIgnore|PUPPETEER_SKIP_DOWNLOAD/
    );
    const runner = readFileSync(
      resolve(process.cwd(), "scripts/e2e/run-real.sh"),
      "utf8"
    );
    expect(runner).toContain("exec env -i");
    expect(runner).toContain(
      "CI=true NODE_ENV=test E2E_REAL_AUTH=true E2E_DB_DISPOSABLE=true"
    );
    expect(runner).toContain(
      "node node_modules/drizzle-kit/bin.cjs push --force"
    );
    expect(runner).toContain(
      "node node_modules/tsx/dist/cli.mjs scripts/e2e/seed.ts"
    );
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
      /continue-on-error|--pass-with-no-tests|--grep|--project|--exclude/
    );
    const config = readFileSync(
      resolve(process.cwd(), "scripts/e2e/playwright.real.config.ts"),
      "utf8"
    );
    expect(config).toContain("import original from '../../playwright.config'");
    expect(config).toContain("...original,");
    expect(config).not.toMatch(/projects:|testIgnore:/);
    expect(workflow).toContain("image: mysql:8.4");
    expect(workflow).not.toContain("secrets.");
    expect(step("Upload test results")).toContain(
      "uses: actions/upload-artifact@v4"
    );
  });

  it("cleans only generated runner outputs before setup and publishes a freshness boundary", () => {
    const cleanup = step("Clean generated E2E outputs");
    expect(cleanup).toMatch(/^        id: clean_e2e_outputs\s*$/m);
    expect(cleanup).toContain("rm -rf -- playwright-report/ test-results/");
    const shell = cleanup.split("        run: |\n")[1].trim();
    expect(shell.split("\n").map(line => line.trim())).toEqual([
      "rm -rf -- playwright-report/ test-results/",
      'echo "started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$GITHUB_OUTPUT"',
    ]);
    expect(steps.indexOf(cleanup)).toBeGreaterThan(
      steps.indexOf(step("Checkout code"))
    );
    expect(steps.indexOf(cleanup)).toBeLessThan(
      steps.indexOf(step("Install pnpm"))
    );
    expect(steps.indexOf(cleanup)).toBeLessThan(
      steps.indexOf(step("Install dependencies"))
    );
  });

  it("comments even after setup failure with the actual E2E step outcome", () => {
    expect(commentStep).toContain(
      "if: github.event_name == 'pull_request' && always()"
    );
    expect(commentStep).toContain("uses: actions/github-script@v7");
    expect(commentStep).toContain(
      "E2E_OUTCOME: ${{ steps.e2e_tests.outcome }}"
    );
    expect(commentStep).toContain(
      "E2E_REPORTS_STARTED_AT: ${{ steps.clean_e2e_outputs.outputs.started_at }}"
    );
  });
});

describe("actual github-script comment runtime", () => {
  it("reads the report actually emitted by the isolated runner", async () => {
    expect(commentStep).toContain(
      "E2E_RESULT_FILE: ${{ runner.temp }}/nom035-e2e-real/test-results/results.json"
    );
    const { body, readFile } = await renderComment({
      resultFile: "/tmp/runner/nom035-e2e-real/test-results/results.json",
    });
    expect(readFile).toHaveBeenCalledWith(
      "/tmp/runner/nom035-e2e-real/test-results/results.json",
      "utf8"
    );
    expect(body).toContain("E2E tests passed.");
  });

  it.each(["skipped", "cancelled", "", "unknown"])(
    "does not claim tests ran when the E2E outcome is %j (including setup failure)",
    async outcome => {
      const { body, readFile } = await renderComment({
        outcome,
        // Even an apparently passing checked-in report must be ignored.
        report: report({ startTime: "2026-02-20T17:14:10.518Z", expected: 99 }),
      });
      expect(body).toContain("E2E tests did not complete");
      expect(body).toContain("No test results are claimed");
      expect(body).toContain(`outcome: \`${outcome || "unknown"}\``);
      expect(body).not.toContain("99");
      expect(readFile).not.toHaveBeenCalled();
      expectNoSuccess(body);
    }
  );

  it.each(["success", "failure"])(
    "does not call zero executed tests a success even when the step reports %s",
    async outcome => {
      const { body } = await renderComment({
        outcome,
        report: report({ expected: 0 }),
      });
      expect(body).toContain("Total: 0; executed: 0");
      expect(body).toContain("No tests were executed");
      expectNoSuccess(body);
    }
  );

  it("does not count skipped tests as executed/passed", async () => {
    const { body } = await renderComment({
      report: report({ expected: 0, skipped: 8 }),
    });
    expect(body).toContain("Expected (passed): 0");
    expect(body).toContain("Skipped: 8");
    expect(body).toContain("Total: 8; executed: 0");
    expect(body).toContain("No tests were executed");
    expectNoSuccess(body);
  });

  it("uses stats across projects and deeply nested suites, not top-level spec.ok counts", async () => {
    const results = report({
      expected: 7,
      unexpected: 2,
      flaky: 3,
      skipped: 4,
    });
    results.suites = [
      {
        title: "file",
        specs: [],
        suites: [
          {
            title: "describe",
            specs: [{ title: "one spec, multiple projects", ok: true }],
            suites: [
              {
                title: "nested describe",
                specs: [{ title: "another spec", ok: false }],
              },
            ],
          },
        ],
      },
    ];
    const { body } = await renderComment({
      outcome: "failure",
      report: results,
    });
    expect(body).toContain("Expected (passed): 7");
    expect(body).toContain("Unexpected (failed): 2");
    expect(body).toContain("Flaky: 3");
    expect(body).toContain("Skipped: 4");
    expect(body).toContain("Total: 16; executed: 12");
    expect(body).toContain("Run E2E tests failed");
    expectNoSuccess(body);
  });

  it("reports separate correct counts for a clean successful execution", async () => {
    const { body } = await renderComment({ report: report({ expected: 12 }) });
    expect(body).toContain("outcome: `success`");
    expect(body).toContain("Expected (passed): 12");
    expect(body).toContain("Unexpected (failed): 0");
    expect(body).toContain("Flaky: 0");
    expect(body).toContain("Skipped: 0");
    expect(body).toContain("Total: 12; executed: 12");
    expect(body).toContain("E2E tests passed.");
  });

  it("discloses skipped tests alongside actual passing tests", async () => {
    const { body } = await renderComment({
      report: report({ expected: 2, skipped: 4 }),
    });
    expect(body).toContain("Expected (passed): 2");
    expect(body).toContain("Total: 6; executed: 2");
    expect(body).toContain("Some tests were skipped");
  });

  it("discloses flaky tests without presenting them as a clean pass", async () => {
    const { body } = await renderComment({
      report: report({ expected: 2, flaky: 1 }),
    });
    expect(body).toContain("Expected (passed): 2");
    expect(body).toContain("Flaky: 1");
    expect(body).toContain("Total: 3; executed: 3");
    expect(body).toContain("not a clean pass");
    expectNoSuccess(body);
  });

  it("does not override a failing E2E step with apparently passing report counts", async () => {
    const { body } = await renderComment({ outcome: "failure" });
    expect(body).toContain("outcome: `failure`");
    expect(body).toContain("Run E2E tests failed");
    expect(body).toContain("Expected (passed): 3");
    expectNoSuccess(body);
  });

  it("does not override unexpected failures with a successful step outcome", async () => {
    const { body } = await renderComment({ report: report({ unexpected: 1 }) });
    expect(body).toContain("Unexpected (failed): 1");
    expect(body).toContain("report contains failures/errors");
    expectNoSuccess(body);
  });

  it("does not claim success in the presence of global reporter errors", async () => {
    const results = report();
    results.errors = [{ message: "Global teardown failed" }];
    const { body } = await renderComment({ report: results });
    expect(body).toContain("Report errors: 1");
    expect(body).toContain("report contains failures/errors");
    expectNoSuccess(body);
  });

  it.each(["success", "failure"])(
    "does not confirm success with a missing report and outcome %s",
    async outcome => {
      const { body } = await renderComment({ outcome, missingReport: true });
      expect(body).toContain("No valid current-run report");
      expect(body).toContain("success cannot be confirmed");
      expectNoSuccess(body);
    }
  );

  it("rejects invalid JSON", async () => {
    const { body } = await renderComment({ rawReport: "{invalid" });
    expect(body).toContain("No valid current-run report");
    expectNoSuccess(body);
  });

  it.each([
    "2026-02-20T17:14:10.518Z",
    "invalid-date",
    undefined,
    new Date(Date.now() + 86_400_000).toISOString(),
  ])(
    "rejects stale, invalid, missing or future report startTime %j",
    async startTime => {
      const { body } = await renderComment({
        report: report({ startTime, expected: 99 }),
      });
      expect(body).toContain("No valid current-run report");
      expect(body).not.toContain("Expected (passed): 99");
      expectNoSuccess(body);
    }
  );

  it.each(["", "invalid-date"])(
    "cannot trust a report if cleanup did not supply a valid timestamp %j",
    async startedAt => {
      const { body } = await renderComment({ startedAt });
      expect(body).toContain("No valid current-run report");
      expectNoSuccess(body);
    }
  );

  it.each([
    { expected: -1 },
    { unexpected: "1" },
    { flaky: 0.5 },
    { skipped: null },
    { expected: undefined },
    { expected: Number.MAX_SAFE_INTEGER + 1 },
    { expected: Number.MAX_SAFE_INTEGER, unexpected: 1 },
  ])("rejects malformed statistics %j", async stats => {
    const { body } = await renderComment({ report: report(stats) });
    expect(body).toContain("No valid current-run report");
    expectNoSuccess(body);
  });

  it("rejects a malformed global errors field instead of overlooking it", async () => {
    const { body } = await renderComment({
      report: { ...report(), errors: {} },
    });
    expect(body).toContain("No valid current-run report");
    expectNoSuccess(body);
  });
});
