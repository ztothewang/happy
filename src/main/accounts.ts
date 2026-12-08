import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { settings } from "./settings.js";
import type { Engine, WorkAccounts } from "../shared/types.js";

/**
 * A second (work) login per provider, next to your personal one. Claude and Codex keep each login in its own
 * folder (CLAUDE_CONFIG_DIR / CODEX_HOME), so work gets ~/.claude-work and ~/.codex-work. Cursor keeps one login
 * per machine, so its work account is an API key. A chat picks its account when it's created and keeps it.
 */
const WORK_DIR = { claude: join(homedir(), ".claude-work"), codex: join(homedir(), ".codex-work") };
const HOME_DIR = { claude: join(homedir(), ".claude"), codex: join(homedir(), ".codex") };
/** Your own setup the work login shares (instructions, settings, skills, chat history), linked rather than copied. */
const SHARED = {
  claude: ["CLAUDE.md", "settings.json", "skills", "commands", "agents", "plugins", "projects"],
  codex: ["AGENTS.md", "config.toml", "sessions", "prompts", "skills"],
};

/** Create the work folder and link your personal setup into it (never replaces anything already there). */
function prepare(engine: "claude" | "codex") {
  const dir = WORK_DIR[engine];
  mkdirSync(dir, { recursive: true });
  for (const name of SHARED[engine]) {
    const from = join(HOME_DIR[engine], name);
    const to = join(dir, name);
    if (!existsSync(from)) continue;
    try {
      lstatSync(to);
    } catch {
      try {
        symlinkSync(from, to);
      } catch {}
    }
  }
}

function claudeWho(): string | undefined {
  try {
    const j = JSON.parse(readFileSync(join(WORK_DIR.claude, ".claude.json"), "utf8"));
    return j.oauthAccount?.emailAddress || (j.oauthAccount ? "signed in" : undefined);
  } catch {
    return undefined;
  }
}

function codexWho(): string | undefined {
  try {
    const j = JSON.parse(readFileSync(join(WORK_DIR.codex, "auth.json"), "utf8"));
    const jwt = j.tokens?.id_token as string | undefined;
    if (jwt) {
      try {
        const email = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).email;
        if (email) return email as string;
      } catch {}
    }
    return j.tokens || j.OPENAI_API_KEY ? "signed in" : undefined;
  } catch {
    return undefined;
  }
}

/** Which work accounts are turned on, and which are signed in (only those are offered on new chats). */
export function workAccounts(): WorkAccounts {
  const w = settings().work;
  const one = (on: boolean, who?: string) => ({ enabled: on, connected: on && !!who, who: on ? who : undefined });
  return { claude: one(w.claude, claudeWho()), codex: one(w.codex, codexWho()), cursor: one(w.cursor, w.cursorKey ? "API key" : undefined) };
}

/** Extra environment for an agent running on the work account ({} for personal). */
export function accountEnv(engine: Engine, account?: "work"): Record<string, string> {
  if (account !== "work") return {};
  if (engine === "claude") return (prepare("claude"), { CLAUDE_CONFIG_DIR: WORK_DIR.claude });
  if (engine === "codex") return (prepare("codex"), { CODEX_HOME: WORK_DIR.codex });
  const key = settings().work.cursorKey;
  return key ? { CURSOR_API_KEY: key } : {};
}

const codexBinary = (): string => {
  try {
    const req = createRequire(import.meta.url);
    const bin = join(req.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`), "..", "vendor", process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin", "bin", "codex");
    if (existsSync(bin)) return bin;
  } catch {}
  return "codex";
};

/** The terminal command that signs the work account in (Cursor has none: paste its API key in Settings). */
export function workLoginCommand(engine: Engine): string {
  if (engine === "claude") return (prepare("claude"), `CLAUDE_CONFIG_DIR="${WORK_DIR.claude}" claude auth login`);
  if (engine === "codex") return (prepare("codex"), `CODEX_HOME="${WORK_DIR.codex}" "${codexBinary()}" login`);
  return "";
}
