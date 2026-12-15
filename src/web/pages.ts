// Web viewer: read-only pages at /notas for the owner, signed in with GitHub (same OAuth app as the MCP
// sign-in, callback /callback/notas, a subpath GitHub accepts for the registered /callback). Nothing here
// writes: every change still goes through the MCP tools (ADR 014).
import { checkPath } from "../lib/notes";
import { esc, renderMarkdown } from "./render";
import { signPending, signSession, verifyPending, verifySession } from "./session";

export type WebEnv = { GITHUB_CLIENT_ID: string; GITHUB_CLIENT_SECRET: string; OWNER_GITHUB_ID: string };
export type SearchHit = { path: string; matched: string; text: string };
export type WebDeps = {
  list: () => Promise<string[]>;
  read: (path: string) => Promise<string | null>;
  search: (query: string) => Promise<{ hits: SearchHit[]; partial: boolean } | null>;
  changes: (limit: number, offset: number) => Promise<{ when: number; subject: string }[]>;
};

const SESSION = "__Host-sb_web";
const PENDING = "__Host-sb_oauth";

const CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const SECURITY = { "Content-Security-Policy": CSP, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" };

const STYLE = `
:root{--bg:#fff;--fg:#111;--mut:#666;--line:#e4e4e4;--soft:#f5f5f5}
@media (prefers-color-scheme:dark){:root{--bg:#0d0d0d;--fg:#ededed;--mut:#9a9a9a;--line:#262626;--soft:#171717}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:inherit}main{max-width:46rem;margin:0 auto;padding:1.5rem 1rem 4rem}
header{display:flex;gap:1rem;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);padding-bottom:1rem;margin-bottom:1.5rem;flex-wrap:wrap}
header a.brand{font-weight:700;text-decoration:none;letter-spacing:.02em}header nav{display:flex;gap:1rem;font-size:.9rem}header nav a{color:var(--mut);text-decoration:none}
form.q{display:flex;gap:.5rem;margin:0 0 2rem}form.q input{flex:1;padding:.6rem .8rem;border:1px solid var(--line);border-radius:8px;background:var(--soft);color:var(--fg);font:inherit}
form.q button{padding:.6rem 1rem;border:1px solid var(--fg);border-radius:8px;background:var(--fg);color:var(--bg);font:inherit;cursor:pointer}
h1{font-size:1.6rem;line-height:1.25}h2{font-size:1.15rem;margin-top:2rem}.mut{color:var(--mut);font-size:.9rem}
ul.list{list-style:none;padding:0;margin:0}ul.list li{padding:.45rem 0;border-bottom:1px solid var(--line)}ul.list a{text-decoration:none}ul.list a:hover{text-decoration:underline}
.hit p{margin:.2rem 0 0;color:var(--mut);font-size:.9rem;white-space:pre-wrap}
.tag{display:inline-block;font-size:.75rem;border:1px solid var(--line);border-radius:99px;padding:0 .5rem;margin-left:.4rem;color:var(--mut)}
article table{border-collapse:collapse;width:100%;display:block;overflow-x:auto}article th,article td{border:1px solid var(--line);padding:.35rem .6rem;text-align:left;vertical-align:top}
article code{background:var(--soft);padding:.1rem .3rem;border-radius:4px;font-size:.9em}article pre{background:var(--soft);padding:1rem;border-radius:8px;overflow-x:auto}article pre code{padding:0}
article blockquote{margin:0;padding-left:1rem;border-left:3px solid var(--line);color:var(--mut)}
.crumb{font-size:.9rem;color:var(--mut);margin-bottom:.5rem}.crumb a{color:var(--mut)}
`;

function page(title: string, body: string, q = "", status = 200, extra: HeadersInit = {}) {
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8", ...SECURITY, ...extra });
  return new Response(
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Second Brain</title><style>${STYLE}</style></head><body><main>
<header><a class="brand" href="/notas">Second Brain</a><nav><a href="/notas">Notas</a><a href="/notas/recentes">Recentes</a><a href="/notas/sair">Sair</a></nav></header>
<form class="q" action="/notas" method="get" role="search"><input name="q" value="${esc(q)}" placeholder="Buscar por palavra ou por assunto" aria-label="Buscar"><button>Buscar</button></form>
${body}</main></body></html>`,
    { status, headers },
  );
}

const noteHref = (path: string) => `/notas/ver/${path.split("/").map(encodeURIComponent).join("/")}`;
const noteTitle = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");

/** "write: a.md" -> the note it left in place (none for a delete). */
export function changedPath(subject: string): string | null {
  const m = subject.match(/^(write|edit|delete|move): (.+)$/);
  if (!m || m[1] === "delete") return null;
  return m[1] === "move" ? m[2].split(" -> ")[1] ?? null : m[2];
}

const ACTION: Record<string, string> = { write: "salvou", edit: "editou", delete: "apagou", move: "moveu" };
const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

function changeItems(changes: { when: number; subject: string }[]) {
  return changes
    .map((c) => {
      const kind = c.subject.split(":")[0];
      const target = changedPath(c.subject);
      const what = c.subject.slice(kind.length + 2);
      const label = target ? `<a href="${esc(noteHref(target))}">${esc(what)}</a>` : esc(what || c.subject);
      return `<li><span class="mut">${esc(fmt.format(new Date(c.when * 1000)))} · ${esc(ACTION[kind] ?? kind)}</span><br>${label}</li>`;
    })
    .join("");
}

function cookie(req: Request, name: string) {
  for (const part of (req.headers.get("Cookie") ?? "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return "";
}

const setCookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

async function s256(verifier: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(d))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const text = (msg: string, status: number) => new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY } });

async function startSignIn(req: Request, env: WebEnv) {
  const state = crypto.randomUUID().replace(/-/g, "");
  const verifier = (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: new URL("/callback/notas", req.url).toString(),
    state,
    scope: "", // identity only
    code_challenge: await s256(verifier),
    code_challenge_method: "S256",
    allow_signup: "false",
  }).toString();
  return new Response(null, { status: 302, headers: { Location: gh.toString(), "Set-Cookie": setCookie(PENDING, await signPending(env.GITHUB_CLIENT_SECRET, state, verifier), 600), ...SECURITY } });
}

/** GET /callback/notas: GitHub sends the owner back; only the owner's account gets a session. */
export async function webCallback(req: Request, env: WebEnv, fetcher: typeof fetch = fetch): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const pending = await verifyPending(env.GITHUB_CLIENT_SECRET, cookie(req, PENDING));
  if (!pending || pending.state !== params.get("state")) return text("Este link de login expirou ou foi aberto em outro navegador. Abra /notas de novo.", 400);
  const code = params.get("code");
  if (!code) return text("Login cancelado no GitHub.", 400);
  const json = async <T>(r: Response): Promise<T | null> => (r.ok ? ((await r.json().catch(() => null)) as T | null) : null);
  const token = await fetcher("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: new URL("/callback/notas", req.url).toString(), code_verifier: pending.verifier }),
  }).then((r) => json<{ access_token?: string; error?: string }>(r));
  if (!token?.access_token) return text(`O login no GitHub falhou (${token?.error ?? "sem token"}). Abra /notas de novo.`, 400);
  const user = await fetcher("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${token.access_token}`, Accept: "application/vnd.github+json", "User-Agent": "second-brain-mcp" },
  }).then((r) => json<{ id: number }>(r));
  // the GitHub token is used only for this check and never stored or logged
  if (!user) return text("Não consegui ler sua conta do GitHub. Tente de novo.", 502);
  if (String(user.id) !== env.OWNER_GITHUB_ID) {
    console.warn(JSON.stringify({ web: "refused", githubId: user.id }));
    return text("Este Second Brain pertence a outra pessoa.", 403);
  }
  const headers = new Headers({ Location: "/notas", ...SECURITY });
  headers.append("Set-Cookie", setCookie(SESSION, await signSession(env.GITHUB_CLIENT_SECRET, env.OWNER_GITHUB_ID), 7 * 86400));
  headers.append("Set-Cookie", setCookie(PENDING, "", 0));
  return new Response(null, { status: 302, headers });
}

/** Everything under /notas. */
export async function webPages(req: Request, env: WebEnv, deps: WebDeps): Promise<Response> {
  if (req.method !== "GET") return text("Método não permitido", 405);
  const url = new URL(req.url);
  if (url.pathname === "/notas/sair") return new Response(null, { status: 302, headers: { Location: "/", "Set-Cookie": setCookie(SESSION, "", 0), ...SECURITY } });
  if (!(await verifySession(env.GITHUB_CLIENT_SECRET, env.OWNER_GITHUB_ID, cookie(req, SESSION)))) return startSignIn(req, env);

  if (url.pathname.startsWith("/notas/ver/")) {
    let path: string;
    try {
      path = checkPath(decodeURIComponent(url.pathname.slice("/notas/ver/".length)));
    } catch {
      return page("Caminho inválido", "<h1>Caminho inválido</h1>", "", 400);
    }
    const body = await deps.read(path);
    if (body === null) return page("Não encontrada", `<h1>Nota não encontrada</h1><p class="mut">${esc(path)}</p>`, "", 404);
    const folders = path.split("/").slice(0, -1);
    const crumb = `<div class="crumb"><a href="/notas">Notas</a>${folders.map((f) => ` / ${esc(f)}`).join("")} / ${esc(noteTitle(path))}</div>`;
    return page(noteTitle(path), `${crumb}<article>${renderMarkdown(body, path)}</article>`);
  }

  if (url.pathname === "/notas/recentes") {
    const p = Math.max(0, Number.parseInt(url.searchParams.get("p") ?? "0", 10) || 0);
    const changes = await deps.changes(50, p * 50);
    const more = changes.length === 50 ? `<p><a href="/notas/recentes?p=${p + 1}">Mais antigas</a></p>` : "";
    return page("Recentes", `<h1>Mudanças recentes</h1><ul class="list">${changeItems(changes) || '<li class="mut">Nada ainda.</li>'}</ul>${more}`);
  }

  if (url.pathname !== "/notas" && url.pathname !== "/notas/") return page("Não encontrada", "<h1>Página não encontrada</h1>", "", 404);

  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 300);
  if (q) {
    const found = await deps.search(q);
    if (!found) return page("Busca", "<h1>Busca indisponível</h1><p>Tente de novo em instantes.</p>", q, 503);
    const hits = found.hits
      .map((h) => `<li class="hit"><a href="${esc(noteHref(h.path))}">${esc(h.path)}</a><span class="tag">${esc(h.matched === "keyword" ? "palavra" : h.matched === "semantic" ? "assunto" : "palavra e assunto")}</span><p>${esc(h.text.slice(0, 280))}</p></li>`)
      .join("");
    const partial = found.partial ? '<p class="mut">Parte da busca está indisponível agora; os resultados podem estar incompletos.</p>' : "";
    return page(`Busca: ${q}`, `<h1>Resultados para “${esc(q)}”</h1>${partial}<ul class="list">${hits || '<li class="mut">Nada encontrado.</li>'}</ul>`, q);
  }

  const [paths, changes] = await Promise.all([deps.list(), deps.changes(8, 0)]);
  const groups = new Map<string, string[]>();
  for (const p of paths) {
    const folder = p.includes("/") ? p.split("/")[0] : "";
    groups.set(folder, [...(groups.get(folder) ?? []), p]);
  }
  const sections = [...groups.entries()]
    .sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)))
    .map(([folder, ps]) => `<h2>${esc(folder || "Início")}</h2><ul class="list">${ps.map((p) => `<li><a href="${esc(noteHref(p))}">${esc(p.slice(folder ? folder.length + 1 : 0).replace(/\.md$/, ""))}</a></li>`).join("")}</ul>`)
    .join("");
  return page(
    "Notas",
    `<h1>Meu Second Brain</h1><p class="mut">${paths.length} notas · somente leitura</p><h2>Mudanças recentes</h2><ul class="list">${changeItems(changes) || '<li class="mut">Nada ainda.</li>'}</ul><p><a href="/notas/recentes">Ver todas</a></p>${sections}`,
  );
}
