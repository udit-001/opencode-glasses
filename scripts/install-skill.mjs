#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

// Resolve the bundled SKILL.md relative to this script.
const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = dirname(here)
const src = join(pkgRoot, "SKILL.md")

if (!existsSync(src)) {
  process.exit(0)
}

const configDir =
  process.env.OPENCODE_CONFIG_DIR ||
  (process.env.XDG_CONFIG_HOME
    ? join(process.env.XDG_CONFIG_HOME, "opencode")
    : join(process.env.HOME || "~", ".config", "opencode"))
const destDir = join(configDir, "skills", "vision")
const dest = join(destDir, "SKILL.md")

mkdirSync(destDir, { recursive: true })
cpSync(src, dest)
console.log(`opencode-glasses: installed skill to ${dest}`)