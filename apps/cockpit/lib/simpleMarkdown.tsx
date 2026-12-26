import type { ReactNode } from "react";

/**
 * Small, dependency-free markdown-ish renderer for agent-authored prose —
 * task descriptions, build-task specs, IRAC notes. Handles the patterns
 * this repo's agents actually write: `#`..`######` headings, `**bold**`,
 * inline `` `code` ``, fenced ``` code blocks ```, `-`/`*`/numbered lists
 * (with `- [ ]`/`- [x]` checkboxes), `---` rules, and blank-line paragraph
 * breaks. Not a spec-complete markdown parser (no tables, no links, no
 * nested lists) — scoped deliberately, so a handful of formatting patterns
 * don't need a full markdown dependency pulled into the app.
 */

const HEADING_TAGS = ["h3", "h4", "h5", "h6"] as const;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter((s) => s !== "");
  return parts.map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1) {
      return (
        <code key={`${keyPrefix}-${i}`} className="md-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 3) {
      return <strong key={`${keyPrefix}-${i}`}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

type ListItem = { text: string; ordered: boolean; checked?: boolean };

const BULLET_RE = /^\s*[-*]\s+(?:\[([ xX])\]\s+)?(.*)$/;
const NUMBERED_RE = /^\s*\d+\.\s+(.*)$/;

export function renderSimpleMarkdown(source: string): ReactNode {
  const lines = (source || "").replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let key = 0;
  let paragraphBuf: string[] = [];

  const flushParagraph = () => {
    const text = paragraphBuf.join(" ").trim();
    paragraphBuf = [];
    if (!text) return;
    blocks.push(<p key={`p-${key}`}>{renderInline(text, `p-${key++}`)}</p>);
  };

  const flushList = (items: ListItem[]) => {
    if (!items.length) return;
    const ordered = items[0].ordered;
    const listKey = `l-${key++}`;
    const children = items.map((it, idx) => (
      <li key={idx}>
        {it.checked !== undefined ? (
          <input type="checkbox" checked={it.checked} readOnly disabled />
        ) : null}
        {renderInline(it.text, `${listKey}-${idx}`)}
      </li>
    ));
    blocks.push(
      ordered ? (
        <ol key={listKey} className="md-list">
          {children}
        </ol>
      ) : (
        <ul key={listKey} className="md-list">
          {children}
        </ul>
      ),
    );
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line)) {
      flushParagraph();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing fence (or EOF if unterminated)
      blocks.push(
        <pre key={`c-${key++}`} className="md-codeblock">
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      const idx = Math.min(heading[1].length - 1, HEADING_TAGS.length - 1);
      const HeadingTag = HEADING_TAGS[idx];
      blocks.push(
        <HeadingTag key={`h-${key}`} className="md-heading">
          {renderInline(heading[2], `h-${key++}`)}
        </HeadingTag>,
      );
      i++;
      continue;
    }

    if (BULLET_RE.test(line) || NUMBERED_RE.test(line)) {
      flushParagraph();
      const items: ListItem[] = [];
      while (i < lines.length) {
        const bm = lines[i].match(BULLET_RE);
        const nm = lines[i].match(NUMBERED_RE);
        if (bm) {
          items.push({
            text: bm[2],
            ordered: false,
            checked: bm[1] != null ? bm[1].toLowerCase() === "x" : undefined,
          });
          i++;
        } else if (nm) {
          items.push({ text: nm[1], ordered: true });
          i++;
        } else {
          break;
        }
      }
      flushList(items);
      continue;
    }

    if (/^-{3,}$/.test(line.trim())) {
      flushParagraph();
      blocks.push(<hr key={`hr-${key++}`} className="md-hr" />);
      i++;
      continue;
    }

    if (line.trim() === "") {
      flushParagraph();
      i++;
      continue;
    }

    paragraphBuf.push(line.trim());
    i++;
  }
  flushParagraph();

  return <>{blocks}</>;
}
