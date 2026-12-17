/**
 * Declarative Journey-to-Test Impact Router for Receipt Monitor.
 * Completeness is enforced automatically by `src/__tests__/testImpactMap.test.ts`.
 */

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '__DOUBLE_STAR__')
    .replace(/\*/g, '[^/]*')
    .replace(/__DOUBLE_STAR__/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function matchesAny(file, patterns) {
  return patterns.some((p) => {
    if (p instanceof RegExp) return p.test(file);
    return globToRegExp(p).test(file);
  });
}

export const FULL_SUITE_PATTERNS = [
  'src/App.tsx',
  'src/main.tsx',
  'src/types/models.ts',
  'src/utils/statusClassifier.ts',
  'src/utils/fetchWithTimeout.ts',
  'src/styles/**',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vite.config.ts',
  'vitest.formal.config.ts',
  'playwright.config.ts',
  'index.html',
  'e2e/fixtures.ts',
  'src/formal/core/**',
  'src/test/**',
];

export const DOCS_ONLY_PATTERNS = [
  'README.md',
  'AGENTS.md',
  'cuj/**',
  'adr/**',
  'src/formal/README.md',
  'gcp-function/README.md',
];

export const JOURNEY_IMPACT_RULES = [
  {
    id: 'repo-infrastructure',
    label: 'Repository Invariants, Schema Sentinels & Impact Router',
    patterns: [
      'scripts/testImpactMap.mjs',
      'scripts/runAffectedTests.mjs',
      'src/__tests__/repoInvariants.test.ts',
      'src/__tests__/testImpactMap.test.ts',
      'src/__tests__/modelFieldPreservation.test.ts',
      'src/domain/entityMutations.ts',
      '.githooks/**',
      '.github/workflows/**',
    ],
    unitTests: [
      'src/__tests__/repoInvariants.test.ts',
      'src/__tests__/testImpactMap.test.ts',
      'src/__tests__/modelFieldPreservation.test.ts',
    ],
    formalZ3Tests: [],
    e2eSpecs: [],
    runPerf: false,
  },
  {
    id: 'cuj-01-pantry-forecast',
    label: 'CUJ-01 Pantry Depletion Forecast Dashboard & Shopping List',
    patterns: [
      'src/views/PantryView.tsx',
      'src/views/ShoppingListView.tsx',
      'src/domain/forecast.ts',
      'src/domain/normalization.ts',
      'src/domain/offerMatching.ts',
      'src/domain/productClustering.ts',
      'src/domain/sampleData.ts',
      'src/storage/prefs.ts',
      'src/domain/__tests__/forecast.test.ts',
      'src/domain/__tests__/offerMatching.test.ts',
      'src/domain/__tests__/productClustering.test.ts',
      'src/formal/specs/forecastMathSpec.ts',
      'src/formal/__tests__/forecastMath.*',
      'e2e/cuj-01-pantry-forecast-dashboard.spec.ts',
    ],
    unitTests: [
      'src/domain/__tests__/forecast.test.ts',
      'src/domain/__tests__/offerMatching.test.ts',
      'src/domain/__tests__/productClustering.test.ts',
      'src/formal/__tests__/forecastMath.modelCheck.test.ts',
    ],
    formalZ3Tests: ['src/formal/__tests__/forecastMath.z3.formal.test.ts'],
    e2eSpecs: ['e2e/cuj-01-pantry-forecast-dashboard.spec.ts'],
    runPerf: false,
  },
  {
    id: 'cuj-02-ingestion-sync',
    label: 'CUJ-02 Lidl RO Receipt Sync, Proxy & Import',
    patterns: [
      'src/views/SyncView.tsx',
      'src/api/**',
      'src/sync/**',
      'src/utils/changelog.ts',
      'src/utils/appUpdate.ts',
      'src/utils/__tests__/appUpdate.test.ts',
      'src/utils/keyObfuscation.ts',
      'src/utils/__tests__/keyObfuscation.test.ts',
      'src/utils/pairingLink.ts',
      'src/utils/__tests__/pairingLink.test.ts',
      'src/utils/pwaInstall.ts',
      'src/utils/__tests__/pwaInstall.test.ts',
      'src/domain/receiptParser.ts',
      'src/domain/__tests__/receiptParser.test.ts',
      'src/formal/specs/syncCoordinatorSpec.ts',
      'src/formal/__tests__/syncCoordinator.*',
      'gcp-function/**',
      'e2e/cuj-02-receipt-ingestion-and-sync.spec.ts',
    ],
    unitTests: [
      'src/domain/__tests__/receiptParser.test.ts',
      'src/sync/__tests__/syncProgress.test.ts',
      'src/utils/__tests__/appUpdate.test.ts',
      'src/utils/__tests__/keyObfuscation.test.ts',
      'src/utils/__tests__/pairingLink.test.ts',
      'src/utils/__tests__/pwaInstall.test.ts',
      'src/formal/__tests__/syncCoordinator.modelCheck.test.tsx',
      'gcp-function/__tests__/handler.test.ts',
    ],
    formalZ3Tests: ['src/formal/__tests__/syncCoordinator.z3.formal.test.ts'],
    e2eSpecs: ['e2e/cuj-02-receipt-ingestion-and-sync.spec.ts'],
    runPerf: false,
  },
  {
    id: 'cuj-03-product-detail',
    label: 'CUJ-03 Product Detail, Overrides, Price Graphs & Alias Merging',
    patterns: [
      'src/components/ProductDetailSheet.tsx',
      'src/components/PriceHistoryChart.tsx',
      'src/domain/priceHistory.ts',
      'src/domain/__tests__/priceHistory.test.ts',
      'src/utils/debugExport.ts',
      'e2e/cuj-03-product-detail-and-aliases.spec.ts',
    ],
    unitTests: [
      'src/domain/__tests__/forecast.test.ts',
      'src/domain/__tests__/priceHistory.test.ts',
    ],
    formalZ3Tests: [],
    e2eSpecs: ['e2e/cuj-03-product-detail-and-aliases.spec.ts'],
    runPerf: false,
  },
  {
    id: 'cuj-04-receipts-explorer',
    label: 'CUJ-04 Receipts Explorer, Storage & Offline Resilience',
    patterns: [
      'src/views/ReceiptsView.tsx',
      'src/components/ReceiptDetailSheet.tsx',
      'src/storage/db.ts',
      'src/storage/__tests__/db.test.ts',
      'public/**',
      'e2e/cuj-04-receipts-explorer-and-offline-pwa.spec.ts',
    ],
    unitTests: ['src/storage/__tests__/db.test.ts'],
    formalZ3Tests: [],
    e2eSpecs: ['e2e/cuj-04-receipts-explorer-and-offline-pwa.spec.ts'],
    runPerf: false,
  },
];

export function planAffectedTests(rawFiles) {
  const files = Array.from(
    new Set(
      (rawFiles ?? [])
        .map((f) => String(f).replace(/\\/g, '/').replace(/^\.\//, '').trim())
        .filter(Boolean),
    ),
  );

  if (files.length === 0) {
    return {
      mode: 'none',
      reason: 'No changed files',
      matchedJourneys: [],
      runTypecheck: false,
      unitTests: [],
      formalZ3Tests: [],
      e2eSpecs: [],
      runPerf: false,
    };
  }

  const fullTrigger = files.find((f) => matchesAny(f, FULL_SUITE_PATTERNS));
  if (fullTrigger) {
    return {
      mode: 'full',
      reason: `Cross-cutting core file changed: ${fullTrigger}`,
      matchedJourneys: ['ALL'],
      runTypecheck: true,
      unitTests: [],
      formalZ3Tests: [],
      e2eSpecs: [],
      runPerf: true,
    };
  }

  const allDocs = files.every((f) => matchesAny(f, DOCS_ONLY_PATTERNS));
  if (allDocs) {
    return {
      mode: 'docs',
      reason: 'Documentation-only change',
      matchedJourneys: ['docs'],
      runTypecheck: false,
      unitTests: ['src/__tests__/repoInvariants.test.ts'],
      formalZ3Tests: [],
      e2eSpecs: [],
      runPerf: false,
    };
  }

  const matchedJourneys = [];
  const unitTests = new Set();
  const formalZ3Tests = new Set();
  const e2eSpecs = new Set();
  let runPerf = false;

  for (const rule of JOURNEY_IMPACT_RULES) {
    if (files.some((f) => matchesAny(f, rule.patterns))) {
      matchedJourneys.push(rule.id);
      for (const u of rule.unitTests) unitTests.add(u);
      for (const z of rule.formalZ3Tests) formalZ3Tests.add(z);
      for (const e of rule.e2eSpecs) e2eSpecs.add(e);
      if (rule.runPerf) runPerf = true;
    }
  }

  if (matchedJourneys.length === 0) {
    const unmappedCode = files.find((f) => /^(src|e2e|public|gcp-function)\//.test(f));
    if (unmappedCode) {
      return {
        mode: 'full',
        reason: `Unmapped code file changed: ${unmappedCode}`,
        matchedJourneys: ['ALL'],
        runTypecheck: true,
        unitTests: [],
        formalZ3Tests: [],
        e2eSpecs: [],
        runPerf: true,
      };
    }
    return {
      mode: 'none',
      reason: 'No key journey files changed',
      matchedJourneys: [],
      runTypecheck: false,
      unitTests: [],
      formalZ3Tests: [],
      e2eSpecs: [],
      runPerf: false,
    };
  }

  return {
    mode: 'scoped',
    reason: `Matched journeys: ${matchedJourneys.join(', ')}`,
    matchedJourneys,
    runTypecheck: true,
    unitTests: Array.from(unitTests).sort(),
    formalZ3Tests: Array.from(formalZ3Tests).sort(),
    e2eSpecs: Array.from(e2eSpecs).sort(),
    runPerf,
  };
}
