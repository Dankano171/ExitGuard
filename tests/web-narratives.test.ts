import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const app = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
const appAst = ts.createSourceFile("app.js", app, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");

function extractFunction(name: string): string {
  let source = "";
  const visit = (node: ts.Node): void => {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === name
    ) source = node.getText(appAst);
    ts.forEachChild(node, visit);
  };
  visit(appAst);
  if (!source) throw new Error(`Missing ${name} in web/app.js`);
  return source;
}

type NarrativeRecord = Record<string, unknown>;
type RenderNarrative = (data: unknown, mint: string) => string;
type NarrativeFetch = (
  url: string,
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
type LoadNarratives = (fetchImpl: NarrativeFetch) => Promise<unknown | null>;

function appFunction<T>(name: string): T {
  return runInNewContext(`${extractFunction(name)}; ${name}`, {}) as T;
}

function exportData(
  mint: string,
  overrides: Record<string, unknown> = {},
): NarrativeRecord {
  return {
    generatedAt: "2026-12-13T10:00:00.000Z",
    provider: "gemini",
    model: "configured-model",
    entries: [{
      mint,
      verdict: "WATCH",
      inputHash: "hash",
      text: {
        summary: "Grounded summary.",
        unknowns: "One data gap.",
        nearThresholds: "One factor is close.",
      },
      factsUsed: ["F1", "F2"],
      validation: { checks: Array.from({ length: 9 }, (_, i) => `check-${i}`), passed: true },
    }],
    fallbacks: [],
    ...overrides,
  };
}

describe("optional evidence note UI", () => {
  it("renders a matching validated entry as a collapsed, labeled research note", () => {
    const render = appFunction<RenderNarrative>("renderOptionalEvidenceNote");
    const rendered = render(exportData("MintA"), "MintA");

    expect(rendered).toContain('<details class="optional-evidence-note">');
    expect(rendered).not.toContain("<details class=\"optional-evidence-note\" open");
    expect(rendered).toContain("Optional Evidence Note");
    expect(rendered).toContain(
      "Optional CI Explainer • Non-Decision • Grounded in Exported Facts",
    );
    expect(rendered).toContain("configured-model");
    expect(rendered).toContain("2026-12-13T10:00:00.000Z");
    expect(rendered).toContain("9 checks passed");
    expect(rendered).toContain("<h4>Summary</h4><p>Grounded summary.</p>");
    expect(rendered).toContain("<h4>Data Gaps &amp; Unknowns</h4><p>One data gap.</p>");
    expect(rendered).toContain("<h4>Near Thresholds</h4><p>One factor is close.</p>");
    expect(rendered).toContain("Facts used: F1, F2");
  });

  it("silently hides missing, invalid, unmatched, and fallback narratives", async () => {
    const load = appFunction<LoadNarratives>("loadNarrativeData");
    const render = appFunction<RenderNarrative>("renderOptionalEvidenceNote");
    const warnings: string[] = [];
    const warn = console.warn;
    const error = console.error;
    console.warn = (...args: unknown[]) => warnings.push(args.join(" "));
    console.error = (...args: unknown[]) => warnings.push(args.join(" "));
    try {
      expect(await load(async () => ({
        ok: false,
        json: async () => null,
      }))).toBeNull();
      expect(await load(async () => ({
        ok: true,
        json: async () => { throw new SyntaxError("invalid JSON"); },
      }))).toBeNull();
    } finally {
      console.warn = warn;
      console.error = error;
    }

    expect(render(null, "MintA")).toBe("");
    expect(render(exportData("OtherMint"), "MintA")).toBe("");
    expect(render(exportData("MintA", {
      fallbacks: [{ mint: "MintA", status: "fallback", reason: "unavailable" }],
    }), "MintA")).toBe("");
    expect(warnings).toEqual([]);
  });

  it("escapes narrative, metadata, and fact identifiers before creating markup", () => {
    const render = appFunction<RenderNarrative>("renderOptionalEvidenceNote");
    const rendered = render(exportData("<mint>", {
      model: `<model onmouseover="x">`,
      entries: [{
        mint: "<mint>",
        text: {
          summary: `<img src=x onerror="alert(1)">`,
          unknowns: `</p><script>bad()</script>`,
          nearThresholds: `" onfocus='bad'`,
        },
        factsUsed: ["<F1>"],
        validation: { checks: ["<check>"], passed: true },
      }],
    }), "<mint>");

    expect(rendered).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(rendered).toContain("&lt;/p&gt;&lt;script&gt;bad()&lt;/script&gt;");
    expect(rendered).toContain("&quot; onfocus=&#39;bad&#39;");
    expect(rendered).toContain("&lt;model onmouseover=&quot;x&quot;&gt;");
    expect(rendered).toContain("Facts used: &lt;F1&gt;");
    expect(rendered).not.toContain("<script>");
    expect(rendered).not.toContain("<img");
  });

  it("preserves existing required ids and all five SPA hash routes", () => {
    const routes = ["dashboard", "watchlist", "agent-report", "dry-run-gate", "evidence"];
    for (const route of routes) {
      expect(html).toContain(`href="#${route}"`);
      expect(html).toContain(`data-view="${route}"`);
    }
    for (const id of [
      "status-watchlist",
      "token-overview",
      "evidence-inspector-content",
      "live-cards",
      "incident-history-list",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
  });
});
