const express = require("express");
const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health check
app.get("/", (req, res) => {
  res.send("VoiceCollect webhook is running");
});

// ============================================
// COMPLIANCE PLACEHOLDERS
// (later these will call the Compliance Rules Engine)
// ============================================
function isWithinCallingWindow() {
  // TODO: check debtor local time 8am-9pm
  return true;
}

function hasExceededFrequency(fromNumber) {
  // TODO: enforce 7-in-7 and other Reg F limits
  return false;
}

function isOptedOut(fromNumber) {
  // TODO: check opt-out list
  return false;
}

// ============================================
// ANSWER WEBHOOK
// ============================================
app.all("/webhooks/answer", (req, res) => {
  const from = req.query.from || req.body.from || "unknown";
  const to = req.query.to || req.body.to || "unknown";
  console.log(`[ANSWER] from=${from} to=${to}`);

  // Compliance gates
  if (isOptedOut(from)) {
    return res.json([
      { action: "talk", text: "You have previously requested that we stop calling this number. Goodbye.", language: "en-US" }
    ]);
  }

  if (!isWithinCallingWindow()) {
    return res.json([
      { action: "talk", text: "We are unable to complete this call at this time. Please try again during normal business hours. Goodbye.", language: "en-US" }
    ]);
  }

  if (hasExceededFrequency(from)) {
    return res.json([
      { action: "talk", text: "We have reached our contact limit for this period. Goodbye.", language: "en-US" }
    ]);
  }

  // Identity confirmation + mini-Miranda style disclosure on first contact
  // (AI agent will replace this static flow later)
  const ncco = [
    {
      action: "talk",
      text: "Hello. This is VoiceCollect calling regarding an important business matter. Please confirm if you are the person we are trying to reach.",
      language: "en-US",
      bargeIn: true
    },
    {
      action: "input",
      type: ["speech"],
      speech: {
        uuid: [req.query.uuid || ""],
        endOnSilence: 2
      },
      eventUrl: [`${req.protocol}://${req.get("host")}/webhooks/input`]
    }
  ];

  // TODO: Replace the static talk + input above with a call to your AI agent
  // Example future flow:
  // const aiResponse = await callAIAgent({ from, to, conversationHistory });
  // return res.json(aiResponse.ncco);

  res.json(ncco);
});

// ============================================
// EVENT WEBHOOK
// ============================================
app.all("/webhooks/event", (req, res) => {
  console.log("[EVENT]", JSON.stringify(req.body, null, 2));
  // TODO: log to CRM (Monday / Zoho / Salesforce) and Compliance Rules Engine
  res.sendStatus(200);
});

// Placeholder for speech input results (AI agent will use this)
app.all("/webhooks/input", (req, res) => {
  console.log("[INPUT]", JSON.stringify(req.body, null, 2));
  // TODO: send speech result to AI agent and return next NCCO
  res.json([
    {
      action: "talk",
      text: "Thank you. An agent will follow up shortly. Goodbye.",
      language: "en-US"
    }
  ]);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`VoiceCollect webhook listening on port ${PORT}`);
});
