import { describe, it, expect, vi, beforeEach } from "vitest";
import { createChallenge, solveChallenge } from "altcha-lib";

// Capture outgoing emails instead of sending them.
const sent: { from: string; to: string[]; subject: string; html: string; replyTo?: string }[] = [];
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async (msg: (typeof sent)[number]) => {
        sent.push(msg);
        return { data: { id: "test" }, error: null };
      },
    };
  },
}));

const { processContact, processMarketplaceEnquiry, createAltchaChallenge, escapeHtml } = await import(
  "../../api/_forms"
);

const env = { ALTCHA_HMAC_KEY: "test-hmac-key", RESEND_API_KEY: "re_test" };

async function solvedPayload(hmacKey = env.ALTCHA_HMAC_KEY) {
  const challenge = await createChallenge({ hmacKey, maxNumber: 1000, expires: new Date(Date.now() + 60_000) });
  const solution = await solveChallenge(challenge.challenge, challenge.salt, challenge.algorithm, 1000).promise;
  return btoa(
    JSON.stringify({
      algorithm: challenge.algorithm,
      challenge: challenge.challenge,
      number: solution!.number,
      salt: challenge.salt,
      signature: challenge.signature,
    })
  );
}

const spam = '<a href="https://spam.example">WIN $$$</a>';
const validContact = async () => ({
  name: spam,
  organisation: "Acme",
  email: "victim@example.com",
  message: "Hello there, this is a message.",
  altcha: await solvedPayload(),
  _startedAt: Date.now() - 10_000,
});

beforeEach(() => {
  sent.length = 0;
});

describe("escapeHtml", () => {
  it("escapes markup", () => {
    expect(escapeHtml(`<b>"x" & 'y'</b>`)).toBe("&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;");
  });
});

describe("createAltchaChallenge", () => {
  it("issues a challenge", async () => {
    const r = await createAltchaChallenge(env);
    expect(r.status).toBe(200);
    expect(r.body).toHaveProperty("signature");
  });
  it("fails closed without a key", async () => {
    expect((await createAltchaChallenge({})).status).toBe(500);
  });
});

describe("processContact", () => {
  it("sends both emails for a valid submission", async () => {
    const r = await processContact(await validContact(), env);
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(sent).toHaveLength(2);
  });

  it("escapes user input in the team notification", async () => {
    await processContact(await validContact(), env);
    const team = sent.find((m) => m.to[0] !== "victim@example.com")!;
    expect(team.html).not.toContain(spam);
    expect(team.html).toContain("&lt;a href=");
  });

  it("puts no user input in the auto-reply", async () => {
    await processContact(await validContact(), env);
    const reply = sent.find((m) => m.to[0] === "victim@example.com")!;
    expect(reply.html).not.toContain("spam.example");
    expect(reply.html).not.toContain("Acme");
    expect(reply.subject).toBe("Your enquiry to Join Momentum");
  });

  it("silently drops honeypot submissions", async () => {
    const r = await processContact({ ...(await validContact()), _honeypot: "x" }, env);
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it("silently drops submissions made too quickly", async () => {
    const r = await processContact({ ...(await validContact()), _startedAt: Date.now() - 500 }, env);
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it("silently drops submissions with no timestamp", async () => {
    const { _startedAt, ...body } = await validContact();
    const r = await processContact(body, env);
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it("rejects a missing ALTCHA payload", async () => {
    const r = await processContact({ ...(await validContact()), altcha: undefined }, env);
    expect(r.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("rejects an ALTCHA payload signed with another key", async () => {
    const r = await processContact({ ...(await validContact()), altcha: await solvedPayload("other-key") }, env);
    expect(r.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("rejects an invalid email address", async () => {
    const r = await processContact({ ...(await validContact()), email: "not-an-email" }, env);
    expect(r.status).toBe(400);
  });
});

describe("processMarketplaceEnquiry", () => {
  const validEnquiry = async () => ({
    fullName: spam,
    organisation: "Acme",
    workEmail: "victim@example.com",
    requestType: "ask_to_be_contacted",
    listing: spam,
    altcha: await solvedPayload(),
    _startedAt: Date.now() - 10_000,
  });

  it("sends an auto-reply without user input", async () => {
    const r = await processMarketplaceEnquiry(await validEnquiry(), env);
    expect(r.status).toBe(200);
    const reply = sent.find((m) => m.to[0] === "victim@example.com")!;
    expect(reply.html).not.toContain("spam.example");
    expect(reply.subject).not.toContain("spam.example");
    expect(reply.html).toContain("Ask to Be Contacted");
  });

  it("rejects an unknown request type", async () => {
    const r = await processMarketplaceEnquiry({ ...(await validEnquiry()), requestType: spam }, env);
    expect(r.status).toBe(400);
    expect(sent).toHaveLength(0);
  });
});
