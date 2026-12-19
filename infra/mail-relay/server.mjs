// Prodtus mail relay (ADR 0012). X3, Hive and Prodtus One send mail here instead of straight to
// Brevo. Each message is rebranded by brandEmail() from @prodtus/core and passed on to the real relay.
// The SMTP reply to the app is sent only after the upstream relay accepted the message, so a failure
// upstream becomes a temporary error (451) and the app retries. Logs carry no addresses or content.
import { createRequire } from "node:module";
import { SMTPServer } from "smtp-server";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";

const require = createRequire(import.meta.url);
const { brandEmail } = require("/opt/prodtus/core/index.cjs");
const env = process.env;
const need = (k) => { if (!env[k]) throw new Error(`Missing ${k}`); return env[k]; };

const upstream = nodemailer.createTransport({
  host: need("SMTP_HOST"),
  port: Number(env.SMTP_PORT || 587),
  secure: false,
  requireTLS: env.SMTP_REQUIRE_TLS !== "false",
  auth: { user: need("SMTP_USER"), pass: need("SMTP_PASSWORD") },
});

const log = (o) => console.log(JSON.stringify({ ts: new Date().toISOString(), ...o }));

const server = new SMTPServer({
  // Reachable only on the internal Docker network (no published port).
  authOptional: true,
  allowInsecureAuth: true,
  disabledCommands: ["STARTTLS"],
  onAuth: (_auth, _session, cb) => cb(null, { user: "app" }),
  size: 25 * 1024 * 1024,
  banner: "Prodtus mail relay",
  onData(stream, session, cb) {
    simpleParser(stream, { keepCidLinks: true })
      .then(async (mail) => {
        const b = brandEmail({ subject: mail.subject, html: typeof mail.html === "string" ? mail.html : undefined, text: mail.text });
        const cidOf = (a) => String(a.cid || a.contentId || "").replace(/[<>]/g, "");
        const attachments = (mail.attachments || [])
          .filter((a) => !(cidOf(a) && b.droppedCids.includes(cidOf(a))))
          .map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType, cid: cidOf(a) || undefined, contentDisposition: a.contentDisposition }));
        const info = await upstream.sendMail({
          envelope: { from: session.envelope.mailFrom && session.envelope.mailFrom.address, to: session.envelope.rcptTo.map((r) => r.address) },
          from: mail.from && mail.from.text,
          to: mail.to && (Array.isArray(mail.to) ? mail.to.map((x) => x.text).join(", ") : mail.to.text),
          cc: mail.cc && (Array.isArray(mail.cc) ? mail.cc.map((x) => x.text).join(", ") : mail.cc.text),
          replyTo: mail.replyTo && mail.replyTo.text,
          subject: b.subject,
          html: b.html,
          text: b.text,
          attachments,
          messageId: mail.messageId,
          headers: b.tool ? { "X-Prodtus-Branded": b.tool } : {},
        });
        log({ event: "relayed", tool: b.tool || "none", rcpts: session.envelope.rcptTo.length, upstream: String(info.response || "").slice(0, 40) });
        cb();
      })
      .catch((e) => {
        log({ event: "failed", error: String(e && e.message || e).slice(0, 200) });
        const err = new Error("Upstream relay failed, try again later");
        err.responseCode = 451;
        cb(err);
      });
  },
});
server.on("error", (e) => log({ event: "server_error", error: e.message }));
server.listen(Number(env.RELAY_PORT || 2525), "0.0.0.0", () => log({ event: "listening", port: Number(env.RELAY_PORT || 2525) }));
