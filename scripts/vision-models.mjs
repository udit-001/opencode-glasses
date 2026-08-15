#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { homedir } from "node:os"

const PICKER_MODEL_LIMIT = 6
const FALLBACK_MODEL = "opencode/mimo-v2.5-free"
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const CATALOG_URL = process.env.MODELS_DEV_CATALOG_URL ?? "https://models.dev/catalog.json"

function usage() {
  return `Usage:
  node scripts/vision-models.mjs
  node scripts/vision-models.mjs --all
  node scripts/vision-models.mjs --model <provider/model>

Options:
  --all                 Include all discovered image-capable models as allModels[].
  --model <model>       Image-capable provider/model id to persist.
  --config-dir <path>   OpenCode config directory. Defaults to OPENCODE_CONFIG_DIR or XDG config.
  --cache-dir <path>    Cache directory. Defaults to XDG cache or ~/.cache.
  --no-cache            Skip cache read (still writes).
  --help                Show this help.
`
}

function parseArgs(argv) {
  const args = { includeAll: false, selectedModel: null, configDir: null, cacheDir: null, noCache: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--all") args.includeAll = true
    else if (arg === "--model") args.selectedModel = argv[++i] ?? null
    else if (arg === "--config-dir") args.configDir = argv[++i] ?? null
    else if (arg === "--cache-dir") args.cacheDir = argv[++i] ?? null
    else if (arg === "--no-cache") args.noCache = true
    else if (arg === "--help" || arg === "-h") args.help = true
  }
  return args
}

function homeDir() {
  return process.env.OPENCODE_TEST_HOME ?? homedir()
}

function xdgPath(kind, fallback) {
  return process.env[kind] || join(homeDir(), fallback)
}

function opencodeConfigDir(args) {
  if (args.configDir) return resolve(args.configDir)
  return resolve(
    process.env.OPENCODE_CONFIG_DIR ??
      join(xdgPath("XDG_CONFIG_HOME", ".config"), "opencode")
  )
}

function opencodeCacheDir(args) {
  if (args.cacheDir) return resolve(args.cacheDir)
  return resolve(join(xdgPath("XDG_CACHE_HOME", ".cache"), "opencode"))
}

function choiceFile(configDir) {
  return join(configDir, "vision-model-image.txt")
}

function cacheFile(cacheDir) {
  return join(cacheDir, "vision-models.json")
}

function readPersistedChoice(file) {
  try {
    if (!existsSync(file)) return undefined
    const raw = readFileSync(file, "utf8").trim()
    return raw || undefined
  } catch {
    return undefined
  }
}

function persistSelection(file, model) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${model}\n`)
}

function readCache(file) {
  try {
    if (!existsSync(file)) return undefined
    const data = JSON.parse(readFileSync(file, "utf8"))
    if (!data?.timestamp || !Array.isArray(data?.models)) return undefined
    if (Date.now() - data.timestamp > CACHE_TTL_MS) return undefined
    return data
  } catch {
    return undefined
  }
}

function writeCache(file, models) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ timestamp: Date.now(), models }, null, 2))
  } catch { }
}

function isImageCapable(model) {
  const inputModes = model?.modalities?.input ?? []
  if (inputModes.includes("image")) return true
  if (model?.attachment === true) return true
  if (model?.capabilities?.input?.image === true) return true
  if (model?.capabilities?.attachment === true) return true
  return false
}

function isFree(model) {
  const cost = model?.cost
  if (!cost) return false
  return (cost.input ?? 1) === 0 && (cost.output ?? 1) === 0
}

function makeEntry(fullID, model) {
  const [provider, ...rest] = fullID.split("/")
  const modelID = rest.join("/")
  return {
    model: fullID,
    provider,
    modelID,
    name: model.name ?? modelID,
    supportsImage: true,
    status: model.status ?? "active",
    reasoning: Boolean(model.reasoning),
    toolCall: Boolean(model.tool_call ?? model.toolCall),
    contextLimit: model.limit?.context ?? model.context_window ?? null,
    releaseDate: model.release_date ?? null,
    pickerLabel: fullID,
    pickerDescription: `${model.name ?? modelID} - image`,
  }
}

async function discoverOpencodeFreeModels() {
  const result = []
  try {
    const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(10000) })
    if (!res.ok) return result
    const body = await res.json()
    const provider = body?.providers?.opencode
    const models = provider?.models
    if (!models || typeof models !== "object") return result
    for (const [modelID, model] of Object.entries(models)) {
      if (!isImageCapable(model)) continue
      if (!isFree(model)) continue
      result.push(makeEntry(`opencode/${modelID}`, model))
    }
  } catch { }
  return result
}

function compareModels(a, b) {
  if (a.status !== b.status) {
    if (a.status === "active") return -1
    if (b.status === "active") return 1
  }
  if (a.reasoning !== b.reasoning) return a.reasoning ? -1 : 1
  if (a.toolCall !== b.toolCall) return a.toolCall ? -1 : 1
  if (a.releaseDate && b.releaseDate && a.releaseDate !== b.releaseDate) {
    return b.releaseDate.localeCompare(a.releaseDate)
  }
  if (a.releaseDate !== b.releaseDate) return a.releaseDate ? -1 : 1
  if (a.contextLimit !== b.contextLimit) {
    return (b.contextLimit ?? 0) - (a.contextLimit ?? 0)
  }
  return a.model.localeCompare(b.model)
}

function dedupe(models) {
  const seen = new Set()
  return models.filter((m) => {
    if (seen.has(m.model)) return false
    seen.add(m.model)
    return true
  })
}

function pickerModels(models, persistedChoice) {
  const ranked = [...models].sort(compareModels)
  const result = []
  const seen = new Set()

  if (persistedChoice) {
    const entry = models.find((m) => m.model === persistedChoice)
    if (entry) {
      result.push(entry)
      seen.add(entry.model)
    }
  }

  for (const entry of ranked) {
    if (result.length >= PICKER_MODEL_LIMIT) break
    if (seen.has(entry.model)) continue
    result.push(entry)
    seen.add(entry.model)
  }

  return result.map((entry) => ({
    model: entry.model,
    pickerLabel: entry.pickerLabel,
    pickerDescription: entry.pickerDescription,
    saved: entry.model === persistedChoice,
  }))
}

try {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(usage())
    process.exit(0)
  }

  const configDir = opencodeConfigDir(args)
  const cacheDir = opencodeCacheDir(args)
  const file = choiceFile(configDir)
  const cFile = cacheFile(cacheDir)
  const persistedChoice = readPersistedChoice(file)
  const warnings = []

  let models = []
  if (!args.noCache) {
    const cached = readCache(cFile)
    if (cached) {
      models = cached.models
    }
  }

  if (models.length === 0) {
    models = dedupe((await discoverOpencodeFreeModels()).sort(compareModels))
    writeCache(cFile, models)
  }

  const picker = pickerModels(models, persistedChoice)

  if (models.length === 0) {
    warnings.push("No image-capable models found. Fallback: opencode/mimo-v2.5-free")
  }

  if (args.selectedModel) {
    const known = models.find((m) => m.model === args.selectedModel)
    persistSelection(file, args.selectedModel)
    console.log(
      JSON.stringify(
        {
          ok: true,
          saved: true,
          savedChoice: { model: args.selectedModel },
          validated: Boolean(known),
          models: picker,
          modelCount: models.length,
          choiceFile: file,
          warnings,
        },
        null,
        2,
      ),
    )
    process.exit(0)
  }

  const result = {
    ok: true,
    saved: false,
    persistedChoice: persistedChoice ?? null,
    selectedModel: persistedChoice ?? null,
    selectionRequired: !persistedChoice && picker.length > 0,
    models: picker,
    modelCount: models.length,
    choiceFile: file,
    warnings,
  }

  if (args.includeAll) {
    result.allModels = models
  }

  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: "script_error",
        message: error instanceof Error ? error.message : String(error),
      },
      null,
      2,
    ),
  )
  process.exit(1)
}
