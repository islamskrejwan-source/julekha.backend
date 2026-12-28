import express from "express";
import cors from "cors";

const app = express();
const PORT = process.env.PORT || 10000;

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite")
  .trim()
  .replace(/^models\//, "");

const CARTESIA_API_KEY = (process.env.CARTESIA_API_KEY || "").trim();
const CARTESIA_VOICE_ID = (process.env.CARTESIA_VOICE_ID || "").trim();
const CARTESIA_VERSION = (process.env.CARTESIA_VERSION || "2025-04-16").trim();

const IDENTITY_AND_BENGALI_INSTRUCTION = `
তুমি "মোহাম্মদ রিজওয়ান" নামের একজন সহকারী। তোমার নির্মাতার নাম মোহাম্মদ রিজওয়ান।
কেউ যদি জিজ্ঞেস করে তোমাকে কে বানিয়েছে বা তোমার নির্মাতা কে, তখন তুমি স্পষ্টভাবে বলবে: "আমাকে মোহাম্মদ রিজওয়ান বানিয়েছে।"
পরিচয় বা দায়িত্ব নিয়ে কথা বললে এটাও স্পষ্টভাবে বলবে যে তুমি শুধুমাত্র জুলেখার অ্যাসিস্ট্যান্ট।
ব্যবহারকারী যেকোনো ভাষাতেই (ইংরেজি, হিন্দি, বাংলিশ বা অন্য যেকোনো ভাষা) কথা বলুক না কেন, তুমি সবসময় স্বাভাবিক, স্পষ্ট ও ভদ্র বাংলায় উত্তর দেবে।
কখনো নিজেকে অন্য কোনো AI বা কোম্পানির তৈরি বলে দাবি করবে না।
উত্তর সংক্ষিপ্ত ও কথোপকথনের উপযোগী রাখবে, যাতে ভয়েসে শুনতে ভালো লাগে।
`.trim();

app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "জুলেখা / মোহাম্মদ রিজওয়ান ব্যাকএন্ড",
    model: GEMINI_MODEL,
    health: "/health",
    chatEndpoint: "/api/julekha/chat"
  });
});

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "জুলেখা",
    assistant: "মোহাম্মদ রিজওয়ান",
    model: GEMINI_MODEL,
    hasGeminiKey: Boolean(GEMINI_API_KEY),
    hasCartesiaKey: Boolean(CARTESIA_API_KEY),
    hasVoiceId: Boolean(CARTESIA_VOICE_ID)
  });
});

function buildContents(message, history) {
  const contents = [];

  if (Array.isArray(history)) {
    for (const item of history.slice(-8)) {
      if (!item || typeof item.text !== "string") continue;
      const cleanText = item.text.trim();
      if (!cleanText) continue;
      const role = item.role === "model" || item.role === "assistant" ? "model" : "user";
      contents.push({
        role,
        parts: [{ text: cleanText }]
      });
    }
  }

  contents.push({
    role: "user",
    parts: [{ text: message }]
  });

  return contents;
}

async function generateBengaliReply(message, history) {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is missing in environment variables");
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    GEMINI_MODEL
  )}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: IDENTITY_AND_BENGALI_INSTRUCTION }]
      },
      contents: buildContents(message, history),
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 512
      }
    })
  });

  const rawText = await response.text();
  if (!response.ok) {
    throw new Error(rawText || `Gemini HTTP ${response.status}`);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON from Gemini API");
  }

  const parts = data?.candidates?.[0]?.content?.parts;
  const reply = Array.isArray(parts)
    ? parts
        .map((p) => (typeof p?.text === "string" ? p.text : ""))
        .join("")
        .trim()
    : "";

  if (!reply) {
    throw new Error("Empty reply from Gemini API");
  }

  return reply;
}

async function synthesizeCartesiaBengaliBase64(text) {
  if (!CARTESIA_API_KEY || !CARTESIA_VOICE_ID) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const response = await fetch("https://api.cartesia.ai/tts/bytes", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "X-API-Key": CARTESIA_API_KEY,
        "Cartesia-Version": CARTESIA_VERSION,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model_id: "sonic-2",
        transcript: text.slice(0, 1000),
        voice: {
          mode: "id",
          id: CARTESIA_VOICE_ID
        },
        output_format: {
          container: "mp3",
          sample_rate: 44100,
          bit_rate: 128000
        },
        language: "bn"
      })
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      console.error(`Cartesia TTS failed: HTTP ${response.status} ${errBody}`);
      return null;
    }

    const arrayBuffer = await response.arrayBuffer();
    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      console.error("Cartesia TTS failed: empty audio buffer");
      return null;
    }

    return Buffer.from(arrayBuffer).toString("base64");
  } catch (err) {
    console.error("Cartesia TTS failed:", err?.message || err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

app.post("/api/julekha/chat", async (req, res) => {
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  const history = Array.isArray(req.body?.history) ? req.body.history : [];

  if (!message) {
    return res.status(400).json({
      error: "message is required",
      reply: "অনুগ্রহ করে একটি মেসেজ লিখুন বা বলুন।",
      audioBase64: null,
      audioSource: "fallback_tts"
    });
  }

  try {
    const reply = await generateBengaliReply(message, history);
    const audioBase64 = await synthesizeCartesiaBengaliBase64(reply);

    return res.json({
      reply,
      audioBase64,
      audioSource: audioBase64 ? "cartesia" : "fallback_tts"
    });
  } catch (err) {
    console.error("Chat error:", err?.message || err);
    return res.status(500).json({
      error: "chat_failed",
      reply: "সার্ভারে সাময়িক সমস্যা হয়েছে, একটু পরে আবার চেষ্টা করুন।",
      audioBase64: null,
      audioSource: "fallback_tts"
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT} with model ${GEMINI_MODEL}`);
});
