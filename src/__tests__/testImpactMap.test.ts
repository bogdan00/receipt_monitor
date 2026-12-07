import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { JOURNEY_IMPACT_RULES, planAffectedTests } from '../../scripts/testImpactMap.mjs';

const REPO_ROOT = path.resolve(__dirname, '../..');

describe('Journey-to-Test Impact Router (scripts/testImpactMap.mjs)', () => {
  it('maps every e2e/cuj-*.spec.ts, src/**/*.test.ts(x), and gcp-function/**/*.test.ts with zero orphans', () => {
    const e2eDir = path.join(REPO_ROOT, 'e2e');
    const actualE2eSpecs = fs.existsSync(e2eDir)
      ? fs
          .readdirSync(e2eDir)
          .filter((f) => f.startsWith('cuj-') && f.endsWith('.spec.ts'))
          .map((f) => `e2e/${f}`)
          .sort()
      : [];

    const mappedUnitAndZ3Tests = new Set<string>();
    const mappedE2eSpecs = new Set<string>();

    for (const rule of JOURNEY_IMPACT_RULES) {
      for (const spec of rule.e2eSpecs) {
        mappedE2eSpecs.add(spec);
        expect(
          fs.existsSync(path.join(REPO_ROOT, spec)),
          `Missing E2E spec referenced by rule "${rule.id}": ${spec}`,
        ).toBe(true);
      }
      for (const u of rule.unitTests) {
        mappedUnitAndZ3Tests.add(u);
        expect(
          fs.existsSync(path.join(REPO_ROOT, u)),
          `Missing unit test referenced by rule "${rule.id}": ${u}`,
        ).toBe(true);
      }
      for (const z of rule.formalZ3Tests) {
        mappedUnitAndZ3Tests.add(z);
        expect(
          fs.existsSync(path.join(REPO_ROOT, z)),
          `Missing Z3 formal test referenced by rule "${rule.id}": ${z}`,
        ).toBe(true);
      }
    }

    for (const spec of actualE2eSpecs) {
      expect(
        mappedE2eSpecs.has(spec),
        `${spec} must be registered in scripts/testImpactMap.mjs`,
      ).toBe(true);
    }

    const collectTests = (dir: string): string[] => {
      if (!fs.existsSync(dir)) return [];
      const results: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist') continue;
          results.push(...collectTests(full));
        } else if (/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.eval.test.ts')) {
          results.push(path.relative(REPO_ROOT, full).replace(/\\/g, '/'));
        }
      }
      return results;
    };

    const allTests = [
      ...collectTests(path.join(REPO_ROOT, 'src')),
      ...collectTests(path.join(REPO_ROOT, 'gcp-function')),
    ].sort();

    for (const testFile of allTests) {
      expect(
        mappedUnitAndZ3Tests.has(testFile),
        `${testFile} must be mapped in scripts/testImpactMap.mjs`,
      ).toBe(true);
    }
  });

  it('exits early (mode=none) when no key journey files changed', () => {
    expect(planAffectedTests([]).mode).toBe('none');
    expect(planAffectedTests(['.gitignore']).mode).toBe('none');
  });

  it('routes docs-only edits to repoInvariants.test.ts', () => {
    const plan = planAffectedTests(['README.md', 'AGENTS.md']);
    expect(plan.mode).toBe('docs');
    expect(plan.runTypecheck).toBe(false);
    expect(plan.unitTests).toEqual(['src/__tests__/repoInvariants.test.ts']);
  });

  it('escalates cross-cutting core edits to full verification', () => {
    expect(planAffectedTests(['src/App.tsx']).mode).toBe('full');
    expect(planAffectedTests(['src/types/models.ts']).mode).toBe('full');
    expect(planAffectedTests(['e2e/fixtures.ts']).mode).toBe('full');
  });
});
