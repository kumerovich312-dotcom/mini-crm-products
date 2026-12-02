// The full product description is stored as short markup that a shop owner can type by hand
// and the toolbar inserts:
//   ## Заголовок          ### Подзаголовок
//   **жирный**  *курсив*  [ссылка](https://…)
//   - пункт списка        1. пункт нумерованного списка
// An empty line starts a new paragraph. Everything else is plain text: HTML typed into the
// description is shown as text, never run, so the same output is safe in the panel, on the site
// and in the API. Shared by the browser (preview) and the server (API).

export const MAX_DESCRIPTION_LENGTH = 20_000;
export const MAX_SHORT_DESCRIPTION_LENGTH = 300;

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Bold, italic and links inside one line; the text is escaped before anything is added. */
function renderInline(text: string) {
  let html = escapeHtml(text);
  // Links: only http(s); the address is already escaped, so it cannot close the attribute.
  html = html.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, label: string, href: string) => `<a href="${href}" target="_blank" rel="noopener nofollow">${label}</a>`,
  );
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  html = html.replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>");
  return html;
}

type Block =
  | { kind: "h3" | "h4"; text: string }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "p"; lines: string[] };

function parseBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: { kind: "ul" | "ol"; items: string[] } | null = null;

  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: "p", lines: paragraph });
    if (list) blocks.push(list);
    paragraph = [];
    list = null;
  };

  for (const rawLine of source.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    const heading = /^(#{2,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({ kind: heading[1].length === 2 ? "h3" : "h4", text: heading[2] });
      continue;
    }
    const bullet = /^[-*•]\s+(.+)$/.exec(trimmed);
    const numbered = /^\d{1,3}[.)]\s+(.+)$/.exec(trimmed);
    if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      if (paragraph.length > 0) {
        blocks.push({ kind: "p", lines: paragraph });
        paragraph = [];
      }
      if (!list || list.kind !== kind) {
        if (list) blocks.push(list);
        list = { kind, items: [] };
      }
      list.items.push((bullet ?? numbered)![1]);
      continue;
    }
    if (list) {
      blocks.push(list);
      list = null;
    }
    paragraph.push(trimmed);
  }
  flush();
  return blocks;
}

/** HTML of the description for the site, the API and the preview in the card. */
export function renderRichText(source: string | null | undefined): string {
  if (!source?.trim()) return "";
  return parseBlocks(source)
    .map((block) => {
      switch (block.kind) {
        case "h3":
        case "h4":
          return `<${block.kind}>${renderInline(block.text)}</${block.kind}>`;
        case "ul":
        case "ol":
          return `<${block.kind}>${block.items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</${block.kind}>`;
        default:
          return `<p>${block.lines.map(renderInline).join("<br>")}</p>`;
      }
    })
    .join("");
}

/** The description as plain text: for the bot, search snippets and SEO fallbacks. */
export function richTextToPlain(source: string | null | undefined): string {
  if (!source?.trim()) return "";
  return parseBlocks(source)
    .map((block) => {
      // A link keeps its address: the bot can send it to the client.
      const strip = (text: string) =>
        text
          .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)")
          .replace(/\*\*([^*\n]+)\*\*/g, "$1")
          .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1$2")
          .replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, "$1$2");
      switch (block.kind) {
        case "ul":
        case "ol":
          return block.items
            .map((item, index) => `${block.kind === "ul" ? "•" : `${index + 1}.`} ${strip(item)}`)
            .join("\n");
        case "p":
          return block.lines.map(strip).join("\n");
        default:
          return strip(block.text);
      }
    })
    .join("\n\n");
}
