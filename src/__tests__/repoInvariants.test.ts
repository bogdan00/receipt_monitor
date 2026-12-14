import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { THEME_IDS } from '../storage/prefs';

const REPO_ROOT = path.resolve(__dirname, '../..');
const E2E_DIR = path.join(REPO_ROOT, 'e2e');
const CUJ_DIR = path.join(REPO_ROOT, 'cuj');
const ADR_DIR = path.join(REPO_ROOT, 'adr');

function collectFiles(dir: string, predicate: (name: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, predicate));
    } else if (entry.isFile() && predicate(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Repository E2E, CUJ, ADR & systemic guardrail invariants', () => {
  const e2eFiles = fs.existsSync(E2E_DIR)
    ? fs
        .readdirSync(E2E_DIR)
        .filter((f) => f.endsWith('.ts'))
        .sort()
    : [];
  const cujSpecFiles = e2eFiles.filter((f) => f.startsWith('cuj-') && f.endsWith('.spec.ts'));

  it('requires every CUJ E2E spec to import test/expect from ./fixtures', () => {
    expect(cujSpecFiles.length).toBeGreaterThan(0);

    for (const file of cujSpecFiles) {
      const src = fs.readFileSync(path.join(E2E_DIR, file), 'utf8');
      expect(
        src,
        `${file} must import { test, expect } from './fixtures' instead of '@playwright/test'`,
      ).toMatch(/from\s+['"]\.\/fixtures['"]/);
      expect(
        src,
        `${file} must not import directly from '@playwright/test'`,
      ).not.toMatch(/from\s+['"]@playwright\/test['"]/);
    }
  });

  it('forbids fixed sleeps (waitForTimeout / setTimeout) across all e2e/ files', () => {
    for (const file of e2eFiles) {
      const src = fs.readFileSync(path.join(E2E_DIR, file), 'utf8');
      expect(src, `${file} must not call waitForTimeout(...)`).not.toMatch(/\bwaitForTimeout\s*\(/);
      expect(src, `${file} must not call setTimeout(...)`).not.toMatch(/\bsetTimeout\s*\(/);
    }
  });

  it('maintains 1-to-1 mapping between cuj/CUJ-*.md docs, cuj/README.md, and e2e/cuj-*.spec.ts', () => {
    const readme = fs.readFileSync(path.join(CUJ_DIR, 'README.md'), 'utf8');
    const cujDocs = fs
      .readdirSync(CUJ_DIR)
      .filter((f) => /^CUJ-\d+-.*\.md$/.test(f))
      .sort();

    expect(cujDocs.length).toBe(cujSpecFiles.length);

    for (const doc of cujDocs) {
      const expectedSpec = `${doc.replace(/\.md$/, '').toLowerCase()}.spec.ts`;
      expect(cujSpecFiles, `Missing matching E2E spec ${expectedSpec} for ${doc}`).toContain(
        expectedSpec,
      );
      expect(readme, `${doc} must be registered in cuj/README.md`).toContain(doc);
    }
  });

  it('registers every adr/ADR-*.md document in adr/README.md and keeps CUJ <-> ADR cross-links valid', () => {
    const adrReadme = fs.readFileSync(path.join(ADR_DIR, 'README.md'), 'utf8');
    const adrDocs = fs
      .readdirSync(ADR_DIR)
      .filter((f) => /^ADR-\d+-.*\.md$/.test(f))
      .sort();

    expect(adrDocs.length).toBeGreaterThan(0);

    for (const doc of adrDocs) {
      expect(adrReadme, `${doc} must be registered in adr/README.md`).toContain(doc);
    }

    const linkPattern = /\]\((\.\.?\/[^)#\s]+)\)/g;
    for (const dir of [CUJ_DIR, ADR_DIR]) {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
      for (const file of files) {
        const fullPath = path.join(dir, file);
        const content = fs.readFileSync(fullPath, 'utf8');
        let match: RegExpExecArray | null;
        while ((match = linkPattern.exec(content)) !== null) {
          const targetRel = match[1];
          const resolved = path.resolve(dir, targetRel);
          expect(
            fs.existsSync(resolved),
            `Broken relative link (${targetRel}) in ${path.relative(REPO_ROOT, fullPath)}`,
          ).toBe(true);
        }
      }
    }
  });

  it('forbids mobile horizontal-overflow CSS footguns and enforces 1-to-1 theme file isolation', () => {
    const cssFiles = collectFiles(path.join(REPO_ROOT, 'src'), (n) => n.endsWith('.css'));

    for (const file of cssFiles) {
      const rel = path.relative(REPO_ROOT, file);
      const css = fs.readFileSync(file, 'utf8');
      expect(
        css,
        `${rel}: use repeat(N, minmax(0, 1fr)) instead of bare 1fr 1fr tracks`,
      ).not.toMatch(/grid-template-columns\s*:\s*[^;]*\b1fr\s+1fr\b/);
    }

    const globalCss = fs.readFileSync(path.join(REPO_ROOT, 'src/styles/global.css'), 'utf8');
    expect(globalCss).not.toMatch(/overflow-x\s*:\s*hidden/);
    expect(globalCss).not.toMatch(/overscroll-behavior(?:-x)?\s*:\s*none/);

    // 1-to-1 theme registry <-> CSS file <-> @import in tokens.css
    const tokensCss = fs.readFileSync(path.join(REPO_ROOT, 'src/styles/tokens.css'), 'utf8');
    const themesDir = path.join(REPO_ROOT, 'src/styles/themes');
    const themeFiles = fs
      .readdirSync(themesDir)
      .filter((f) => f.endsWith('.css'))
      .map((f) => f.replace(/\.css$/, ''))
      .sort();
    expect(themeFiles).toEqual([...THEME_IDS].sort());
    for (const id of THEME_IDS) {
      expect(tokensCss).toContain(`./themes/${id}.css`);
    }
  });

  it('enforces single timeout-bounded HTTP boundary across src/api and src/sync and neutralizes runtime proxy env in E2E fixtures', () => {
    for (const relDir of ['src/api', 'src/sync']) {
      const absDir = path.join(REPO_ROOT, relDir);
      if (!fs.existsSync(absDir)) continue;
      const files = fs.readdirSync(absDir).filter((f) => /\.(ts|tsx)$/.test(f));
      for (const file of files) {
        const src = fs.readFileSync(path.join(absDir, file), 'utf8');
        expect(
          src,
          `${relDir}/${file} must route all HTTP calls through fetchWithTimeout`,
        ).not.toMatch(/\bfetch\s*\(/);
      }
    }

    const helperSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/utils/fetchWithTimeout.ts'),
      'utf8',
    );
    expect(helperSrc).toContain('AbortController');

    const fixturesSrc = fs.readFileSync(path.join(E2E_DIR, 'fixtures.ts'), 'utf8');
    expect(fixturesSrc).toContain('__RECEIPT_MONITOR_PROXY_URL__');
    expect(fixturesSrc).toContain('__RECEIPT_MONITOR_PROXY_KEY__');

    const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ciYml).not.toMatch(/VITE_[A-Z0-9_]*\s*:\s*.*PROXY_ACCESS_KEY/);
  });

  it('enforces centralized exhaustive status classification (zero inline status || chains in views/components)', () => {
    const uiFiles = [
      ...collectFiles(path.join(REPO_ROOT, 'src/views'), (n) => n.endsWith('.tsx')),
      ...collectFiles(path.join(REPO_ROOT, 'src/components'), (n) => n.endsWith('.tsx')),
    ];
    for (const file of uiFiles) {
      const rel = path.relative(REPO_ROOT, file);
      const src = fs.readFileSync(file, 'utf8');
      expect(
        src,
        `${rel} must classify SyncStatus/DepletionUrgency via src/utils/statusClassifier.ts instead of inline || chains`,
      ).not.toMatch(
        /(?:status|urgency)\s*===\s*['"][^'"]+['"]\s*\|\|\s*(?:[a-zA-Z0-9_.]+\.)?(?:status|urgency)\s*===/,
      );
    }
  });

  it('enforces compile-time Required<Entity> sentinels in modelFieldPreservation.test.ts', () => {
    const src = fs.readFileSync(
      path.join(REPO_ROOT, 'src/__tests__/modelFieldPreservation.test.ts'),
      'utf8',
    );
    expect(src).toContain('Required<Receipt>');
    expect(src).toContain('Required<TrackedProduct>');
    expect(src).toContain('Required<ProductAlias>');
  });

  it('enforces two-tier formal verification parity (Shared IR, real mounted hook conformance, Z3 compiler, and CI/precheck parity)', () => {
    const formalSpecsDir = path.join(REPO_ROOT, 'src/formal/specs');
    const specs = fs.readdirSync(formalSpecsDir).filter((f) => f.endsWith('Spec.ts'));
    expect(specs.length).toBeGreaterThan(0);

    const formalTestsDir = path.join(REPO_ROOT, 'src/formal/__tests__');
    const tests = fs
      .readdirSync(formalTestsDir)
      .filter((f) => /\.test\.tsx?$/.test(f));

    for (const spec of specs) {
      const baseName = spec.replace(/Spec\.ts$/, '');
      const specSrc = fs.readFileSync(path.join(formalSpecsDir, spec), 'utf8');
      const tier1Files = tests.filter(
        (t) => t.startsWith(baseName) && !t.endsWith('.formal.test.ts'),
      );
      expect(
        tier1Files.length,
        `Missing Tier 1 formal test for src/formal/specs/${spec}`,
      ).toBeGreaterThan(0);

      if (/export function create\w+Lts\b/.test(specSrc)) {
        const combinedTier1Src = tier1Files
          .map((t) => fs.readFileSync(path.join(formalTestsDir, t), 'utf8'))
          .join('\n');
        expect(combinedTier1Src).toMatch(/\bverifyConformance\s*[<(]/);
        // Must bind to real mounted React hook, not solely pure reducer
        expect(combinedTier1Src).toContain('renderHook');
      }
    }

    const z3Suites = tests.filter((t) => t.endsWith('.formal.test.ts'));
    expect(z3Suites.length).toBeGreaterThan(0);
    for (const suite of z3Suites) {
      const src = fs.readFileSync(path.join(formalTestsDir, suite), 'utf8');
      expect(src, `${suite} must compile from ../core/z3ExprCompiler`).toContain(
        '../core/z3ExprCompiler',
      );
      expect(src, `${suite} must import shared IR from ../specs/`).toContain('../specs/');
    }

    // Default vite.config.ts excludes *.formal.test.ts; precheck & CI both run test:formal + typecheck + test + build + test:e2e
    const viteCfg = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
    expect(viteCfg).toContain('**/*.formal.test.ts');

    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
    for (const requiredCmd of [
      'npm run typecheck',
      'npm test',
      'npm run test:formal',
      'npm run build',
      'npm run test:e2e',
    ]) {
      expect(pkg.scripts.precheck).toContain(requiredCmd);
      expect(ciYml).toContain(requiredCmd);
    }
  });

  it('keeps GCP Cloud Function deployment config in code (gcp-function/deploy.config.json) synced with entrypoint and CI workflow', () => {
    const cfgPath = path.join(REPO_ROOT, 'gcp-function/deploy.config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      functionName: string;
      region: string;
      runtime: string;
      entryPoint: string;
      memory: string;
      timeoutSeconds: number;
      maxInstances: number;
      concurrency: number;
      cpu?: number;
      allowedOrigins: string[];
    };

    expect(cfg.functionName).toMatch(/^[a-zA-Z][a-zA-Z0-9_-]{2,}$/);
    expect(cfg.region).toMatch(/^[a-z]+-[a-z]+\d+$/);
    expect(cfg.runtime).toBe('nodejs22');
    expect(cfg.timeoutSeconds).toBeGreaterThanOrEqual(10);
    expect(cfg.maxInstances).toBeGreaterThanOrEqual(1);
    // Cloud Run Gen 2 rejects concurrency > 1 when cpu < 1
    if (cfg.concurrency > 1) {
      expect(cfg.cpu ?? 0).toBeGreaterThanOrEqual(1);
    }
    expect(cfg.allowedOrigins).toContain('https://bogdan00.github.io');

    const indexSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'gcp-function/src/index.ts'),
      'utf8',
    );
    expect(indexSrc).toContain(`export async function ${cfg.entryPoint}(`);

    expect(
      fs.existsSync(path.join(REPO_ROOT, 'gcp-function/package-lock.json')),
      'gcp-function/package-lock.json must exist for deterministic `npm ci` in GitHub Actions',
    ).toBe(true);

    const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ciYml).toContain('gcp-function/deploy.config.json');
    expect(ciYml).toContain('deploy-gcp-function');
    expect(ciYml).toContain('build-pages');
    expect(ciYml).toContain('deploy-pages');
    // GitHub Actions rejects `secrets.*` inside job/step `if:` expressions
    expect(ciYml).not.toMatch(/^\s*if:.*\bsecrets\./m);
    // Forbid deprecated Node 20 GitHub Action majors & enforce security audit + Dependabot
    expect(ciYml).not.toMatch(/actions\/(?:checkout|setup-node|upload-artifact)@v[1-4]\b/);
    expect(ciYml).toContain('npm audit');
    expect(fs.existsSync(path.join(REPO_ROOT, '.github/dependabot.yml'))).toBe(true);

    // GitHub Pages build/upload and deploy MUST be separate jobs so:
    // 1. Runner spin-up separates artifact finalization from Twirp ListArtifacts lookup (actions/deploy-pages#451)
    // 2. "Re-run failed jobs" never re-uploads a duplicate github-pages artifact (actions/deploy-pages#338)
    const buildPagesIdx = ciYml.indexOf('\n  build-pages:\n');
    const deployPagesIdx = ciYml.indexOf('\n  deploy-pages:\n');
    expect(buildPagesIdx).toBeGreaterThan(-1);
    expect(deployPagesIdx).toBeGreaterThan(buildPagesIdx);
    const buildPagesBlock = ciYml.slice(buildPagesIdx, deployPagesIdx);
    const deployPagesBlock = ciYml.slice(deployPagesIdx);
    expect(buildPagesBlock).toContain('actions/upload-pages-artifact@v5');
    expect(buildPagesBlock).not.toContain('actions/deploy-pages');
    expect(deployPagesBlock).toMatch(/needs:\s*\[build-pages\]/);
    expect(deployPagesBlock).not.toContain('actions/upload-pages-artifact');
    expect(deployPagesBlock).toContain('actions/deploy-pages@v5');
    expect(deployPagesBlock).toContain("steps.deployment.outcome == 'failure'");
    expect(deployPagesBlock).toContain('steps.deployment_retry_1.outputs.page_url');

    // Local-to-CI subpath parity: Vite and Playwright must share the same production subpath
    const viteCfg = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
    const pwCfg = fs.readFileSync(path.join(REPO_ROOT, 'playwright.config.ts'), 'utf8');
    expect(viteCfg).toContain("'/receipt_monitor/'");
    expect(pwCfg).toContain("'/receipt_monitor/'");
  });

  it('forbids chained/nested ternaries across all production TS/TSX files and empty catch blocks in gcp-function/src', () => {
    const unwrapParens = (node: ts.Expression): ts.Expression => {
      let current = node;
      while (ts.isParenthesizedExpression(current)) {
        current = current.expression;
      }
      return current;
    };

    const prodFiles = [
      ...collectFiles(
        path.join(REPO_ROOT, 'src'),
        (n) => /\.(ts|tsx)$/.test(n) && !n.endsWith('.d.ts') && !n.includes('.test.'),
      ).filter((f) => !f.includes(`${path.sep}__tests__${path.sep}`)),
      ...collectFiles(
        path.join(REPO_ROOT, 'gcp-function/src'),
        (n) => /\.(ts|tsx)$/.test(n) && !n.endsWith('.d.ts'),
      ),
    ];

    const nestedTernaryViolations: string[] = [];
    const proxyEmptyCatchViolations: string[] = [];

    for (const file of prodFiles) {
      const rel = path.relative(REPO_ROOT, file);
      const src = fs.readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
      const isProxyFile = rel.startsWith(`gcp-function${path.sep}src${path.sep}`);

      const visit = (node: ts.Node): void => {
        if (ts.isConditionalExpression(node)) {
          const branches = [node.condition, node.whenTrue, node.whenFalse].map(unwrapParens);
          if (branches.some((b) => ts.isConditionalExpression(b))) {
            const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            nestedTernaryViolations.push(`${rel}:${pos.line + 1}`);
          }
        }
        if (isProxyFile && ts.isCatchClause(node) && node.block.statements.length === 0) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          proxyEmptyCatchViolations.push(`${rel}:${pos.line + 1}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(
      nestedTernaryViolations,
      'Replace chained/nested ternaries with small named helpers or flat early-return functions',
    ).toEqual([]);
    expect(
      proxyEmptyCatchViolations,
      'Handle all errors explicitly in gcp-function/src (zero empty/swallowed catch blocks)',
    ).toEqual([]);

    // Contract test guardrail: proxy tests MUST assert real outbound headers + retry/hysteresis
    const handlerTestSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'gcp-function/__tests__/handler.test.ts'),
      'utf8',
    );
    expect(handlerTestSrc).toContain("expect(hdrs.App).toBe('com.lidlplus.app')");
    expect(handlerTestSrc).toContain("expect(hdrs.Country).toBe('RO')");
    expect(handlerTestSrc).toContain("expect(hdrs['Accept-Language']).toBe('ro')");
    expect(handlerTestSrc).toContain('HysteresisCircuitBreaker');
  });
});
