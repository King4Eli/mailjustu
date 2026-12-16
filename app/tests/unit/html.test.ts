import { describe, expect, it } from "vitest";
import { htmlToText, renderSafeHtml } from "../../src/server/mail/html";

describe("renderSafeHtml", () => {
  it("strips scripts, handlers and javascript: links", () => {
    const { html } = renderSafeHtml(
      `<p onclick="x()">hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a><iframe src="https://e.com"></iframe>`,
      [],
    );
    expect(html).not.toMatch(/script|onclick|javascript:|iframe/i);
    expect(html).toContain("<p>hi</p>");
  });

  it("opens links in a new tab without referrer", () => {
    const { html } = renderSafeHtml(`<a href="https://example.com">x</a>`, []);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("blocks remote images and CSS urls unless allowed", () => {
    const src = `<img src="https://tracker.example/p.gif" alt="t"><div style="background:url(https://t.example/b.png)">x</div>`;
    const blocked = renderSafeHtml(src, []);
    expect(blocked.remoteContentBlocked).toBe(true);
    expect(blocked.html).not.toContain("tracker.example");
    expect(blocked.html).not.toContain("t.example/b.png");

    const allowed = renderSafeHtml(src, [], { allowRemote: true });
    expect(allowed.remoteContentBlocked).toBe(false);
    expect(allowed.html).toContain("https://tracker.example/p.gif");
  });

  it("inlines cid images as data URIs", () => {
    const { html, remoteContentBlocked } = renderSafeHtml(`<img src="cid:logo@x">`, [
      { cid: "logo@x", contentType: "image/png", content: Buffer.from("png") },
    ]);
    expect(html).toContain(`src="data:image/png;base64,${Buffer.from("png").toString("base64")}"`);
    expect(remoteContentBlocked).toBe(false);
  });

  it("htmlToText drops markup", () => {
    expect(htmlToText("<p>Hello <b>you</b></p>")).toBe("Hello you");
  });
});
