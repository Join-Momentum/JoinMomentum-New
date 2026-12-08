// Shared form-handling logic for /api/contact and /api/marketplace-enquiry.
// Used by the Vercel functions in this folder and by the dev-server plugin in
// vite.config.ts, so both environments behave identically.
//
// Bot defences, in order:
//   1. Honeypot field      — hidden input; any value = bot. Silently "succeeds".
//   2. Minimum fill time   — form must be open ≥ MIN_FILL_MS. Silently "succeeds".
//   3. ALTCHA proof-of-work — signed challenge solved in the browser.
// Plus: all user input is HTML-escaped, and the auto-reply to the submitter
// contains no user-supplied text, so the form can't be used to relay spam.

import { Resend } from "resend";
import { createChallenge, verifySolution } from "altcha-lib";

export type Env = Record<string, string | undefined>;
export interface FormResult {
  status: number;
  body: Record<string, unknown>;
}

const MIN_FILL_MS = 3_000;
const CHALLENGE_TTL_MS = 10 * 60_000;
const ALTCHA_MAX_NUMBER = 100_000;

const MAX_SHORT = 200;
const MAX_MESSAGE = 5_000;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

const ok: FormResult = { status: 200, body: { ok: true } };
const fail = (status: number, error: string): FormResult => ({ status, body: { error } });

// ── Helpers ───────────────────────────────────────────────────────────────────

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Trimmed string, or "" for anything that isn't a string. Truncated to max. */
function str(value: unknown, max = MAX_SHORT): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

// ── ALTCHA ────────────────────────────────────────────────────────────────────

export async function createAltchaChallenge(env: Env): Promise<FormResult> {
  const hmacKey = env.ALTCHA_HMAC_KEY;
  if (!hmacKey) {
    console.error("[altcha] ALTCHA_HMAC_KEY is not set");
    return fail(500, "Verification not configured");
  }
  const challenge = await createChallenge({
    hmacKey,
    maxNumber: ALTCHA_MAX_NUMBER,
    expires: new Date(Date.now() + CHALLENGE_TTL_MS),
  });
  return { status: 200, body: challenge as unknown as Record<string, unknown> };
}

/**
 * Runs the honeypot, timing and ALTCHA checks.
 * Returns a result to send back immediately, or null if the submission passed.
 */
async function botCheck(body: Record<string, unknown>, env: Env, tag: string): Promise<FormResult | null> {
  // 1. Honeypot — pretend success so the bot doesn't adapt.
  if (str(body._honeypot)) {
    console.warn(`[${tag}] blocked: honeypot filled`);
    return ok;
  }

  // 2. Minimum fill time — also pretend success.
  const startedAt = Number(body._startedAt);
  const elapsed = Date.now() - startedAt;
  if (!Number.isFinite(startedAt) || elapsed < MIN_FILL_MS) {
    console.warn(`[${tag}] blocked: submitted too fast (${elapsed}ms)`);
    return ok;
  }

  // 3. ALTCHA — a real user may hit this (e.g. challenge expired), so say so.
  const hmacKey = env.ALTCHA_HMAC_KEY;
  if (!hmacKey) {
    console.error(`[${tag}] ALTCHA_HMAC_KEY is not set`);
    return fail(500, "Verification not configured");
  }
  const payload = str(body.altcha, 4_000);
  const verified = payload ? await verifySolution(payload, hmacKey, true).catch(() => false) : false;
  if (!verified) {
    console.warn(`[${tag}] blocked: ALTCHA verification failed`);
    return fail(400, "Verification failed");
  }

  return null;
}

// ── Email templates ───────────────────────────────────────────────────────────

/** Rows of [label, value]; values are escaped here. */
function notificationHtml(opts: {
  eyebrow: string;
  title: string;
  rows: [string, string][];
  message: string;
  footer: string;
}): string {
  const rows = opts.rows
    .map(
      ([label, value]) =>
        `<tr>
          <td style="padding:8px 16px 8px 0;font-family:monospace;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#888;white-space:nowrap;vertical-align:top">${escapeHtml(label)}</td>
          <td style="padding:8px 0;font-family:sans-serif;font-size:14px;color:#111;vertical-align:top">${escapeHtml(value || "—")}</td>
        </tr>`
    )
    .join("");

  const messageSection = opts.message
    ? `<div style="margin-top:24px;padding-top:24px;border-top:1px solid #e4e4e4">
        <p style="margin:0 0 8px;font-family:monospace;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#888">Message</p>
        <p style="margin:0;font-family:sans-serif;font-size:14px;color:#111;line-height:1.6;white-space:pre-wrap">${escapeHtml(opts.message)}</p>
      </div>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 16px">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #e4e4e4;max-width:600px;width:100%">
        <tr>
          <td style="background:#0a0a0a;padding:24px 32px">
            <p style="margin:0;font-family:monospace;font-size:11px;text-transform:uppercase;letter-spacing:0.15em;color:#e11414">${opts.eyebrow}</p>
            <p style="margin:6px 0 0;font-family:sans-serif;font-size:20px;font-weight:700;color:#fff">${opts.title}</p>
          </td>
        </tr>
        <tr>
          <td style="padding:32px">
            <table width="100%" cellpadding="0" cellspacing="0">${rows}</table>
            ${messageSection}
          </td>
        </tr>
        <tr>
          <td style="background:#f9f9f9;padding:16px 32px;border-top:1px solid #e4e4e4">
            <p style="margin:0;font-family:monospace;font-size:11px;color:#aaa">${opts.footer} · ${new Date().toUTCString()}</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/**
 * Auto-reply to the submitter. Deliberately contains NO user-supplied text:
 * the recipient address is whatever was typed into the form, so anything the
 * submitter controls here could be used to send spam from our domain.
 */
function autoReplyHtml(opts: { eyebrow: string; paragraph: string; contactEmail: string; footer: string }): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 16px">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #e4e4e4;max-width:600px;width:100%">
        <tr>
          <td style="background:#0a0a0a;padding:24px 32px">
            <p style="margin:0;font-family:monospace;font-size:11px;text-transform:uppercase;letter-spacing:0.15em;color:#e11414">${opts.eyebrow}</p>
            <p style="margin:6px 0 0;font-family:sans-serif;font-size:20px;font-weight:700;color:#fff">Enquiry Received</p>
          </td>
        </tr>
        <tr>
          <td style="padding:32px">
            <p style="margin:0 0 16px;font-family:sans-serif;font-size:15px;color:#111">Hello,</p>
            <p style="margin:0 0 16px;font-family:sans-serif;font-size:14px;color:#444;line-height:1.7">${opts.paragraph}</p>
            <p style="margin:0 0 16px;font-family:sans-serif;font-size:14px;color:#444;line-height:1.7">
              If you need to follow up directly, you can reach us at
              <a href="mailto:${opts.contactEmail}" style="color:#e11414">${opts.contactEmail}</a>.
            </p>
            <p style="margin:0 0 16px;font-family:sans-serif;font-size:13px;color:#888;line-height:1.7">
              If you did not submit an enquiry, you can safely ignore this email.
            </p>
            <p style="margin:24px 0 0;font-family:sans-serif;font-size:14px;color:#111">The Join Momentum Team</p>
          </td>
        </tr>
        <tr>
          <td style="background:#f9f9f9;padding:16px 32px;border-top:1px solid #e4e4e4">
            <p style="margin:0;font-family:monospace;font-size:11px;color:#aaa">${opts.footer}</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

async function sendPair(
  env: Env,
  tag: string,
  team: { to: string; subject: string; html: string; replyTo: string },
  reply: { to: string; subject: string; html: string }
): Promise<FormResult> {
  const { RESEND_API_KEY, RESEND_FROM_EMAIL } = env;
  if (!RESEND_API_KEY) return fail(500, "Resend not configured");
  const from = RESEND_FROM_EMAIL || "onboarding@resend.dev";
  const resend = new Resend(RESEND_API_KEY);

  try {
    await Promise.all([
      resend.emails.send({ from, to: [team.to], subject: team.subject, html: team.html, replyTo: team.replyTo }),
      resend.emails.send({ from, to: [reply.to], subject: reply.subject, html: reply.html }),
    ]);
    return ok;
  } catch (err) {
    console.error(`[${tag}] Resend error:`, err);
    return fail(502, "Failed to send email");
  }
}

// ── /api/contact ──────────────────────────────────────────────────────────────

export async function processContact(rawBody: unknown, env: Env): Promise<FormResult> {
  const tag = "api/contact";
  const body = asRecord(rawBody);

  const blocked = await botCheck(body, env, tag);
  if (blocked) return blocked;

  const d = {
    name: str(body.name),
    organisation: str(body.organisation),
    email: str(body.email),
    role: str(body.role),
    region: str(body.region),
    areaOfInterest: str(body.areaOfInterest),
    message: str(body.message, MAX_MESSAGE),
  };
  if (!d.name || !d.organisation || !d.email || !d.message) return fail(400, "Missing required fields");
  if (!EMAIL_RE.test(d.email)) return fail(400, "Invalid email address");

  return sendPair(
    env,
    tag,
    {
      to: env.RESEND_TO_CONTACT || "hello@joinmomentum.io",
      subject: `Capability Discussion Request — ${d.name} (${d.organisation})`,
      replyTo: d.email,
      html: notificationHtml({
        eyebrow: "Join Momentum",
        title: "New Capability Discussion Request",
        rows: [
          ["Name", d.name],
          ["Organisation", d.organisation],
          ["Email", d.email],
          ["Role", d.role],
          ["Region", d.region],
          ["Area of Interest", d.areaOfInterest],
        ],
        message: d.message,
        footer: "Submitted via joinmomentum.com/contact",
      }),
    },
    {
      to: d.email,
      subject: "Your enquiry to Join Momentum",
      html: autoReplyHtml({
        eyebrow: "Join Momentum",
        paragraph:
          "Thank you for reaching out to Join Momentum. We have received your capability discussion request and a member of our team will respond within <strong>24–48 business hours</strong> through a confidential channel.",
        contactEmail: "hello@joinmomentum.io",
        footer:
          "Please do not reply to this email directly. All communications are handled with appropriate confidentiality.",
      }),
    }
  );
}

// ── /api/marketplace-enquiry ──────────────────────────────────────────────────

const orgTypeLabels: Record<string, string> = {
  organisation: "Organisation",
  agency: "Agency",
  government_department: "Government Department",
  other: "Other",
};

const requestTypeLabels: Record<string, string> = {
  detailed_information_pricing: "Detailed Information & Pricing",
  ask_to_be_contacted: "Ask to Be Contacted",
  request_scoping_call: "Request a Scoping Call",
};

const deliveryLabels: Record<string, string> = {
  online: "Online",
  in_person: "In-person",
  location_specific: "Location-specific",
};

const timingLabels: Record<string, string> = {
  this_quarter: "This quarter",
  next_quarter: "Next quarter",
  exploratory: "Exploratory",
};

export async function processMarketplaceEnquiry(rawBody: unknown, env: Env): Promise<FormResult> {
  const tag = "api/marketplace-enquiry";
  const body = asRecord(rawBody);

  const blocked = await botCheck(body, env, tag);
  if (blocked) return blocked;

  const d = {
    fullName: str(body.fullName),
    organisation: str(body.organisation),
    orgType: str(body.orgType),
    role: str(body.role),
    region: str(body.region),
    requestType: str(body.requestType),
    deliveryPreference: str(body.deliveryPreference),
    participantNumbers: str(body.participantNumbers),
    preferredTiming: str(body.preferredTiming),
    workEmail: str(body.workEmail),
    phone: str(body.phone),
    message: str(body.message, MAX_MESSAGE),
    listing: str(body.listing) || "Join Momentum Marketplace",
  };
  if (!d.fullName || !d.organisation || !d.workEmail || !d.requestType) {
    return fail(400, "Missing required fields");
  }
  if (!EMAIL_RE.test(d.workEmail)) return fail(400, "Invalid email address");

  const reqLabel = requestTypeLabels[d.requestType];
  if (!reqLabel) return fail(400, "Invalid request type");

  return sendPair(
    env,
    tag,
    {
      to: env.RESEND_TO_MARKETPLACE || "sales@joinmomentum.io",
      subject: `Marketplace Enquiry — ${d.fullName} (${d.organisation}) · ${reqLabel}`,
      replyTo: d.workEmail,
      html: notificationHtml({
        eyebrow: "Join Momentum · Marketplace",
        title: "New Marketplace Enquiry",
        rows: [
          ["Full Name", d.fullName],
          ["Organisation", d.organisation],
          ["Organisation Type", orgTypeLabels[d.orgType] ?? d.orgType],
          ["Role", d.role],
          ["Region", d.region],
          ["Work Email", d.workEmail],
          ["Phone", d.phone],
          ["Request Type", reqLabel],
          ["Delivery Preference", deliveryLabels[d.deliveryPreference] ?? d.deliveryPreference],
          ["Indicative Participants", d.participantNumbers],
          ["Preferred Timing", timingLabels[d.preferredTiming] ?? d.preferredTiming],
          ["Listing", d.listing],
        ],
        message: d.message,
        footer: "Submitted via joinmomentum.com",
      }),
    },
    {
      to: d.workEmail,
      subject: "Your enquiry to Join Momentum",
      html: autoReplyHtml({
        eyebrow: "Join Momentum · Marketplace",
        // reqLabel comes from the fixed allowlist above, never from free text.
        paragraph: `Thank you for your marketplace enquiry. We have received your request for <strong>${escapeHtml(reqLabel)}</strong> and a member of the Join Momentum team will respond through a confidential channel.`,
        contactEmail: "sales@joinmomentum.io",
        footer:
          "Enquiries are handled through structured, confidential channels in accordance with our Privacy Policy.",
      }),
    }
  );
}
