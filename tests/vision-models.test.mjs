import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { promisify } from "node:util"
import { createServer } from "node:http"

const execFileAsync = promisify(execFile)
const packageDir = dirname(dirname(fileURLToPath(import.meta.url)))
const scriptPath = join(packageDir, "scripts", "vision-models.mjs")

function opencodeModel(id, overrides = {}) {
  return {
    id,
    name: id,
    status: "active",
    attachment: true,
    reasoning: true,
    tool_call: true,
    release_date: "2026-01-01",
    cost: { input: 0, output: 0 },
    modalities: { input: ["text", "image"], output: ["text"] },
    limit: { context: 200000 },
    ...overrides,
  }
}

function catalogResponse(opencodeModels = {}) {
  return {
    providers: {
      opencode: {
        id: "opencode",
        name: "OpenCode",
        models: opencodeModels,
      },
    },
  }
}

async function startMockServer({ catalog }) {
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    res.setHeader("Content-Type", "application/json")

    if (req.url === "/catalog.json" && catalog !== undefined) {
      res.end(JSON.stringify(catalog))
      return
    }

    res.statusCode = 404
    res.end(JSON.stringify({ error: "not found" }))
  })

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`

  return {
    baseUrl,
    port,
    server,
    requests,
    close: () => new Promise((r) => server.close(r)),
  }
}

async function createEnv(opts = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "vision-cfg-"))
  const cacheDir = await mkdtemp(join(tmpdir(), "vision-cache-"))

  const mock = await startMockServer(opts)

  return {
    configDir,
    cacheDir,
    choiceFile: join(configDir, "vision-model-image.txt"),
    cacheFilePath: join(cacheDir, "opencode", "vision-models.json"),
    mock,
    env: {
      ...process.env,
      OPENCODE_CONFIG_DIR: configDir,
      XDG_CACHE_HOME: cacheDir,
      MODELS_DEV_CATALOG_URL: `${mock.baseUrl}/catalog.json`,
    },
    close: async () => { await mock.close() },
  }
}

async function runScript(args, env) {
  const allArgs = [scriptPath, ...args]
  try {
    const { stdout } = await execFileAsync(process.execPath, allArgs, { env })
    return { code: 0, stdout, json: JSON.parse(stdout) }
  } catch (error) {
    return {
      code: error.code ?? 1,
      stdout: error.stdout ?? "",
      json: JSON.parse(error.stdout || error.stderr || "{}"),
    }
  }
}

async function withEnv(opts, fn) {
  const env = await createEnv(opts)
  try {
    await fn(env)
  } finally {
    await env.close()
    await rm(env.configDir, { recursive: true, force: true })
    await rm(env.cacheDir, { recursive: true, force: true })
  }
}

function modelIDs(result, field = "models") {
  return (result.json[field] ?? []).map((m) => m.model)
}

test("lists image-capable models only", async () => {
  await withEnv({
    catalog: catalogResponse({
      "mimo-free": opencodeModel("mimo-free", { modalities: { input: ["text", "image"] } }),
      "text-only": opencodeModel("text-only", { modalities: { input: ["text"] }, attachment: false }),
    }),
  }, async (env) => {
    const result = await runScript(["--all", "--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.deepEqual(new Set(modelIDs(result, "allModels")), new Set([
      "opencode/mimo-free",
    ]))
  })
})

test("picker is capped at 6", async () => {
  const ocModels = {}
  for (let i = 0; i < 8; i++) {
    ocModels[`vision-${i}`] = opencodeModel(`vision-${i}`, { release_date: `2026-01-${String(i + 1).padStart(2, "0")}` })
  }
  await withEnv({
    catalog: catalogResponse(ocModels),
  }, async (env) => {
    const result = await runScript(["--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.models.length, 6)
    assert.equal(result.json.modelCount, 8)
  })
})

test("opencode free models are discovered", async () => {
  await withEnv({
    catalog: catalogResponse({
      "mimo-free": opencodeModel("mimo-free"),
      "mimo-pro-free": opencodeModel("mimo-pro-free"),
    }),
  }, async (env) => {
    const result = await runScript(["--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.modelCount, 2)
    assert.deepEqual(new Set(modelIDs(result)), new Set([
      "opencode/mimo-free",
      "opencode/mimo-pro-free",
    ]))
  })
})

test("no models found produces warning", async () => {
  await withEnv({
    catalog: catalogResponse({}),
  }, async (env) => {
    const result = await runScript(["--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.modelCount, 0)
    assert.deepEqual(result.json.models, [])
    assert.ok(result.json.warnings.length > 0)
  })
})

test("persisted choice is read and marked as saved", async () => {
  await withEnv({
    catalog: catalogResponse({
      "mimo-free": opencodeModel("mimo-free"),
      "mimo-pro-free": opencodeModel("mimo-pro-free"),
    }),
  }, async (env) => {
    await writeFile(env.choiceFile, "opencode/mimo-pro-free\n")
    const result = await runScript(["--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.persistedChoice, "opencode/mimo-pro-free")
    assert.equal(result.json.selectionRequired, false)
    const saved = result.json.models.find((m) => m.model === "opencode/mimo-pro-free")
    assert.ok(saved)
    assert.equal(saved.saved, true)
  })
})

test("--model persists the choice", async () => {
  await withEnv({
    catalog: catalogResponse({
      "mimo-free": opencodeModel("mimo-free"),
      "mimo-pro-free": opencodeModel("mimo-pro-free"),
    }),
  }, async (env) => {
    const result = await runScript(["--model", "opencode/mimo-pro-free", "--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.saved, true)
    assert.equal(result.json.savedChoice.model, "opencode/mimo-pro-free")
    assert.equal(result.json.validated, true)
    assert.equal(await readFile(env.choiceFile, "utf8"), "opencode/mimo-pro-free\n")
  })
})

test("--model accepts unknown models with validated=false", async () => {
  await withEnv({
    catalog: catalogResponse({
      "mimo-free": opencodeModel("mimo-free"),
    }),
  }, async (env) => {
    const result = await runScript(["--model", "opencode/unknown-model", "--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.saved, true)
    assert.equal(result.json.validated, false)
  })
})

test("empty persisted choice requires selection", async () => {
  await withEnv({
    catalog: catalogResponse({
      "mimo-free": opencodeModel("mimo-free"),
    }),
  }, async (env) => {
    await writeFile(env.choiceFile, "\n")
    const result = await runScript(["--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.persistedChoice, null)
    assert.equal(result.json.selectionRequired, true)
  })
})

test("cache is used on second run", async () => {
  await withEnv({
    catalog: catalogResponse({
      "mimo-free": opencodeModel("mimo-free"),
    }),
  }, async (env) => {
    const first = await runScript(["--no-cache"], env.env)
    assert.equal(first.code, 0)
    assert.ok(existsSync(env.cacheFilePath))

    const second = await runScript([], env.env)
    assert.equal(second.code, 0)
    assert.equal(second.json.modelCount, first.json.modelCount)
    assert.deepEqual(modelIDs(second), modelIDs(first))
  })
})

test("--all includes allModels field", async () => {
  await withEnv({
    catalog: catalogResponse({
      "mimo-free": opencodeModel("mimo-free"),
    }),
  }, async (env) => {
    const result = await runScript(["--all", "--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.ok(Array.isArray(result.json.allModels))
    assert.ok(result.json.allModels.length > 0)
    assert.equal(result.json.allModels[0].model, "opencode/mimo-free")
  })
})

test("attachment capability counts as vision-capable", async () => {
  await withEnv({
    catalog: catalogResponse({
      "attach-only": {
        id: "attach-only",
        name: "Attach Only",
        attachment: true,
        modalities: { input: ["text"] },
        cost: { input: 0, output: 0 },
      },
    }),
  }, async (env) => {
    const result = await runScript(["--all", "--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.modelCount, 1)
    assert.equal(result.json.allModels[0].model, "opencode/attach-only")
  })
})

test("non-free opencode models are excluded", async () => {
  await withEnv({
    catalog: catalogResponse({
      "free-model": opencodeModel("free-model", { cost: { input: 0, output: 0 } }),
      "paid-model": opencodeModel("paid-model", { cost: { input: 2, output: 10 } }),
    }),
  }, async (env) => {
    const result = await runScript(["--all", "--no-cache"], env.env)
    assert.equal(result.code, 0)
    assert.equal(result.json.modelCount, 1)
    assert.equal(result.json.allModels[0].model, "opencode/free-model")
  })
})

test("--help prints usage", async () => {
  const configDir = await mkdtemp(join(tmpdir(), "vision-help-"))
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      scriptPath, "--config-dir", configDir, "--help",
    ], { env: process.env })
    assert.match(stdout, /Usage:/)
    assert.match(stdout, /--model/)
    assert.match(stdout, /--all/)
  } finally {
    await rm(configDir, { recursive: true, force: true })
  }
})
