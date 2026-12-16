import sanitizeHtml from "sanitize-html";

interface InlineImage {
  cid?: string;
  contentType?: string;
  content?: Buffer;
}

function escapeRegExp(value: string): string {
  return value.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, "\\$&");
}

// Swaps cid: references for data: URIs so inline images need no extra request.
function inlineCidImages(html: string, attachments: InlineImage[]): string {
  let result = html;
  for (const att of attachments) {
    if (!att.cid || !att.content) continue;
    const dataUri = `data:${att.contentType || "application/octet-stream"};base64,${att.content.toString("base64")}`;
    result = result.replace(new RegExp(`cid:${escapeRegExp(att.cid)}`, "gi"), dataUri);
  }
  return result;
}

export function htmlToText(html: string): string {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const REMOTE_URL_IN_CSS = /url\(\s*(['"]?)\s*(https?:)?\/\/[^)]*\)/gi;

export interface SafeHtml {
  html: string;
  // True if remote images/backgrounds were stripped (tracking pixels).
  remoteContentBlocked: boolean;
}

// Allowlist sanitize. Still permits <style> and style="", which is only
// safe because the client renders the result in a sandboxed iframe
// without allow-scripts or allow-same-origin. Don't render it elsewhere.
//
// Remote images are blocked unless allowRemote: loading them tells the
// sender the mail was opened, and from which IP.
export function renderSafeHtml(
  html: string,
  attachments: InlineImage[],
  opts: { allowRemote?: boolean } = {},
): SafeHtml {
  let blocked = false;
  const withImages = inlineCidImages(html, attachments);
  let out = sanitizeHtml(withImages, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      "img", "font", "span", "u", "style", "h1", "h2", "h3", "h4", "h5", "h6", "center",
    ]),
    allowedAttributes: {
      "*": ["style", "class", "align", "width", "height", "color", "bgcolor", "valign", "dir"],
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt", "width", "height"],
      font: ["face", "size", "color"],
      table: ["border", "cellpadding", "cellspacing"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan"],
    },
    allowedSchemes: ["http", "https", "mailto", "data"],
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    allowProtocolRelative: false,
    allowVulnerableTags: true, // <style>; see the iframe note above
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer" }),
      img: (tagName, attribs) => {
        if (!opts.allowRemote && /^https?:/i.test(attribs.src || "")) {
          blocked = true;
          const { src: _src, ...rest } = attribs;
          return { tagName, attribs: { ...rest, alt: rest.alt || "" } };
        }
        return { tagName, attribs };
      },
    },
  });
  if (!opts.allowRemote && REMOTE_URL_IN_CSS.test(out)) {
    blocked = true;
    out = out.replace(REMOTE_URL_IN_CSS, "none");
  }
  REMOTE_URL_IN_CSS.lastIndex = 0;
  return { html: out, remoteContentBlocked: blocked };
}
