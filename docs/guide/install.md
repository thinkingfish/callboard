---
id: "install"
kind: "core"
requires: ["workspace"]
teaches: ["help"]
for: ["newcomer"]
---

# Install the local coordinator

## Steps

1. On the Linux machine that will run the sessions, have Git, tmux, Node 22.18 or later and npm available. For the first pair, install the Claude Code and Codex CLIs. For publication you need GitHub CLI access to a repository where you may push a branch and open a PR. Verify with `git --version`, `tmux -V`, `node --version`, `claude --version`, `codex --version` and `gh auth status`. If GitHub asks for authentication, run `gh auth login`.
2. In your shell, install from the source checkout. Keep its absolute path for installing the review bridge.

   ```sh
   git clone https://github.com/thinkingfish/callboard.git
   cd callboard
   npm install
   export CALLBOARD_ROOT="$PWD"
   export PATH="$CALLBOARD_ROOT/bin:$PATH"
   callboard help
   ```

3. In each new terminal, run `export CALLBOARD_ROOT=/absolute/path/to/callboard` with the checkout’s actual path, then `export PATH="$CALLBOARD_ROOT/bin:$PATH"`. By default the database and spool live under `~/.local/share/callboard`. To use a separate home for your tutorial, export the same `CALLBOARD_HOME` in **every** terminal before running Callboard. Once the home exists, Callboard creates `code/` privately (mode 0700) for stripped sources. It won’t create a home just to cache them. Node version and source contents identify a copy. Switching branches reuses unchanged files and edits take effect immediately. Try `CALLBOARD_CODE_COPIES=off callboard status` to bypass reuse.
4. In a local checkout of your own GitHub repository, use `git remote -v` to confirm that origin points to the repository where you want the PR. Run `bash "$CALLBOARD_ROOT/bridge/install.sh"`. It installs Git aliases and a review store in that repository’s common Git directory. Run `cat "$(git rev-parse --git-common-dir)/review-feedback/VERSION"` there. The file contains `4`, the bridge format this installer writes. Keep the checkout path for your first task.

Source evidence · [callboard@17ba149:bin/callboard:3](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/bin/callboard#L3) · [callboard@17ba149:bridge/install.sh:32](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/bridge/install.sh#L32) · [callboard@17ba149:src/cli.ts:3004](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L3004) · [callboard@17ba149:src/paths.ts:7](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/paths.ts#L7)

Operator decisions · [callboard@fe26427:src/copies.cjs:66](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/copies.cjs#L66) · [callboard@fe26427:src/copies.cjs:106](https://github.com/thinkingfish/callboard/blob/fe2642744dfe5af7e82d33653b407b00b1eeb4c6/src/copies.cjs#L106)
