import { describe, expect, it } from "vitest";
import { brandEmail, brandText, detectMailTool } from "../src/index";

// Shapes copied from the apps' own templates; addresses are synthetic.
const TWENTY_INVITE = `<html><head><title>Twenty email</title></head><table><tbody><tr><td><img alt="Twenty logo" height="40" src="https://app.twenty.com/images/icons/windows11/Square150x150Logo.scale-100.png" style="display:block;margin-bottom:40px" width="40"/><h1>Join your team on Twenty</h1><p>Pat (<a href="mailto:owner@example.com">owner@example.com</a>) has invited you.</p><a href="https://x3.example.test/invite/abc">Accept invite</a><h3 style="font-size:16px">What is Twenty?</h3><p>It&#x27;s a CRM.</p><table><tbody><tr><td><a href="https://twenty.com/">Website</a><a href="https://github.com/twentyhq/twenty">Github</a></td></tr></tbody></table><p>Twenty.com, Public Benefit Corporation<br/>San Francisco / Paris</p></td></tr></tbody></table></td></tr></tbody></table></html>`;

const N8N_INVITE = `<html><head><style>p { color: #333 } .n8n { x: 1 }</style></head><body><img alt="n8n" src="cid:n8n-logo" style="border:0;display:block;height:auto;width:100%;" width="125" height="auto" /><p>You have been invited to join n8n at https://hive.example.test.</p><a href="https://docs.n8n.io/flow-logic/error-handling/">Docs</a><p>n8n GmbH, Novalisstraße 10, 10115 Berlin, Germany</p></body></html>`;

describe("brandEmail", () => {
  it("rebrands a Twenty invite as X3 and drops the vendor blurb and footer", () => {
    const r = brandEmail({ subject: "Join your team on Twenty", html: TWENTY_INVITE, text: "Visit https://twenty.com/ to learn about Twenty" });
    expect(r.tool).toBe("x3");
    expect(r.subject).toBe("Join your team on X3");
    expect(r.text).toBe("Visit https://prodtus.com to learn about X3");
    const h = r.html!;
    expect(h).toContain("<title>X3 email</title>");
    expect(h).toContain("Join your team on X3");
    expect(h).toContain('src="https://x3.prodtus.com/__prodtus/tools/x3/x3_lockup_on_light.png"');
    expect(h).toContain('alt="X3"');
    expect(h).toContain('width="84"');
    expect(h).not.toMatch(/twenty/i);
    expect(h).toContain("Sent by X3, part of the");
    // The invite link and the sender stay exactly as they were.
    expect(h).toContain('href="https://x3.example.test/invite/abc"');
    expect(h).toContain("mailto:owner@example.com");
  });

  it("rebrands an n8n email as Hive, swaps the attached logo and keeps CSS untouched", () => {
    const r = brandEmail({ subject: "You've been invited to n8n", html: N8N_INVITE });
    expect(r.tool).toBe("hive");
    expect(r.subject).toBe("You've been invited to Hive");
    expect(r.droppedCids).toEqual(["n8n-logo"]);
    const h = r.html!;
    expect(h).toContain(".n8n { x: 1 }");
    expect(h).toContain('src="https://hive.prodtus.com/__prodtus/tools/hive/hive_lockup_on_light.png"');
    expect(h).not.toContain("width:100%");
    expect(h).toContain("join Hive at https://hive.example.test.");
    expect(h).toContain('href="https://prodtus.com"');
    expect(h).toContain("<p>Prodtus</p>");
  });

  it("renames Appsmith and leaves unrelated mail alone", () => {
    expect(brandEmail({ subject: "Welcome to Appsmith", html: "<p>Appsmith invite</p>" })).toMatchObject({ tool: "one", subject: "Welcome to Prodtus One", html: "<p>Prodtus One invite</p>" });
    const plain = brandEmail({ subject: "Hello", html: '<p>Twenty-two people <a href="https://example.com/x">x</a></p>' });
    expect(plain.tool).toBeUndefined();
    expect(plain.html).toBe('<p>Twenty-two people <a href="https://example.com/x">x</a></p>');
    expect(detectMailTool({ subject: "Weekly report" })).toBeUndefined();
    expect(brandText("twenty days")).toBe("twenty days");
  });
});
