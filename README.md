# OpenCode Glasses

Your OpenCode model cannot see images.
OpenCode Glasses makes it see.

Attach a screenshot. A vision model you pick describes it.
Your main model keeps doing the thinking.

## You need

- A text-only main model. (GLM-5.2, DeepSeek-V3, ...)
- An image-capable model in your OpenCode config. (Claude, GPT-5, Gemini, ...)
  If you have none, the plugin uses a free default model.

## Install

```bash
curl -fsSL https://cdn.jsdelivr.net/gh/udit-001/opencode-glasses@main/scripts/install.sh | bash
```

Or install a specific version:

```bash
curl -fsSL https://cdn.jsdelivr.net/gh/udit-001/opencode-glasses@main/scripts/install.sh | bash -s -- --version v0.2.0
```

The plugin installs to `~/.config/opencode/plugins/opencode-glasses/`.
Restart OpenCode.

**To remove the plugin:**

```bash
rm -rf ~/.config/opencode/plugins/opencode-glasses
```

## First use

1. Attach an image.
2. A list of vision models appears. Pick one.
3. Done. The plugin remembers your choice.

**To change the model:** say "Select the vision model."

**To skip the plugin for one task:** start your prompt with `You MUST not use the vision skill.`

Your images stay on your machine. They go only to the vision model you picked.

## License

MIT — see [LICENSE](./LICENSE).

> Made by the community. Not made by the OpenCode team.
