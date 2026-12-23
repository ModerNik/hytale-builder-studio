export const HYTALE_PATCHLINES = ['release', 'pre-release'] as const
export type HytalePatchline = (typeof HYTALE_PATCHLINES)[number]
export const DEFAULT_HYTALE_PATCHLINE: HytalePatchline = 'release'

export const HYTALE_PATCHLINE_LABELS: Record<HytalePatchline, string> = {
  release: 'Release',
  'pre-release': 'Pre-release'
}

export const EXPORT_FORMATS = ['prefab.json', 'lpf'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]

export interface ExportFormatInfo {
  readonly id: ExportFormat
  readonly extension: string
  readonly label: string
  readonly description: string
}

export const EXPORT_FORMAT_INFO: Record<ExportFormat, ExportFormatInfo> = {
  'prefab.json': {
    id: 'prefab.json',
    extension: '.prefab.json',
    label: 'Prefab JSON',
    description: 'v8 JSON · Default, for builds under 300k blocks'
  },
  lpf: {
    id: 'lpf',
    extension: '.lpf',
    label: 'Binary LPF',
    description: 'v22 Binary · Compact format for large prefabs'
  }
}

export const HYTALE_EXPORT_MODES = ['world', 'asset-pack', 'folder'] as const
export type HytaleExportMode = (typeof HYTALE_EXPORT_MODES)[number]

export function isHytalePatchline(value: string): value is HytalePatchline {
  return (HYTALE_PATCHLINES as readonly string[]).includes(value)
}

/** Supported export formats for Hytale builds, default first (matches hyb.export.supported_formats). */
export function supportedExportFormats(): readonly ExportFormat[] {
  return EXPORT_FORMATS
}

export function defaultExportFormat(): ExportFormat {
  return EXPORT_FORMATS[0]
}
