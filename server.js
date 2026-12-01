/**
 * VoiceCollect – Vonage Voice webhook server (v2: multi-turn + compliance)
 * -------------------------------------------------------------------------
 * Vonage Application: VoiceCollect (2ab73f54-7b9c-49c6-a52e-2cc062c36025)
 * Number:             +1 463-216-5712
 *
 * Vonage settings:
 *   Answer URL: https://voicecollect-webhook.onrender.com/webhooks/answer
 *   Event URL:  https://voicecollect-webhook.onrender.com/webhooks/event
 *
 * Required env var on Render:
 *   BASE_URL = https://voicecollect-webhook.onrender.com
 */

const SUMMARY_WEBHOOK = "https://grok.com/webhook/automation/e126029e-d068-4562-9900-49df1dd3d6c1";

async function sendCallSummary(state, extra = {}) {
  if (!state) return;
  try {
    const payload = {
      callId: state.uuid,
      outcome: state.outcome || "completed",
      verified: state.verified || false,
      miniMirandaGiven: state.miniMirandaGiven || false,
      flags: state.flags || {},
      callback: state.callback || null,
      accountId: state.account?.id || null,
      balance: state.account?.balance || null,
      creditor: state.account?.creditor || null,
      startedAt: state.startedAt,
      endedAt: new Date().toISOString(),
      transcriptSummary: (state.turns || []).slice(-8).map(t => `${t.role}: ${t.text}`).join(" | "),
      ...extra
    };

    await fetch(SUMMARY_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    log("summary_posted", { callId: state.uuid, outcome: payload.outcome });
  } catch (err) {
    log("summary_error", { error: err.message });
  }
}

const express = require("express");
const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const { registerOutbound, pendingAccounts } = require("./outbound");

const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || "https://voicecollect-webhook.onrender.com").replace(/\/$/, "");
const COMPANY = process.env.COMPANY_NAME || "VoiceCollect";
const OUR_NUMBER = "14632165712";
const CALLBACK_SPOKEN = "4 6 3, 2 1 6, 5 7 1 2";
const MAX_VERIFY_ATTEMPTS = 2;
const MAX_TURNS = 12;

const calls = new Map();

function log(type, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), type, ...data }));
}
function mask(num) {
  const s = String(num || "");
  return s.length > 4 ? "*".repeat(s.length - 4) + s.slice(-4) : s;
}

async function findAccountByPhone(phone) {
  return {
    id: "TEST-ACCOUNT-1",
    firstName: "Test",
    phoneLast4: String(phone || "").slice(-4),
    zip: "46204",
    timeZone: "America/Indiana/Indianapolis",
    balance: 250.0,
    creditor: "Example Creditor LLC"
  };
}

function isWithinCallingWindow(timeZone) {
  try {
    const hour = Number(
      new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone })
        .format(new Date())
    ) % 24;
    return hour >= 8 && hour < 21;
  } catch {
    return true;
  }
}

async function complianceGate({ account, channel, direction }) {
  if (direction === "inbound") return { allowed: true, reason: null };
  if (!isWithinCallingWindow(account?.timeZone || "America/New_York"))
    return { allowed: false, reason: "outside_8am_9pm" };
  return { allowed: true, reason: null };
}

function miniMiranda() {
  return `This is ${COMPANY}. This communication is from a debt collector. This is an attempt to collect a debt, and any information obtained will be used for that purpose.`;
}

const has = (re, t) => re.test(String(t || "").toLowerCase());
const isOptOut = (t) => has(/\b(stop|don't call|do not call|remove me|opt out|unsubscribe|leave me alone)\b/, t);
const isDispute = (t) => has(/\b(dispute|not my debt|don't owe|never owed|this isn't mine|fraud)\b/, t);
const isYes = (t) => has(/\b(yes|yeah|yep|speaking|this is me|that's me|correct)\b/, t);
const isNo = (t) => has(/\b(no|nope|wrong number|not here)\b/, t);
const isLawyer = (t) => has(/\b(attorney|lawyer|represented)\b/, t);
const digits = (t) => String(t || "").replace(/\D/g, "");

const talk = (text) => ({ action: "talk", text, language: "en-US" });

function listen(uuid, { maxDuration = 20 } = {}) {
  return {
    action: "input",
    type: ["speech", "dtmf"],
    eventUrl: [`${BASE_URL}/webhooks/input`],
    speech: { uuid: [uuid], language: "en-US", endOnSilence: 1.5, maxDuration },
    dtmf: { maxDigits: 5, timeOut: 6, submitOnHash: true }
  };
}

function endCall(state, text, outcome) {
  state.stage = "ended";
  state.outcome = state.outcome || outcome;
  return [talk(text)];
}

async function aiAgentReply({ transcript, state }) {
  const a = state.account;
  const t = String(transcript || "").toLowerCase();

  state.offered = state.offered || {};
  state.callback = state.callback || {};

  if (/(how much|balance|owe|amount)/.test(t) && !state.offered.balance) {
    state.offered.balance = true;
    return {
      intent: "balance",
      reply: `Your current balance with ${a.creditor} is ${a.balance.toFixed(2)} dollars. Would you like payment options?`
    };
  }

  if (/(option|plan|installment|payment plan|pay)/.test(t) && !state.offered.options) {
    state.offered.options = true;
    return {
      intent: "payment_options",
      reply: "You can pay the full balance today, or set up a 3-month payment plan. Which would you prefer?"
    };
  }

  if (/(full|pay in full|all of it|pay it all)/.test(t)) {
    state.outcome = "promise_to_pay";
    return {
      intent: "promise_to_pay",
      reply: "Great, paying in full. I'll note that and we'll send a secure payment link. Anything else I can help with?"
    };
  }

  if (/(monthly|plan|installment|payment plan|3 month|three month)/.test(t) && state.offered.options && !state.offered.monthlyAmount) {
    state.offered.monthlyAmount = true;
    const monthly = Math.ceil(a.balance / 3);
    return {
      intent: "monthly_amount",
      reply: `A 3-month plan would be about ${monthly} dollars per month. Would you like to set that up?`
    };
  }

  if (/(yes|set it up|that works|okay|sure)/.test(t) && state.offered.monthlyAmount) {
    state.outcome = "promise_to_pay";
    return {
      intent: "promise_to_pay",
      reply: "Perfect. I've noted a 3-month payment plan. We'll send the payment details shortly. Anything else I can help with?"
    };
  }

  // --- Callback flow ---
  if (/(call me back|later|busy|not a good time|callback)/.test(t) && !state.callback.askedPhone) {
    state.callback.askedPhone = true;
    state.outcome = "callback_requested";
    return {
      intent: "callback",
      reply: "Sure, I can have someone call you back. What is the best phone number to reach you?"
    };
  }

  if (state.callback.askedPhone && !state.callback.phone && /\d{7,}/.test(t.replace(/\D/g, ""))) {
    state.callback.phone = t.replace(/\D/g, "").slice(-10);
    return {
      intent: "callback",
      reply: `Got it, ${state.callback.phone}. What day and time works best for the callback?`
    };
  }

  if (state.callback.phone && !state.callback.time) {
    state.callback.time = transcript;
    return {
      intent: "callback",
      reply: `Perfect. We'll call ${state.callback.phone} around ${transcript}. Anything else I can help with?`
    };
  }

  if (/(bye|that's all|nothing else|no thanks|goodbye|done)/.test(t)) {
    return {
      intent: "end",
      reply: "Thank you for your time today."
    };
  }

  return {
    intent: "continue",
    reply: "I can share your balance, set up a 3-month payment plan, or schedule a callback. What would you like to do?"
  };
}
app.get("/", (req, res) => res.send("VoiceCollect webhook v2 is running"));

app.all("/webhooks/answer", async (req, res) => {
  const p = { ...req.query, ...req.body };
  const uuid = p.uuid;
  const direction = String(p.to || "").endsWith(OUR_NUMBER.slice(-10)) ? "inbound" : "outbound";
  const consumerPhone = direction === "inbound" ? p.from : p.to;

  log("call_answer", { uuid, direction, consumer: mask(consumerPhone) });

  try {
    const account = pendingAccounts.get(uuid) || await findAccountByPhone(consumerPhone);
    const gate = await complianceGate({ account, channel: "voice", direction });

    if (!gate.allowed) {
      log("compliance_block", { uuid, reason: gate.reason });
      return res.json([talk("Sorry, we can't take this call right now. Goodbye.")]);
    }

    const state = {
      uuid, from: p.from, to: p.to, direction, account,
      stage: "confirm_party", verifyAttempts: 0, verified: false,
      miniMirandaGiven: false, turns: [], outcome: null,
      flags: { optOut: false, dispute: false, thirdParty: false },
      startedAt: new Date().toISOString()
    };
    calls.set(uuid, state);

    const greeting =
      direction === "inbound"
        ? `Thank you for calling ${COMPANY}. This call may be recorded. Are you calling about your own account? Please say yes or no.`
        : `Hello, this is the ${COMPANY} automated assistant. This call may be recorded. I'm trying to reach ${account?.firstName || "the account holder"}. Is this ${account?.firstName || "them"}? Please say yes or no.`;

    state.turns.push({ role: "agent", text: greeting, ts: Date.now() });
    return res.json([talk(greeting), listen(uuid, { maxDuration: 8 })]);
  } catch (err) {
    log("answer_error", { uuid, error: err.message });
    return res.json([talk("Sorry, we're having technical difficulties. Please call back later. Goodbye.")]);
  }
});

app.post("/webhooks/input", async (req, res) => {
  const uuid = req.body.uuid;
  const state = calls.get(uuid);
  const transcript = req.body.speech?.results?.[0]?.text || req.body.dtmf?.digits || "";

  if (!state) return res.json([talk("Sorry, something went wrong. Please call us back. Goodbye.")]);

  state.turns.push({ role: "caller", text: transcript, ts: Date.now() });
  log("call_input", { uuid, stage: state.stage, transcript });

  const reply = (ncco) => {
    const said = ncco.filter((x) => x.action === "talk").map((x) => x.text).join(" ");
    if (said) state.turns.push({ role: "agent", text: said, ts: Date.now() });
    return res.json(ncco);
  };

  if (isOptOut(transcript)) {
    state.flags.optOut = true;
    log("opt_out", { uuid });
    return reply(endCall(state, "Understood. We'll stop calling this number. Goodbye.", "opt_out"));
  }

  if (isLawyer(transcript)) {
    log("attorney_represented", { uuid });
    return reply(endCall(state, "Thank you. Please have your attorney contact us. Goodbye.", "attorney_represented"));
  }

  if (state.stage === "confirm_party") {
    if (isYes(transcript)) {
      state.stage = "verify";
      return reply([
        talk("Thanks. To protect your privacy, please say or enter the last four digits of the phone number on your account."),
        listen(uuid, { maxDuration: 10 })
      ]);
    }
    if (isNo(transcript)) {
      state.flags.thirdParty = true;
      return reply(endCall(state, `Thank you. Please ask them to call ${COMPANY} at ${CALLBACK_SPOKEN}. Goodbye.`, "third_party"));
    }
    return reply([talk("Sorry, I didn't catch that. Please say yes or no."), listen(uuid, { maxDuration: 8 })]);
  }

  if (state.stage === "verify") {
    const d = digits(transcript);
    const ok = (d.length >= 4 && d.slice(-4) === state.account.phoneLast4) || (d.length === 5 && d === state.account.zip);

    if (!ok) {
      state.verifyAttempts += 1;
      if (state.verifyAttempts >= MAX_VERIFY_ATTEMPTS) {
        return reply(endCall(state, `I'm sorry, I wasn't able to verify the account. Please call us at ${CALLBACK_SPOKEN}. Goodbye.`, "verify_failed"));
      }
      return reply([talk("That didn't match. Please try again, or say your 5 digit ZIP code instead."), listen(uuid, { maxDuration: 10 })]);
    }

    state.verified = true;
    state.stage = "conversation";
    state.miniMirandaGiven = true;
    log("verified_and_disclosed", { uuid });

    return reply([
      talk(`Thank you, ${state.account.firstName}.`),
      talk(miniMiranda()),
      talk(`I'm calling about your account with ${state.account.creditor}. I can tell you your balance, go over payment options, or set up a plan. How can I help?`),
      listen(uuid)
    ]);
  }

  if (state.stage === "conversation") {
    if (isDispute(transcript)) {
      state.flags.dispute = true;
      log("dispute", { uuid });
      return reply(endCall(state, "Thank you for telling us. I've noted your dispute. We'll pause collection and mail you written verification of the debt. Goodbye.", "dispute"));
    }

    if (state.turns.length > MAX_TURNS * 2) {
      return reply(endCall(state, `Thanks for your time. If you have more questions, call us at ${CALLBACK_SPOKEN}. Goodbye.`, "max_turns"));
    }

    const { reply: text, intent } = await aiAgentReply({ transcript, state });
    log("agent_reply", { uuid, intent, text });

    if (intent === "end") return reply(endCall(state, `${text} Goodbye.`, state.outcome || "completed"));
    return reply([talk(text), listen(uuid)]);
  }

  return reply(endCall(state, "Thank you. Goodbye.", "ended"));
});

app.all("/webhooks/event", async (req, res) => {
  const e = { ...req.query, ...req.body };
  log("call_event", {
    uuid: e.uuid, status: e.status, direction: e.direction,
    from: mask(e.from), to: mask(e.to), duration: e.duration
  });
  res.sendStatus(200);

  if (["completed", "failed", "rejected", "busy", "timeout", "unanswered", "cancelled"].includes(e.status)) {
    const state = calls.get(e.uuid);
    if (state) {
      state.outcome = state.outcome || e.status;

      // Only email on callbacks or payment promises
      const shouldEmail = 
        state.outcome === "callback_requested" || 
        state.outcome === "promise_to_pay" ||
        (state.callback && state.callback.phone);

      if (shouldEmail) {
        await sendCallSummary(state, { durationSec: Number(e.duration || 0), finalStatus: e.status });
      }

      calls.delete(e.uuid);
    }
  }
});
registerOutbound(app, { complianceGate, log, mask, BASE_URL });


app.listen(PORT, () => log("server_started", { port: PORT, baseUrl: BASE_URL }));
