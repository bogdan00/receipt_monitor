export interface JourneyImpactRule {
  id: string;
  label: string;
  patterns: Array<string | RegExp>;
  unitTests: string[];
  formalZ3Tests: string[];
  e2eSpecs: string[];
  runPerf: boolean;
}

export interface AffectedTestPlan {
  mode: 'none' | 'docs' | 'scoped' | 'full';
  reason: string;
  matchedJourneys: string[];
  runTypecheck: boolean;
  unitTests: string[];
  formalZ3Tests: string[];
  e2eSpecs: string[];
  runPerf: boolean;
}

export const FULL_SUITE_PATTERNS: string[];
export const DOCS_ONLY_PATTERNS: string[];
export const JOURNEY_IMPACT_RULES: JourneyImpactRule[];
export function planAffectedTests(rawFiles: string[]): AffectedTestPlan;
