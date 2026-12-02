import { describe, expect, it } from 'vitest'
import { type LintRuleToggles } from '@shared/api'
import { DEFAULT_LINT_RULES, LINT_RULES } from '@shared/constants'
import { hasEnabledLintRule, isLintRuleEnabled, lintProblems } from './format'

const allOff = (): LintRuleToggles =>
  Object.fromEntries(LINT_RULES.map((rule) => [rule, false])) as LintRuleToggles

describe('format lint helpers', () => {
  it('excludes palette from default problem counts and enables all 7 Hytale rules by default', () => {
    expect(isLintRuleEnabled('palette')).toBe(false)
    expect(isLintRuleEnabled('filler_broken')).toBe(true)
    expect(isLintRuleEnabled('support')).toBe(true)
    expect(lintProblems({ palette: 104, filler_broken: 5, support: 3, dark: 2 })).toBe(10)
  })

  it('respects individual Hytale rule toggles', () => {
    const counts = { palette: 104, filler_broken: 5, support: 4778, dark: 9752, clip: 1 }
    expect(lintProblems(counts, { ...DEFAULT_LINT_RULES, filler_broken: false })).toBe(14531)
    expect(lintProblems(counts, { ...DEFAULT_LINT_RULES, support: false, dark: false })).toBe(6)
    expect(lintProblems(counts, allOff())).toBe(0)
  })

  it('reports whether at least one lint rule is enabled', () => {
    expect(hasEnabledLintRule(DEFAULT_LINT_RULES)).toBe(true)
    expect(hasEnabledLintRule(allOff())).toBe(false)
    expect(hasEnabledLintRule({ ...allOff(), gap: true })).toBe(true)
  })
})
