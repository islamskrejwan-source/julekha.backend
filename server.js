import express from "express";
import cors from "cors";
import { GoogleGenAI } from "@google/genai";

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const CARTESIA_API_KEY = process.env.CARTESIA_API_KEY;
const CARTESIA_VOICE_ID = process.env.CARTESIA_VOICE_ID || "";
const CARTESIA_MODEL_ID = process.env.CARTESIA_MODEL_ID || "sonic-2";
const CARTESIA_VERSION = process.env.CARTESIA_VERSION || "2025-04-16";

// Gemini SDK client (API key Environment থেকেই পড়বে)
const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    hasGeminiKey: Boolean(GEMINI_API_KEY),
    hasCartesiaKey: Boolean(CARTESIA_API_KEY),
    hasVoiceId: Boolean(CARTESIA_VOICE_ID)
  });
});

async function generateJulekhaReply(message, history = []) {
  if (!ai) {
    throw new Error("GEMINI_API_KEY is missing in environment variables");
  }

  const contents = [];
  if (Array.isArray(history)) {
    for (const item of history.slice(-8)) {
      if (!item?.text) continue;
      contents.push({
        role: item.role === "model" ? "model" : "user",
        parts: [{ text: String(item.text).slice(0, 1500) }]
      });
    }
  }
  contents.push({
    role: "user",
    parts: [{ text: String(message).slice(0, 2000) }]
  });

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents,
    config: {
      systemInstruction:
        "তুমি জুলেখা, একটি বন্ধুসুলভ ও পরিষ্কার বাংলা সহকারী। উত্তর সংক্ষিপ্ত ও স্বাভাবিক রাখো।"
    }
  });

  return (
    response?.text?.trim() || "দুঃখিত, এই মুহূর্তে উত্তর তৈরি করতে পারলাম না।"
  );
}

async function synthesizeCartesiaBase64(text) {
  if (!CARTESIA_API_KEY || !CARTESIA_VOICE_ID || !text) return null;

  const cleanText = String(text)
    .replace(/[*_`#>-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 800);

  if (!cleanText) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch("https://api.cartesia.ai/tts/bytes", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "X-API-Key": CARTESIA_API_KEY,
        "Cartesia-Version": CARTESIA_VERSION,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model_id: CARTESIA_MODEL_ID,
        transcript: cleanText,
        voice: { mode: "id", id: CARTESIA_VOICE_ID },
        output_format: { container: "mp3", sample_rate: 44100, bit_rate: 128000 },
        language: "bn"
      })
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      console.warn("Cartesia TTS failed:", res.status, errBody.slice(0, 200));
      return null;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 ? buf.toString("base64").replace(/[\r\n]/g, "") : null;
  } catch (err) {
    console.warn("Cartesia TTS error:", err?.message || err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

app.post("/api/julekha/chat", async (req, res) => {
  try {
    const message = String(req.body?.message || "").trim();
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    if (!message) return res.status(400).json({ error: "message is required" });

    const reply = await generateJulekhaReply(message, history);
    const audioBase64 = await synthesizeCartesiaBase64(reply);

    return res.json({
      reply,
      audioBase64,
      audioMimeType: audioBase64 ? "audio/mpeg" : null,
      audioSource: audioBase64 ? "cartesia" : "fallback_tts"
    });
  } catch (err) {
    console.error("Chat error:", err?.message || err);
    return res.status(500).json({
      error: "Failed to generate reply",
      reply: "সার্ভারে সাময়িক সমস্যা হয়েছে, একটু পরে আবার চেষ্টা করুন।",
      audioBase64: null
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
