export { comparisonBaseline, type ComparedVersion } from '@/entities/build/model/diff'

export function toggleComparedVersion(selected: string[], path: string): string[] {
  if (selected.includes(path)) return selected.filter((item) => item !== path)
  return selected.length < 4 ? [...selected, path] : selected
}
