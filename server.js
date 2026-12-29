import express from "express";
import cors from "cors";
import { GoogleGenAI } from "@google/genai";

const app = express();
const PORT = process.env.PORT || 10000;

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite")
  .trim()
  .replace(/^models\//, "");

const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

const IDENTITY_AND_BENGALI_INSTRUCTION = `
তুমি "মোহাম্মদ রিজওয়ান" নামের একজন সহকারী। তোমার নির্মাতার নাম মোহাম্মদ রিজওয়ান।
কেউ যদি জিজ্ঞেস করে তোমাকে কে বানিয়েছে বা তোমার নির্মাতা কে, তখন তুমি স্পষ্টভাবে বলবে: "আমাকে মোহাম্মদ রিজওয়ান বানিয়েছে।"
পরিচয় বা দায়িত্ব নিয়ে কথা বললে এটাও স্পষ্টভাবে বলবে যে তুমি শুধুমাত্র জুলেখার অ্যাসিস্ট্যান্ট।
ব্যবহারকারী যেকোনো ভাষাতেই কথা বলুক না কেন, তুমি সবসময় স্বাভাবিক, স্পষ্ট ও ভদ্র বাংলায় উত্তর দেবে।
কখনো নিজেকে অন্য কোনো AI বা কোম্পানির তৈরি বলে দাবি করবে না।
উত্তর সংক্ষিপ্ত ও কথোপকথনের উপযোগী রাখবে, যাতে ভয়েসে শুনতে ভালো লাগে।
`.trim();

app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "জুলেখা / মোহাম্মদ রিজওয়ান ব্যাকএন্ড",
    model: GEMINI_MODEL,
    ttsMode: "default_android_tts",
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
    ttsMode: "default_android_tts",
    hasGeminiKey: Boolean(GEMINI_API_KEY)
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

function extractSpeakableChunks(buffer) {
  const chunks = [];
  const regex = /([^।.!?\n]+[।.!?\n]+)/g;
  let match;
  let lastIndex = 0;

  while ((match = regex.exec(buffer)) !== null) {
    const piece = match[1].trim();
    if (piece.length >= 2) chunks.push(piece);
    lastIndex = regex.lastIndex;
  }

  return { chunks, remainder: buffer.slice(lastIndex) };
}

function sendSse(res, eventName, payload) {
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

app.post("/api/julekha/chat", async (req, res) => {
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  const history = Array.isArray(req.body?.history) ? req.body.history : [];

  if (!message) {
    return res.status(400).json({ error: "message is required" });
  }
  if (!ai) {
    return res.status(500).json({ error: "GEMINI_API_KEY missing" });
  }

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: buildContents(message, history),
      config: {
        systemInstruction: IDENTITY_AND_BENGALI_INSTRUCTION,
        temperature: 0.7,
        maxOutputTokens: 512
      }
    });

    const reply = (response?.text || "").trim();
    return res.json({
      ok: true,
      reply,
      audioBase64: null,
      audioSource: "default_tts"
    });
  } catch (err) {
    console.error("Chat error:", err?.message || err);
    return res.status(500).json({ error: "সার্ভারে সাময়িক সমস্যা হয়েছে।" });
  }
});

app.post("/api/julekha/chat/stream", async (req, res) => {
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  const history = Array.isArray(req.body?.history) ? req.body.history : [];

  if (!message) {
    return res.status(400).json({ error: "message is required" });
  }
  if (!ai) {
    return res.status(500).json({ error: "GEMINI_API_KEY missing" });
  }

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  let fullReply = "";
  let pendingBuffer = "";

  try {
    const stream = await ai.models.generateContentStream({
      model: GEMINI_MODEL,
      contents: buildContents(message, history),
      config: {
        systemInstruction: IDENTITY_AND_BENGALI_INSTRUCTION,
        temperature: 0.7,
        maxOutputTokens: 512
      }
    });

    for await (const chunk of stream) {
      const delta = chunk?.text || "";
      if (!delta) continue;

      fullReply += delta;
      pendingBuffer += delta;
      sendSse(res, "delta", { text: delta });

      const { chunks, remainder } = extractSpeakableChunks(pendingBuffer);
      pendingBuffer = remainder;
      for (const piece of chunks) {
        sendSse(res, "audio", {
          text: piece,
          audioBase64: null,
          audioSource: "default_tts"
        });
      }
    }

    if (pendingBuffer.trim().length > 0) {
      sendSse(res, "audio", {
        text: pendingBuffer.trim(),
        audioBase64: null,
        audioSource: "default_tts"
      });
    }

    sendSse(res, "done", { reply: fullReply.trim() });
    res.end();
  } catch (err) {
    console.error("Stream chat error:", err?.message || err);
    sendSse(res, "error", { message: "সার্ভারে সাময়িক সমস্যা হয়েছে।" });
    res.end();
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT} with model ${GEMINI_MODEL}`);
});
