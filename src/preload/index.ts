// Sandboxed preload: the renderer gets window.studio and never ipcRenderer itself.
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  Channel,
  ContractChannel,
  ContractRequest,
  ContractResponse,
  PreloadPerfTiming,
  StudioApi
} from '@shared/api'

const preloadStartMs = Math.round(performance.now() * 100) / 100
performance.mark?.('bs:preload-start')

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- main's handlers are typed by StudioApi below
const invoke = (channel: Channel, arg?: unknown): Promise<any> => ipcRenderer.invoke(channel, arg)
const invokeContract = <C extends ContractChannel>(
  channel: C,
  arg: ContractRequest<C>
): Promise<ContractResponse<C>> => ipcRenderer.invoke(channel, arg)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function on(channel: string, cb: (payload: any) => void): () => void {
  const listener = (_: unknown, payload: unknown): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => void ipcRenderer.removeListener(channel, listener)
}

const studio: StudioApi = {
  window: {
    controls: process.platform !== 'darwin',
    state: () => invoke('window:state'),
    minimize: () => invoke('window:minimize'),
    toggleMaximize: () => invoke('window:toggleMaximize'),
    close: () => invoke('window:close'),
    onState: (cb) => on('window:state', cb)
  },
  setup: {
    prepare: () => invoke('setup:prepare'),
    suggestion: () => invoke('setup:suggestion'),
    progress: (progress) => invoke('setup:progress', progress),
    pickFile: (path) => invoke('setup:pickFile', path)
  },
  availability: {
    get: (refresh = false) => invoke('availability:get', refresh),
    onChanged: (cb) => on('availability:changed', cb)
  },
  workspace: {
    pick: (path) => invoke('workspace:pick', path),
    open: () => invoke('workspace:open'),
    bootstrap: () => invoke('workspace:bootstrap'),
    preview: (request) => invoke('workspace:preview', request),
    import: (id) => invoke('workspace:import', id),
    recover: (destination) => invoke('workspace:recover', destination),
    cancel: () => invoke('workspace:cancel'),
    state: () => invoke('workspace:state'),
    onState: (cb) => on('workspace:state', cb)
  },
  runtime: {
    delivery: () => invoke('runtime:delivery'),
    state: () => invoke('runtime:state'),
    diagnose: () => invoke('runtime:diagnose'),
    install: (action) => invoke('runtime:install', action),
    cancel: () => invoke('runtime:cancel'),
    identity: (name, email) => invoke('runtime:identity', { name, email }),
    onState: (cb) => on('runtime:state', cb)
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (s) => invoke('settings:set', s),
    checkPaths: () => invoke('settings:checkPaths'),
    detected: () => invoke('settings:detected'),
    onChanged: (cb) => on('settings:changed', cb)
  },
  builds: {
    create: (name, patchline) => invoke('builds:create', { name, patchline }),
    upgrade: (name, patchline) => invoke('builds:upgrade', { name, patchline }),
    list: () => invoke('builds:list'),
    onChanged: (cb) => on('builds:changed', cb),
    deleteVersion: (path) => invoke('builds:deleteVersion', path),
    rename: (name, to) => invoke('builds:rename', { name, to }),
    archive: (name) => invoke('builds:archive', name),
    outSize: (name) => invoke('builds:outSize', name)
  },
  hytale: {
    installations: () => invoke('hytale:installations'),
    pack: (patchline) => invoke('hytale:pack', patchline),
    worlds: () => invoke('hytale:worlds'),
    mods: () => invoke('hytale:mods')
  },
  schematic: {
    choose: (build, patchline) => invoke('schematic:choose', { build, patchline }),
    inspect: (id, position) => invoke('schematic:inspect', { id, position }),
    commit: (input) => invoke('schematic:commit', input),
    cancel: (id) => invoke('schematic:cancel', id)
  },
  jobs: {
    run: (spec) => invoke('jobs:run', spec),
    cancel: (id) => invoke('jobs:cancel', id),
    list: () => invoke('jobs:list'),
    onUpdate: (cb) => on('jobs:update', cb)
  },
  review: {
    list: (build) => invoke('review:list', build),
    save: (round, requestId) => invokeContract('review:save', { round, requestId }),
    cancel: (id) => invoke('review:cancel', id),
    pending: () => invoke('review:pending'),
    onRequest: (cb) => on('review:request', cb),
    onClosed: (cb) => on('review:closed', cb)
  },
  design: {
    read: (build) => invoke('design:read', build),
    write: (build, base, md) => invoke('design:write', { build, base, md }),
    reveal: (build) => invoke('design:reveal', build)
  },
  ship: {
    finalize: (job, targetDir, destination) =>
      invoke('ship:finalize', { job, targetDir, destination }),
    results: (build, title, rows) => invoke('ship:results', { build, title, rows }),
    commit: (build, message) => invoke('ship:commit', { build, message }),
    reveal: (path) => invoke('ship:reveal', path)
  },
  render: {
    copyImage: (data) => invoke('render:copyImage', { data }),
    saveImage: (defaultName, format, data) =>
      invoke('render:saveImage', { defaultName, format, data }),
    saveBatch: (files) => invoke('render:saveBatch', { files }),
    saveBuildPreview: (build, versionPath, kind, data) =>
      invoke('render:saveBuildPreview', { build, versionPath, kind, data }),
    views: (path) => invoke('render:views', path),
    reveal: (path) => invoke('render:reveal', path)
  },
  app: {
    report: (s) => void invoke('app:report', s),
    onShow: (cb) => on('app:show', cb),
    onSheet: (cb) => on('app:sheet', cb)
  },
  updater: {
    get: () => invoke('updater:get'),
    check: () => invoke('updater:check'),
    install: () => invoke('updater:install'),
    notices: () => invoke('updater:notices'),
    onState: (cb) => on('updater:state', cb)
  },
  agent: {
    diagnose: () => invoke('agent:diagnose'),
    install: (tool) => invoke('agent:install', tool),
    login: () => invoke('agent:login'),
    cancelLogin: () => invoke('agent:cancelLogin'),
    send: (thread, send) => invoke('agent:send', { thread, send }),
    interrupt: (thread) => invoke('agent:interrupt', thread),
    close: (thread) => invoke('agent:close', thread),
    configure: (thread, model, effort, speed) =>
      invoke('agent:configure', { thread, model, effort, speed }),
    setMode: (thread, mode) => invoke('agent:setMode', { thread, mode }),
    state: () => invoke('agent:state'),
    pending: () => invoke('agent:pending'),
    permit: (thread, permit) => invoke('agent:permit', { thread, permit }),
    sessions: (build) => invoke('agent:sessions', build),
    history: (id) => invoke('agent:history', id),
    historyPage: (ref, opts) => invoke('agent:historyPage', { ref, ...opts }),
    toolOutput: (id, opts) => invoke('agent:toolOutput', { id, ...opts }),
    copyToolOutput: (id) => invoke('agent:copyToolOutput', id),
    exportToolOutput: (req) => invoke('agent:exportToolOutput', req),
    fork: (ref, build, point) => invoke('agent:fork', { ref, build, point }),
    rewindPoints: (ref, build) => invoke('agent:rewindPoints', { ref, build }),
    rewindPreview: (ref, build, point) => invoke('agent:rewindPreview', { ref, build, point }),
    rewind: (ref, build, point, files) => invoke('agent:rewind', { ref, build, point, files }),
    rename: (ref, title) => invoke('agent:rename', { ref, title }),
    remove: (ref) => invoke('agent:remove', ref),
    models: (provider) => invoke('agent:models', provider),
    limits: (provider) => invoke('agent:limits', provider),
    commands: (provider, thread) => invoke('agent:commands', { provider, thread }),
    mcp: (thread) => invoke('agent:mcp', thread),
    mcpToggle: (thread, name, enabled) => invoke('agent:mcpToggle', { thread, name, enabled }),
    // main copies a file from disk itself, so its size never has to fit in memory
    attach: async (build, name, file) =>
      invoke('agent:attach', {
        build,
        name,
        source: webUtils.getPathForFile(file) || new Uint8Array(await file.arrayBuffer())
      }),
    onMsg: (cb) => on('agent:msg', cb),
    onState: (cb) => on('agent:state', cb),
    onAsk: (cb) => on('agent:ask', cb)
  },
  variants: {
    start: (v) => invoke('variants:start', v),
    send: (build, lane, text) => invoke('variants:send', { build, lane, text }),
    interrupt: (build, lane) => invoke('variants:interrupt', { build, lane }),
    close: (build) => invoke('variants:close', build),
    state: () => invoke('variants:state'),
    pending: () => invoke('variants:pending'),
    permit: (build, lane, permit) => invoke('variants:permit', { build, lane, permit }),
    onMsg: (cb) => on('variant:msg', cb),
    onState: (cb) => on('variant:state', cb),
    onAsk: (cb) => on('variant:ask', cb),
    onAct: (cb) => on('variant:act', cb)
  },
  refs: {
    list: (build) => invoke('refs:list', build),
    add: (build, ref) => invoke('refs:add', { build, ref }),
    note: (build, id, note) => invoke('refs:note', { build, id, note }),
    update: (build, id, patch) => invoke('refs:update', { build, id, patch }),
    remove: (build, id) => invoke('refs:remove', { build, id })
  },
  blocks: {
    list: (patchline) => invoke('blocks:list', patchline),
    catalog: (patchline) => invoke('blocks:catalog', patchline)
  },
  edits: {
    read: (build) => invoke('edits:read', build),
    save: (build, edits) => invoke('edits:save', { build, edits })
  },
  site: {
    worlds: () => invoke('site:worlds'),
    pick: () => invoke('site:pick'),
    inspect: (world) => invoke('site:inspect', world),
    readMeta: (build) => invoke('site:readMeta', build),
    saveMeta: (build, placement, updateBuildOrigin) =>
      invoke('site:saveMeta', { build, placement, updateBuildOrigin }),
    onSaved: (cb) => on('site:saved', cb)
  },
  bridge: {
    call: async (method, params, onProgress, patchline) => {
      const requestId = onProgress ? crypto.randomUUID() : undefined
      const off = onProgress
        ? on('bridge:progress', (event) => {
            if (event.requestId === requestId) onProgress(event.progress)
          })
        : undefined
      try {
        return await invoke('bridge:call', {
          method,
          params: params ?? {},
          requestId,
          patchline
        })
      } finally {
        off?.()
      }
    },
    log: () => invoke('bridge:log')
  },
  perf: {
    sample: () => invoke('perf:sample')
  }
}

const preloadEndMs = Math.round(performance.now() * 100) / 100
performance.mark?.('bs:preload-end')
const preloadTiming: PreloadPerfTiming = {
  startMs: preloadStartMs,
  endMs: preloadEndMs,
  durationMs: Math.round(Math.max(0, preloadEndMs - preloadStartMs) * 100) / 100
}
studio.perf.preload = preloadTiming

contextBridge.exposeInMainWorld('studio', studio)
