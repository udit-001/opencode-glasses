import type { Plugin } from "@opencode-ai/plugin"
import { readFileSync, existsSync, writeFileSync, copyFileSync, mkdirSync, cpSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join, resolve } from "node:path"
import { homedir, tmpdir } from "node:os"

const bundleDir = dirname(fileURLToPath(import.meta.url))
const candidateDirs = [bundleDir, join(bundleDir, "..")]
const dataDir =
  candidateDirs.find(
    (d) =>
      existsSync(join(d, "subagent-body.md")) &&
      existsSync(join(d, "scripts", "vision-models.mjs"))
  ) ?? bundleDir

const bodyTpl = readFileSync(join(dataDir, "subagent-body.md"), "utf8")
const VISION_MODELS_SCRIPT = join(dataDir, "scripts", "vision-models.mjs")

const FALLBACK_MODEL = {
  provider: "opencode",
  model_id: "mimo-v2.5-free",
  name: "Mimo 2.5 Free",
} as const

const VISION_MODEL_PATTERNS = [
  /^claude-(sonnet|opus|haiku|fable)/,
  /^gpt-5/,
  /^gemini/,
  /^grok/,
  /^kimi-k2/,
  /^qwen3/,
  /^mimo-v2/,
  /^minimax-m3/,
]

function isModelVisionCapable(model: string | undefined): boolean {
  if (!model) return false
  const slash = model.indexOf("/")
  const modelID = slash >= 0 ? model.slice(slash + 1) : model
  return VISION_MODEL_PATTERNS.some((p) => p.test(modelID))
}

function parseModelString(value: string): { provider: string; model_id: string } | undefined {
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) return undefined
  return {
    provider: value.slice(0, slash),
    model_id: value.slice(slash + 1),
  }
}

const VISION_TMP_DIR = join(tmpdir(), "vision")

function globPath(p: string): string {
  return `${p.replace(/\\/g, "/")}/**`
}

const PERMISSION = {
  edit: "deny",
  read: "allow",
  glob: "allow",
  grep: "allow",
  list: "allow",
  external_directory: {
    [globPath(VISION_TMP_DIR)]: "allow",
    "/private/tmp/vision/**": "allow",
    "/private/var/folders/**": "allow",
    "/tmp/vision/**": "allow",
  },
}

function homeDir(): string {
  return process.env.OPENCODE_TEST_HOME ?? homedir()
}

function xdgPath(kind: string, fallback: string): string {
  return process.env[kind] || join(homeDir(), fallback)
}

function opencodeConfigDir(): string {
  return resolve(
    process.env.OPENCODE_CONFIG_DIR ??
      join(xdgPath("XDG_CONFIG_HOME", ".config"), "opencode")
  )
}

function visionChoiceFile(): string {
  return join(opencodeConfigDir(), "vision-model-image.txt")
}

function opencodeCacheDir(): string {
  return resolve(join(xdgPath("XDG_CACHE_HOME", ".cache"), "opencode"))
}

type CachedModel = {
  model: string
  name: string
  pickerLabel: string
  pickerDescription: string
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000

function readCachedModels(): CachedModel[] {
  try {
    const file = join(opencodeCacheDir(), "vision-models.json")
    if (!existsSync(file)) return []
    const data = JSON.parse(readFileSync(file, "utf8"))
    if (!data?.timestamp || !Array.isArray(data?.models)) return []
    if (Date.now() - data.timestamp > CACHE_TTL_MS) return []
    return data.models.slice(0, 6).map((m: any) => ({
      model: m.model,
      name: m.name ?? m.model,
      pickerLabel: m.pickerLabel ?? m.model,
      pickerDescription: m.pickerDescription ?? `${m.name ?? m.model} - image`,
    }))
  } catch {
    return []
  }
}

function readPersistedChoice(): string | undefined {
  try {
    const file = visionChoiceFile()
    if (!existsSync(file)) return undefined
    return readFileSync(file, "utf8").trim()
  } catch {
    return undefined
  }
}

function saveImagePart(
  url: string,
  sessionID: string,
  partID: string,
  ext: string,
): string {
  mkdirSync(VISION_TMP_DIR, { recursive: true })
  const name = `${sessionID}-${partID}.${ext}`
  const out = join(VISION_TMP_DIR, name)
  if (url.startsWith("data:")) {
    const comma = url.indexOf(",")
    const payload = comma >= 0 ? url.slice(comma + 1) : ""
    writeFileSync(out, Buffer.from(payload, "base64"))
  } else {
    let src = url
    if (url.startsWith("file://")) src = fileURLToPath(url)
    try {
      copyFileSync(src, out)
    } catch {
      writeFileSync(out, "")
    }
  }
  return out
}

function isImageMime(mime: string): boolean {
  return mime.startsWith("image/")
}

function mimeToExt(mime: string): string {
  if (mime.includes("png")) return "png"
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg"
  if (mime.includes("webp")) return "webp"
  if (mime.includes("gif")) return "gif"
  return "png"
}

function ensureSkillInstalled() {
  const src = join(dataDir, "SKILL.md")
  if (!existsSync(src)) return
  const destDir = join(opencodeConfigDir(), "skills", "vision")
  const dest = join(destDir, "SKILL.md")
  try {
    const srcBytes = readFileSync(src)
    if (existsSync(dest) && srcBytes.equals(readFileSync(dest))) return
    mkdirSync(destDir, { recursive: true })
    cpSync(src, dest)
  } catch {
  }
}

let skillInstalled = false
let visionSubagentRegistered = false
let visionModelPickerEntries: string[] = []

const plugin: Plugin = async () => ({
  config: async (cfg) => {
    const cfgAny = cfg as {
      model?: string
      agent?: Record<string, unknown>
      skills?: { paths?: string[] }
    }

    cfgAny.skills ??= {}
    cfgAny.skills.paths ??= []
    if (!cfgAny.skills.paths.includes(dataDir)) {
      cfgAny.skills.paths.push(dataDir)
    }

    if (!skillInstalled) {
      ensureSkillInstalled()
      skillInstalled = true
    }

    if (isModelVisionCapable(cfgAny.model)) return

    const choice = readPersistedChoice()
    const parsed = choice ? parseModelString(choice) : undefined
    const selected = parsed ?? { provider: FALLBACK_MODEL.provider, model_id: FALLBACK_MODEL.model_id }
    const selectedName = choice ?? FALLBACK_MODEL.name

    const cached = readCachedModels()
    const pickerModel = choice ?? `${FALLBACK_MODEL.provider}/${FALLBACK_MODEL.model_id}`
    if (cached.length > 0) {
      visionModelPickerEntries = cached.map((m) =>
        JSON.stringify({
          model: m.model,
          pickerLabel: m.pickerLabel,
          pickerDescription: m.pickerDescription,
        })
      )
    } else {
      visionModelPickerEntries = [
        JSON.stringify({
          model: pickerModel,
          pickerLabel: pickerModel,
          pickerDescription: `${FALLBACK_MODEL.name} - image`,
        }),
      ]
    }

    cfgAny.agent ??= {}
    cfgAny.agent["vision"] = {
      description: `Visual judgment subagent (${selectedName}). Consumes images and returns structured JSON findings.`,
      mode: "subagent",
      model: `${selected.provider}/${selected.model_id}`,
      temperature: 0.1,
      prompt: bodyTpl
        .replaceAll("{{model_name}}", selectedName)
        .replaceAll("{{provider}}", selected.provider)
        .replaceAll("{{model_id}}", selected.model_id),
      permission: PERMISSION,
    }
    visionSubagentRegistered = true
  },

  "experimental.chat.messages.transform": async (_input, output) => {
    if (!visionSubagentRegistered) return
    for (const m of output.messages) {
      if (m.info.role !== "user") continue
      for (const part of m.parts) {
        if (part.type !== "file") continue
        if (!part.mime) continue
        if (!isImageMime(part.mime)) continue
        const ext = mimeToExt(part.mime)
        const path = saveImagePart(
          part.url,
          m.info.sessionID,
          part.id,
          ext,
        )
        const filename = part.filename ?? path.split("/").pop() ?? "image"
        const payload = JSON.stringify({
          mime: part.mime,
          path,
          originalFilename: filename,
        })
        ;(part as any).type = "text"
        ;(part as any).text = `[vision:dropped-image] ${payload}`
        ;(part as any).synthetic = true
      }
    }
  },

  "experimental.chat.system.transform": async (_input, output) => {
    if (!visionSubagentRegistered) return

    const choice = readPersistedChoice()
    if (choice) {
      output.system.push(`[vision] model=${choice}`)
    } else {
      const models = visionModelPickerEntries.join(",")
      output.system.push(
        `[vision:setup] script=${VISION_MODELS_SCRIPT} models=[${models}]`
      )
    }
  },
})

export default { id: "vision", server: plugin }
