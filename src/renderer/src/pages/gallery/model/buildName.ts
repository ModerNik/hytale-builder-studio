import { PROJECT_NAME_MAX_LENGTH } from '@shared/constants'
import { normalizeProjectName, projectNameIssue } from '@shared/project-name'

/** A free project name from a prefab file name ("My House (2).prefab.json" → "My House (2)"), or ''. */
export function nameFromFile(file: string, taken: string[]): string {
  const clean = file
    .replace(/\.prefab\.json$/i, '')
    .replace(/\.[^.]*$/, '')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PROJECT_NAME_MAX_LENGTH)
    .trim()
  const takenSet = new Set(taken.map(normalizeProjectName))
  return !projectNameIssue(clean) && !takenSet.has(normalizeProjectName(clean)) ? clean : ''
}
