// Web viewer: read-only pages at /notas for the owner, signed in with GitHub (same OAuth app as the MCP
// sign-in; GitHub OAuth apps accept only the registered /callback, so the web flow returns there with a "notas_" state). Nothing here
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
/** Prefix of the web sign-in state: /callback sends these to webCallback, every other state to the MCP sign-in. */
export const WEB_STATE = "notas_";
const PENDING = "__Host-sb_oauth";

// The copy button's script, the page's only script, allowed by its hash (no inline or remote scripts).
const SCRIPT = `document.addEventListener("click",function(e){var b=e.target.closest("button[data-p]");if(!b)return;navigator.clipboard.writeText(b.getAttribute("data-p")).then(function(){var t=b.textContent;b.textContent="Copiado \u2713";b.disabled=true;setTimeout(function(){b.textContent=t;b.disabled=false},1600)})});`;
let scriptHash: Promise<string> | null = null;
const hashOf = (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)).then((d) => btoa(String.fromCharCode(...new Uint8Array(d))));
const csp = async () => `default-src 'none'; script-src 'sha256-${await (scriptHash ??= hashOf(SCRIPT))}'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
const SECURITY = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" };

const STYLE = `
:root{--bg:#fafafa;--card:#fff;--fg:#111;--mut:#6b6b6b;--line:#e6e6e6;--soft:#f2f2f2;--chip:#ededed}
@media (prefers-color-scheme:dark){:root{--bg:#0b0b0b;--card:#141414;--fg:#ededed;--mut:#9a9a9a;--line:#262626;--soft:#1b1b1b;--chip:#222}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:inherit}main{max-width:72rem;margin:0 auto;padding:1.25rem 1.25rem 4rem}main.read{max-width:48rem}
header{display:flex;gap:1rem;align-items:center;justify-content:space-between;padding-bottom:1rem;margin-bottom:1.5rem;border-bottom:1px solid var(--line);flex-wrap:wrap}
header a.brand{font-weight:800;text-decoration:none;letter-spacing:.01em}header nav{display:flex;gap:1.1rem;font-size:.9rem}header nav a{color:var(--mut);text-decoration:none}header nav a:hover{color:var(--fg)}
form.q{display:flex;gap:.5rem;margin:0 0 2rem}form.q input{flex:1;padding:.7rem .9rem;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--fg);font:inherit}
form.q button,.btn{padding:.6rem 1rem;border:1px solid var(--fg);border-radius:10px;background:var(--fg);color:var(--bg);font:inherit;cursor:pointer}
h1{font-size:2rem;line-height:1.2;margin:.2rem 0 .4rem;letter-spacing:-.01em}h2{font-size:1.2rem;margin:2.4rem 0 1rem}.mut{color:var(--mut);font-size:.92rem}.lead{color:var(--mut);margin:0 0 1.6rem}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:.8rem;margin-bottom:1rem}
.step{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:.9rem 1rem;display:flex;gap:.75rem}
.step b{display:block;font-size:.95rem}.step span.n{flex:none;width:1.6rem;height:1.6rem;border:1px solid var(--line);border-radius:6px;display:grid;place-items:center;font-size:.8rem;color:var(--mut)}.step p{margin:.1rem 0 0;color:var(--mut);font-size:.85rem;line-height:1.4}
.sec{display:flex;align-items:center;gap:.6rem;margin:2.6rem 0 1rem}.sec svg{width:20px;height:20px;flex:none}.sec .tag{font:700 .72rem/1 ui-monospace,monospace;letter-spacing:.06em;color:var(--mut);text-transform:uppercase}.sec h2{margin:0}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:.9rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1rem;display:flex;flex-direction:column;gap:.55rem;min-height:11rem}
.card h3{margin:0;font-size:1rem;line-height:1.3}.card h3 a{text-decoration:none}.card h3 a:hover{text-decoration:underline}
.card p{margin:0;font-size:.9rem;color:var(--mut);line-height:1.45;flex:1}
.card .path{font:.78rem ui-monospace,monospace;color:var(--mut)}.card .path:before{content:"<> ";opacity:.7}
.card button{align-self:flex-start;padding:.35rem .7rem;border:1px solid var(--line);border-radius:8px;background:var(--soft);color:var(--fg);font:500 .8rem system-ui,sans-serif;cursor:pointer}.card button:hover{border-color:var(--fg)}
ul.list{list-style:none;padding:0;margin:0}ul.list li{padding:.5rem 0;border-bottom:1px solid var(--line)}ul.list a{text-decoration:none}ul.list a:hover{text-decoration:underline}
ul.list.recent{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:.4rem 1rem}ul.list.recent li:last-child{border-bottom:0}
.hit p{margin:.2rem 0 0;color:var(--mut);font-size:.9rem;white-space:pre-wrap}
.pill{display:inline-block;font-size:.72rem;border:1px solid var(--line);border-radius:99px;padding:0 .5rem;margin-left:.4rem;color:var(--mut)}
article{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1.2rem 1.6rem}
article table{border-collapse:collapse;width:100%;display:block;overflow-x:auto}article th,article td{border:1px solid var(--line);padding:.35rem .6rem;text-align:left;vertical-align:top}
article code{background:var(--soft);padding:.1rem .3rem;border-radius:4px;font-size:.9em}article pre{background:var(--soft);padding:1rem;border-radius:8px;overflow-x:auto}article pre code{padding:0}
article blockquote{margin:0;padding-left:1rem;border-left:3px solid var(--line);color:var(--mut)}
.acts{display:flex;gap:.5rem;flex-wrap:wrap}a.btn{text-decoration:none;font-size:.85rem;padding:.4rem .8rem}a.btn.ghost{background:transparent;color:var(--fg);border-color:var(--line)}a.btn.ghost:hover{border-color:var(--fg)}
.card .pill{align-self:flex-start;margin:0}
article details{margin:.35rem 0 .2rem}article summary{cursor:pointer;color:var(--mut);font-size:.88rem}article details[open] summary{margin-bottom:.25rem}
.crumb{font-size:.9rem;color:var(--mut);margin-bottom:.8rem}.crumb a{color:var(--mut)}
`;

async function page(title: string, body: string, q = "", status = 200, read = false) {
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8", ...SECURITY, "Content-Security-Policy": await csp() });
  return new Response(
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Second Brain</title><style>${STYLE}</style></head><body><main${read ? ' class="read"' : ""}>
<header><a class="brand" href="/notas">Second Brain</a><nav><a href="/notas">Notas</a><a href="/notas/recentes">Recentes</a><a href="/notas/sair">Sair</a></nav></header>
<form class="q" action="/notas" method="get" role="search"><input name="q" value="${esc(q)}" placeholder="Buscar por palavra ou por assunto" aria-label="Buscar"><button>Buscar</button></form>
${body}</main><script>${SCRIPT}</script></body></html>`,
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
  const state = WEB_STATE + crypto.randomUUID().replace(/-/g, "");
  const verifier = (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: new URL("/callback", req.url).toString(),
    state,
    scope: "", // identity only
    code_challenge: await s256(verifier),
    code_challenge_method: "S256",
    allow_signup: "false",
  }).toString();
  return new Response(null, { status: 302, headers: { Location: gh.toString(), "Set-Cookie": setCookie(PENDING, await signPending(env.GITHUB_CLIENT_SECRET, state, verifier), 600), ...SECURITY } });
}

/** GET /callback with a "notas_" state: GitHub sends the owner back; only the owner's account gets a session. */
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
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: new URL("/callback", req.url).toString(), code_verifier: pending.verifier }),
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

const svg = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  home: svg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>'),
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>'),
  book: svg('<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/>'),
  repeat: svg('<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>'),
  code: svg('<path d="M8 6l-6 6 6 6"/><path d="M16 6l6 6-6 6"/>'),
  brief: svg('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>'),
  bulb: svg('<path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>'),
  folder: svg('<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  play: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 9l5 3-5 3z"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
};
const FOLDERS: Record<string, { title: string; tag: string; icon: string }> = {
  "": { title: "Início", tag: "mapa", icon: ICON.home },
  perfil: { title: "Quem eu sou", tag: "perfil", icon: ICON.user },
  estudos: { title: "Estudos", tag: "estudos", icon: ICON.book },
  revisoes: { title: "Revisões", tag: "revisões", icon: ICON.repeat },
  projetos: { title: "Projetos", tag: "projetos", icon: ICON.code },
  carreira: { title: "Carreira", tag: "carreira", icon: ICON.brief },
  ideias: { title: "Ideias", tag: "ideias", icon: ICON.bulb },
};
const FOLDER_ORDER = ["", "estudos", "revisoes", "projetos", "carreira", "ideias", "perfil"];

/** Markdown reduced to plain text, for a card's summary. */
const plainText = (s: string) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^\s*>\s?/gm, "").replace(/[*_`#|]/g, "").replace(/\s+/g, " ").trim();

function studyPrompt(path: string, title: string) {
  const folder = path.split("/")[0];
  const read = `Use meu Second Brain (MCP): leia a nota "${path}" (${title}).`;
  if (folder === "projetos") return `${read} Me faça 3 perguntas de entrevista técnica sobre esse projeto, uma por vez: arquitetura, trade-offs e o que eu faria diferente. Corrija cada resposta e no fim salve um resumo do que errei em revisoes/.`;
  if (folder === "carreira") return `${read} Me ajude a treinar como apresento isso numa entrevista: faça 3 perguntas, uma por vez, e dê feedback em cada resposta.`;
  if (folder === "revisoes") return `${read} Faça a revisão dos cards que vencem hoje, uma pergunta por vez, e atualize a nota com o resultado.`;
  return `${read} Me explique o assunto partindo do problema real até o nome técnico, com um exemplo do meu dia a dia em SOC. Depois faça 3 perguntas, uma por vez, corrija minhas respostas e salve o que eu errei em revisoes/.`;
}

/** One card on the home page: title from the first heading, summary from the first paragraph. */
export function noteCard(path: string, body: string) {
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const title = heading && heading.length > 1 ? plainText(heading) : noteTitle(path);
  const para = body.split(/\n\s*\n/).map((b) => b.trim()).find((b) => b && !b.startsWith("#") && !b.startsWith("|") && !b.startsWith("```")) ?? "";
  let summary = plainText(para.replace(/^[-*]\s+/gm, ""));
  if (summary.length > 150) summary = summary.slice(0, 147).replace(/\s+\S*$/, "") + "\u2026";
  return `<div class="card"><h3><a href="${esc(noteHref(path))}">${esc(title)}</a></h3><p>${esc(summary)}</p><span class="path">${esc(path)}</span><button type="button" data-p="${esc(studyPrompt(path, title))}">Copiar prompt de estudo</button></div>`;
}

/** The lesson page of a study note: the first claude.ai artifact link in it (nothing else is trusted). */
export function lessonLink(body: string): string | null {
  return body.match(/https:\/\/claude\.ai\/artifact\/[A-Za-z0-9_-]+/)?.[0] ?? null;
}

/** A card in "Aulas": title, summary, track, and two buttons (the lesson page and the note with the questions). */
export function lessonCard(path: string, body: string) {
  const link = lessonLink(body);
  if (!link) return null;
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const title = heading ? plainText(heading) : noteTitle(path);
  const para = body.split(/\n\s*\n/).map((b) => b.trim()).find((b) => b && !b.startsWith("#") && !b.startsWith("|")) ?? "";
  let summary = plainText(para.replace(/^Promessa:\s*/i, ""));
  if (summary.length > 150) summary = summary.slice(0, 147).replace(/\s+\S*$/, "") + "\u2026";
  const parts = path.split("/");
  const track = parts[0] === "estudos" && parts.length > 2 ? parts[1] : "";
  const questions = (body.match(/^\d+\.\s/gm) ?? []).length;
  return `<div class="card lesson">${track ? `<span class="pill">${esc(track)}</span>` : ""}<h3><a href="${esc(noteHref(path))}">${esc(title)}</a></h3><p>${esc(summary)}</p><div class="acts"><a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Abrir aula</a><a class="btn ghost" href="${esc(noteHref(path))}">Resumo${questions ? ` e ${questions} perguntas` : ""}</a></div></div>`;
}

/** In the rendered note, the bold answer of each question (section "Perguntas") goes behind a click. */
export function hideAnswers(html: string) {
  return html.replace(/(<h2[^>]*>[^<]*Perguntas[^<]*<\/h2>)([\s\S]*?)(?=<h2|$)/i, (_m, h: string, sec: string) =>
    h + sec.replace(/<li>([\s\S]*?)(<strong>[\s\S]*?)<\/li>/g, (_l, q: string, a: string) => `<li>${q}<details><summary>Ver resposta</summary>${a.trim()}</details></li>`));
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
    const link = lessonLink(body);
    const open = link ? `<p><a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Abrir a aula</a></p>` : "";
    return page(noteTitle(path), `${crumb}${open}<article>${hideAnswers(renderMarkdown(body, path))}</article>`, "", 200, true);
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

  const [paths, changes] = await Promise.all([deps.list(), deps.changes(6, 0)]);
  const bodies = await Promise.all(paths.map((p) => deps.read(p).catch(() => null)));
  const groups = new Map<string, string[]>();
  paths.forEach((p, i) => {
    const folder = p.includes("/") ? p.split("/")[0] : "";
    groups.set(folder, [...(groups.get(folder) ?? []), noteCard(p, bodies[i] ?? "")]);
  });
  const lessons = paths.map((p, i) => lessonCard(p, bodies[i] ?? "")).filter((c): c is string => !!c);
  const lessonSec = lessons.length ? `<div class="sec">${ICON.play}<span class="tag">aulas</span><h2>Aulas (${lessons.length})</h2></div><div class="grid">${lessons.join("")}</div>` : "";
  const order = (f: string) => { const i = FOLDER_ORDER.indexOf(f); return i < 0 ? FOLDER_ORDER.length : i; };
  const sections = [...groups.entries()]
    .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b))
    .map(([folder, cards]) => {
      const meta = FOLDERS[folder] ?? { title: folder, tag: folder, icon: ICON.folder };
      return `<div class="sec">${meta.icon}<span class="tag">${esc(meta.tag)}</span><h2>${esc(meta.title)}</h2></div><div class="grid">${cards.join("")}</div>`;
    })
    .join("");
  const steps = [
    ["Buscar", "Por palavra ou por assunto, na caixa acima."],
    ["Ler", "Clique no título do card para abrir a nota inteira."],
    ["Estudar", "O botão copia um prompt: cole no Claude e estude com IA."],
    ["Salvar", "Peça ao Claude: \u201csalva isso no meu Brain\u201d."],
  ]
    .map(([t, d], i) => `<div class="step"><span class="n">${i + 1}</span><div><b>${t}</b><p>${d}</p></div></div>`)
    .join("");
  return page(
    "Notas",
    `<h1>Meu Second Brain</h1><p class="lead">${paths.length} notas. Cada card é uma nota; o botão copia um prompt pra estudar com IA.</p><div class="steps">${steps}</div>${lessonSec}
<div class="sec">${ICON.clock}<span class="tag">agora</span><h2>Mudanças recentes</h2></div><ul class="list recent">${changeItems(changes) || '<li class="mut">Nada ainda.</li>'}<li><a href="/notas/recentes">Ver todas \u2192</a></li></ul>${sections}`,
  );
}
