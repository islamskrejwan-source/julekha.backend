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
ব্যবহারকারী যেকোনো ভাষাতেই কথা বলুক না কেন, তুমি সবসময় স্বাভাবিক, স্পষ্ট ও ভদ্র বাংলায় উত্তর দেবে।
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
    streamEndpoint: "/api/julekha/chat/stream",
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
      contents.push({ role, parts: [{ text: cleanText }] });
    }
  }
  contents.push({ role: "user", parts: [{ text: message }] });
  return contents;
}

async function synthesizeCartesiaChunk(text) {
  const clean = (text || "").trim();
  if (!clean || !CARTESIA_API_KEY || !CARTESIA_VOICE_ID) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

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
        transcript: clean.slice(0, 600),
        voice: { mode: "id", id: CARTESIA_VOICE_ID },
        output_format: { container: "mp3", sample_rate: 44100, bit_rate: 128000 },
        language: "bn"
      })
    });

    if (!response.ok) return null;
    const buf = await response.arrayBuffer();
    if (!buf || buf.byteLength === 0) return null;
    return Buffer.from(buf).toString("base64");
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function extractSpeakableChunks(buffer) {
  const chunks = [];
  // বাংলা ও ইংরেজি বাক্য শেষের চিহ্ন (।, ., !, ?, \n) অনুযায়ী আলাদা করা
  const regex = /([^।.!?\n]+[।.!?\n]+)/g;
  let match;
  let lastIndex = 0;

  while ((match = regex.exec(buffer)) !== null) {
    const piece = match[1].trim();
    if (piece.length >= 2) chunks.push(piece);
    lastIndex = regex.lastIndex;
  }

  const remainder = buffer.slice(lastIndex);
  return { chunks, remainder };
}

function sendSse(res, eventName, payload) {
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

app.post("/api/julekha/chat/stream", async (req, res) => {
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  const history = Array.isArray(req.body?.history) ? req.body.history : [];

  if (!message) {
    return res.status(400).json({ error: "message is required" });
  }
  if (!GEMINI_API_KEY) {
    return res.status(500).json({ error: "GEMINI_API_KEY missing" });
  }

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    GEMINI_MODEL
  )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(GEMINI_API_KEY)}`;

  let fullReply = "";
  let pendingBuffer = "";
  let audioChain = Promise.resolve();

  const enqueueAudio = (textChunk) => {
    audioChain = audioChain.then(async () => {
      const audioBase64 = await synthesizeCartesiaChunk(textChunk);
      sendSse(res, "audio", {
        text: textChunk,
        audioBase64,
        audioSource: audioBase64 ? "cartesia" : "fallback_tts"
      });
    });
  };

  try {
    const geminiRes = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: IDENTITY_AND_BENGALI_INSTRUCTION }] },
        contents: buildContents(message, history),
        generationConfig: { temperature: 0.7, maxOutputTokens: 512 }
      })
    });

    if (!geminiRes.ok || !geminiRes.body) {
      const errText = await geminiRes.text().catch(() => "");
      sendSse(res, "error", { message: errText || `Gemini HTTP ${geminiRes.status}` });
      return res.end();
    }

    const reader = geminiRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      sseBuffer += decoder.decode(value, { stream: true });
      const lines = sseBuffer.split("\n");
      sseBuffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (!jsonStr || jsonStr === "[DONE]") continue;

        let parsed;
        try {
          parsed = JSON.parse(jsonStr);
        } catch {
          continue;
        }

        const parts = parsed?.candidates?.[0]?.content?.parts || [];
        const delta = parts.map((p) => p?.text || "").join("");
        if (!delta) continue;

        fullReply += delta;
        pendingBuffer += delta;
        sendSse(res, "delta", { text: delta });

        const { chunks, remainder } = extractSpeakableChunks(pendingBuffer);
        pendingBuffer = remainder;
        for (const chunk of chunks) {
          enqueueAudio(chunk);
        }
      }
    }

    if (pendingBuffer.trim().length > 0) {
      enqueueAudio(pendingBuffer.trim());
    }

    await audioChain;
    sendSse(res, "done", { reply: fullReply.trim() });
    res.end();
  } catch (err) {
    console.error("Stream chat error:", err?.message || err);
    sendSse(res, "error", { message: "সার্ভারে সাময়িক সমস্যা হয়েছে।" });
    res.end();
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT} with model ${GEMINI_MODEL}`);
});
