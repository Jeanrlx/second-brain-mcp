// Reads go straight to Artifacts through the binding (ADR 007): no clone, no token.
import { env } from "cloudflare:workers";

const BRANCH = "main";
const repoName = () => (env as unknown as { NOTES_REPO: string }).NOTES_REPO;

export async function headCommit(artifacts: Artifacts): Promise<string | null> {
  using repo = await artifacts.get(repoName());
  const [head] = await repo.log({ ref: BRANCH, limit: 1 });
  return head?.hash ?? null;
}

export async function readNote(artifacts: Artifacts, path: string, ref = BRANCH): Promise<string | null> {
  using repo = await artifacts.get(repoName());
  const blob = await repo.readFile({ ref, path });
  return blob ? blob.text() : null;
}

/** Every .md path at the head of main, optionally under a prefix. */
export async function listNotes(artifacts: Artifacts, prefix = ""): Promise<string[]> {
  using repo = await artifacts.get(repoName());
  const [head] = await repo.log({ ref: BRANCH, limit: 1 });
  if (!head) return [];
  const out: string[] = [];
  const walk = async (tree: string, base: string): Promise<void> => {
    const entries = (await repo.readTree(tree)) ?? [];
    await Promise.all(
      entries.map(async (e) => {
        const path = base + e.name;
        if (e.type === "tree") {
          if (prefix.startsWith(path + "/") || (path + "/").startsWith(prefix)) await walk(e.hash, path + "/");
        } else if (e.type === "blob" && path.endsWith(".md") && path.startsWith(prefix)) out.push(path);
      }),
    );
  };
  await walk(head.treeHash, "");
  return out.sort();
}

export type Change = { when: number; subject: string };

/** The latest commits on main, newest first: when (Unix seconds) and the subject line (e.g. "write: estudos/x.md"). */
export async function recentChanges(artifacts: Artifacts, limit = 20, offset = 0): Promise<Change[]> {
  using repo = await artifacts.get(repoName());
  const log = await repo.log({ ref: BRANCH, limit, offset });
  return log.map((c) => ({ when: c.committedAt, subject: c.message.split("\n")[0] }));
}

/** One line per change: "2026-12-09 14:03 · write: revisoes/csirt.md", time in Brasília. */
export function formatChanges(changes: Change[]): string {
  const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return changes.map((c) => `${fmt.format(new Date(c.when * 1000))} · ${c.subject}`).join("\n");
}
