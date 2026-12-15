// Web viewer (/notas): read-only pages for the owner, behind its own GitHub sign-in.
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "../src/web/render";
import { signSession, verifySession } from "../src/web/session";

const BASE = "https://example.com";
const get = (path: string, cookie?: string) => exports.default.fetch(`${BASE}${path}`, { redirect: "manual", headers: cookie ? { Cookie: cookie } : {} });
const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith(`${name}=`)) ?? "";

describe("web session cookie", () => {
  it("accepts its own signature for the owner until it expires", async () => {
    const now = 1_000_000;
    const v = await signSession("secret", "42", now);
    expect(await verifySession("secret", "42", v, now + 60)).toBe(true);
    expect(await verifySession("secret", "42", v, now + 8 * 86400)).toBe(false); // expired (7 days)
    expect(await verifySession("other", "42", v, now + 60)).toBe(false); // other key
    expect(await verifySession("secret", "7", v, now + 60)).toBe(false); // other owner
    expect(await verifySession("secret", "42", v.replace(/.$/, (c) => (c === "a" ? "b" : "a")), now + 60)).toBe(false); // tampered
    expect(await verifySession("secret", "42", "", now)).toBe(false);
  });
});

describe("markdown rendering", () => {
  it("escapes raw HTML instead of running it", () => {
    const out = renderMarkdown("oi <script>alert(1)</script> <img src=x onerror=alert(1)>", "a.md");
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).toContain("&#60;script&#62;");
  });

  it("turns links between notes into viewer links, relative to the note", () => {
    expect(renderMarkdown("[CSIRT](../revisoes/csirt.md)", "estudos/csirt.md")).toContain('href="/notas/ver/revisoes/csirt.md"');
    expect(renderMarkdown("[Perfil](perfil/jean.md)", "README.md")).toContain('href="/notas/ver/perfil/jean.md"');
  });

  it("keeps web links and drops javascript: links", () => {
    expect(renderMarkdown("[site](https://janthesec.com)", "a.md")).toContain('href="https://janthesec.com"');
    const bad = renderMarkdown("[x](javascript:alert(1))", "a.md");
    expect(bad).not.toContain("javascript:");
  });

  it("renders tables", () => {
    expect(renderMarkdown("| a | b |\n|---|---|\n| 1 | 2 |", "a.md")).toContain("<table>");
  });
});

describe("/notas sign-in", () => {
  it("sends a visitor without a session to GitHub, back to the registered /callback with a notas_ state", async () => {
    const res = await get("/notas");
    expect(res.status).toBe(302);
    const gh = new URL(res.headers.get("Location")!);
    expect(gh.origin + gh.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(gh.searchParams.get("redirect_uri")).toBe(`${BASE}/callback`); // GitHub OAuth apps accept only the registered callback
    expect(gh.searchParams.get("code_challenge_method")).toBe("S256");
    expect(gh.searchParams.get("state")).toMatch(/^notas_/);
    expect(cookieOf(res, "__Host-sb_oauth")).not.toBe("");
  });

  async function signIn(githubId: number) {
    const start = await get("/notas");
    const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      return url.includes("access_token") ? Response.json({ access_token: "gh" }) : Response.json({ id: githubId, login: "x" });
    });
    try {
      return await get(`/callback?code=c&state=${encodeURIComponent(state)}`, cookieOf(start, "__Host-sb_oauth"));
    } finally {
      spy.mockRestore();
    }
  }

  it("lets the owner in with a session cookie", async () => {
    const back = await signIn(42);
    expect(back.status).toBe(302);
    expect(back.headers.get("Location")).toBe("/notas");
    const set = back.headers.getSetCookie().find((c) => c.startsWith("__Host-sb_web="))!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/Secure/i);
  });

  it("refuses anyone else", async () => {
    expect((await signIn(7)).status).toBe(403);
  });

  it("refuses a callback without the state cookie", async () => {
    expect((await get("/callback?code=c&state=notas_abc")).status).toBe(400);
  });
});

describe("home cards", () => {
  it("builds a card per note: title from the first heading, summary from the first paragraph, a study prompt by folder", async () => {
    const { noteCard } = await import("../src/web/pages");
    const card = noteCard("estudos/csirt.md", "# CSIRT e resposta\n\nMatéria principal, <b>foco</b> em entrevistas.\n\n## Base");
    expect(card).toContain("CSIRT e resposta");
    expect(card).toContain("Matéria principal, &#60;b&#62;foco&#60;/b&#62; em entrevistas.");
    expect(card).toContain('href="/notas/ver/estudos/csirt.md"');
    expect(card).toMatch(/data-p="[^"]*estudos\/csirt\.md/);
  });
});

describe("/notas pages", () => {
  let session = "";
  beforeAll(async () => {
    session = `__Host-sb_web=${await signSession("test-secret", "42", Math.floor(Date.now() / 1000))}`;
    const db = (env as any).DB as D1Database;
    await applyD1Migrations(db, (env as any).TEST_MIGRATIONS as D1Migration[]);
    await db.prepare("INSERT INTO chunks_fts (path, seq, text) VALUES ('projetos/acmecorp.md', 0, 'Call com a <b>Maria</b> sobre a Acmecorp')").run();
  });

  it("searches by keyword, escapes snippets and is never cached or framed", async () => {
    const res = await get("/notas?q=acme", session);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain('href="/notas/ver/projetos/acmecorp.md"');
    expect(page).toContain("&#60;b&#62;Maria");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    // the only script is the copy button's, allowed by its hash: no inline or remote scripts
    expect(res.headers.get("Content-Security-Policy")).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'(;|$)/);
    expect(res.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline' ;");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("refuses an invalid note path before touching storage", async () => {
    expect((await get("/notas/ver/..%2Fsegredo.md", session)).status).toBe(400);
  });

  it("signs out", async () => {
    const res = await get("/notas/sair", session);
    expect(res.status).toBe(302);
    expect(res.headers.getSetCookie().find((c) => c.startsWith("__Host-sb_web="))).toMatch(/Max-Age=0/);
  });
});

describe("aulas (lessons) on the site", () => {
  const note = "# Security+: Criptografia e PKI\n\nPromessa: como a Ana manda um arquivo.\n\n## Perguntas (com respostas)\n\n1. Com qual chave o Carlos assina? **A privada dele.**\n2. O que a assinatura não dá? **Confidencialidade.**\n\n## Arquivo\n\n- Página: https://claude.ai/artifact/YaWMknAFytKaP3v2EoXv6F\n";

  it("finds the lesson page link only on claude.ai artifacts", async () => {
    const { lessonLink } = await import("../src/web/pages");
    expect(lessonLink(note)).toBe("https://claude.ai/artifact/YaWMknAFytKaP3v2EoXv6F");
    expect(lessonLink("veja https://evil.com/artifact/x")).toBeNull();
    expect(lessonLink("sem link")).toBeNull();
  });

  it("builds a lesson card that opens the page and the summary", async () => {
    const { lessonCard } = await import("../src/web/pages");
    const card = lessonCard("estudos/geral/securityplus-criptografia-pki.md", note)!;
    expect(card).toContain("Security+: Criptografia e PKI");
    expect(card).toContain('href="https://claude.ai/artifact/YaWMknAFytKaP3v2EoXv6F"');
    expect(card).toContain('rel="noopener noreferrer"');
    expect(card).toContain('href="/notas/ver/estudos/geral/securityplus-criptografia-pki.md"');
    expect(card).toContain("geral");
    expect(lessonCard("estudos/x.md", "# Sem aula")).toBeNull();
  });

  it("hides the answers of the questions behind a click, only in the questions section", async () => {
    const { hideAnswers } = await import("../src/web/pages");
    const html = renderMarkdown(note + "\n## Outra\n\n- item **negrito**\n", "estudos/geral/x.md");
    const out = hideAnswers(html);
    expect(out).toContain("<details><summary>Ver resposta</summary><strong>A privada dele.</strong></details>");
    expect(out.match(/<details>/g)?.length).toBe(2);
    expect(out).toContain("<li>item <strong>negrito</strong></li>"); // other sections untouched
  });
});
