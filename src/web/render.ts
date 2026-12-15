// Markdown to HTML for the web viewer. Raw HTML in a note is shown as text, never run; links between
// notes open in the viewer; only http(s), mailto and in-page links survive.
import { Marked } from "marked";

export const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A link inside `from` resolved against the note's folder: "../revisoes/csirt.md" from "estudos/csirt.md". */
function resolve(from: string, href: string) {
  const parts = from.split("/").slice(0, -1);
  for (const seg of href.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  return parts.join("/");
}

function safeHref(href: string, from: string): string | null {
  const h = href.trim();
  if (/^(https?:|mailto:)/i.test(h)) return h;
  if (h.startsWith("#")) return h;
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith("//")) return null; // javascript:, data:, protocol-relative...
  const [path, hash] = h.split("#");
  if (!path) return null;
  const target = path.startsWith("/") ? path.slice(1) : resolve(from, path);
  return `/notas/ver/${target.split("/").map(encodeURIComponent).join("/")}${hash ? `#${encodeURIComponent(hash)}` : ""}`;
}

export function renderMarkdown(body: string, from: string): string {
  const md = new Marked({ gfm: true, breaks: false });
  md.use({
    renderer: {
      html({ text }) {
        return esc(text);
      },
      link({ href, title, tokens }) {
        const label = this.parser.parseInline(tokens);
        const safe = safeHref(href, from);
        if (!safe) return label;
        const external = /^https?:/i.test(safe);
        return `<a href="${esc(safe)}"${title ? ` title="${esc(title)}"` : ""}${external ? ' rel="noopener noreferrer" target="_blank"' : ""}>${label}</a>`;
      },
      image({ text }) {
        return esc(text); // images would load third-party URLs: show the alt text
      },
    },
  });
  return md.parse(body, { async: false }) as string;
}
