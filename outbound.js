/**
 * VoiceCollect – outbound "start collection call"
 * POST /start-collection-call
 *
 * Compliance first: nothing is dialed unless every gate passes.
 * Auth: callers must send header  Authorization: Bearer <TRIGGER_API_TOKEN>
 */
const { Vonage } = require("@vonage/server-sdk");

// ---- Vonage client (JWT auth via Application ID + private key) ----------
function loadPrivateKey() {
  const raw = process.env.VONAGE_PRIVATE_KEY || "";
  if (raw.includes("BEGIN")) return raw.replace(/\\n/g, "\n");
  if (raw) return Buffer.from(raw, "base64").toString("utf8");
  throw new Error("VONAGE_PRIVATE_KEY is not set");
}

const vonage = new Vonage({
  apiKey: process.env.VONAGE_API_KEY,
  apiSecret: process.env.VONAGE_API_SECRET,
  applicationId: process.env.VONAGE_APPLICATION_ID,
  privateKey: loadPrivateKey()
});

const FROM_NUMBER = process.env.VONAGE_FROM_NUMBER || "14632165712";

// ---- Pending outbound calls: uuid -> account (picked up by /webhooks/answer)
const pendingAccounts = new Map();

// ---- Idempotency: stop the same CRM row from dialing twice in 10 minutes
const recentTriggers = new Map();
const DEDUPE_MS = 10 * 60 * 1000;

// ---- Helpers ------------------------------------------------------------
function toE164US(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  if (d.length === 10) return "1" + d;
  if (d.length === 11 && d.startsWith("1")) return d;
  return null;
}

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; }
  catch { return false; }
}

function requireToken(req, res, next) {
  const expected = process.env.TRIGGER_API_TOKEN;
  const got = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!expected || got !== expected) return res.status(401).json({ error: "unauthorized" });
  next();
}

/**
 * Register the route on the existing Express app.
 */
function registerOutbound(app, { complianceGate, log, mask, BASE_URL }) {
  app.post("/start-collection-call", requireToken, async (req, res) => {
    const b = req.body || {};
    const attemptId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    // ---- 1. Validate input ---------------------------------------------
    const to = toE164US(b.phone);
    const errors = [];
    if (!to) errors.push("phone must be a valid 10-digit US number");
    if (!b.accountId) errors.push("accountId is required");
    if (!b.timeZone || !validTimeZone(b.timeZone)) errors.push("timeZone must be an IANA zone like America/Chicago");
    if (b.balance != null && isNaN(Number(b.balance))) errors.push("balance must be a number");
    if (errors.length) {
      log("trigger_rejected", { attemptId, errors });
      return res.status(400).json({ ok: false, attemptId, errors });
    }

    const account = {
      id: String(b.accountId),
      firstName: String(b.firstName || "").slice(0, 40) || "the account holder",
      balance: Number(b.balance || 0),
      creditor: String(b.creditor || "your creditor").slice(0, 80),
      timeZone: b.timeZone,
      phoneLast4: to.slice(-4),
      zip: b.zip ? String(b.zip).slice(0, 5) : null,
      source: b.source || "api"
    };

    // ---- 2. Duplicate protection ---------------------------------------
    const dedupeKey = `${account.id}:${to}`;
    const last = recentTriggers.get(dedupeKey);
    if (last && Date.now() - last < DEDUPE_MS) {
      log("trigger_duplicate", { attemptId, accountId: account.id });
      return res.status(409).json({ ok: false, attemptId, reason: "duplicate_within_10_minutes" });
    }

    // ---- 3. COMPLIANCE GATES -------------------------------------------
    let gate;
    try {
      gate = await complianceGate({ account, channel: "voice", direction: "outbound" });
    } catch (err) {
      gate = { allowed: false, reason: "compliance_check_error" };
    }
    if (!gate.allowed) {
      log("trigger_blocked", { attemptId, accountId: account.id, reason: gate.reason });
      return res.status(200).json({ ok: false, attemptId, blocked: true, reason: gate.reason });
    }

    // ---- 4. Place the call ---------------------------------------------
    try {
      const resp = await vonage.voice.createOutboundCall({
        to: [{ type: "phone", number: to }],
        from: { type: "phone", number: FROM_NUMBER },
        answer_url: [`${BASE_URL}/webhooks/answer`],
        answer_method: "GET",
        event_url: [`${BASE_URL}/webhooks/event`],
        event_method: "POST",
        machine_detection: "hangup",
        ringing_timer: 45,
        length_timer: 900
      });

      pendingAccounts.set(resp.uuid, { ...account, attemptId });
      setTimeout(() => pendingAccounts.delete(resp.uuid), 30 * 60 * 1000);
      recentTriggers.set(dedupeKey, Date.now());

      log("call_placed", {
        attemptId, uuid: resp.uuid, accountId: account.id,
        to: mask(to), source: account.source
      });
      return res.status(202).json({ ok: true, attemptId, callUuid: resp.uuid, status: resp.status });
    } catch (err) {
      const detail = err?.response?.data || err.message;
      log("call_place_error", { attemptId, accountId: account.id, error: detail });
      return res.status(502).json({ ok: false, attemptId, reason: "vonage_error" });
    }
  });
}

module.exports = { registerOutbound, pendingAccounts };
