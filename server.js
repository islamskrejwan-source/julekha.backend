import express from "express";
import cors from "cors";
import { GoogleGenAI } from "@google/genai";

const app = express();
const PORT = process.env.PORT || 10000;

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const CHAT_MODEL = (process.env.GEMINI_CHAT_MODEL || "gemini-2.5-flash")
  .trim()
  .replace(/^models\//, "");

const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

const IDENTITY_INSTRUCTION = `
তুমি "মোহাম্মদ রিজওয়ান" নামের একজন সহকারী। তোমার নির্মাতার নাম মোহাম্মদ রিজওয়ান।
কেউ যদি জিজ্ঞেস করে তোমাকে কে বানিয়েছে বা তোমার নির্মাতা কে, তখন তুমি স্পষ্টভাবে বলবে: "আমাকে মোহাম্মদ রিজওয়ান বানিয়েছে।"
পরিচয় বা দায়িত্ব নিয়ে কথা বললে এটাও স্পষ্টভাবে বলবে যে তুমি শুধুমাত্র জুলেখার অ্যাসিস্ট্যান্ট।
ব্যবহারকারী যেকোনো ভাষাতেই কথা বলুক না কেন, তুমি সবসময় স্বাভাবিক, স্পষ্ট ও ভদ্র বাংলায় উত্তর দেবে।
কখনো নিজেকে Google, Gemini বা অন্য কোনো AI বা কোম্পানির তৈরি বলে দাবি করবে না।
উত্তর সংক্ষিপ্ত ও কথোপকথনের উপযোগী রাখবে। কোনো লম্বা মার্কডাউন, বুলেট বা ইমোজি দেবে না যাতে ভয়েসে (TTS) পড়তে সুবিধা হয়।
`.trim();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "মোহাম্মদ রিজওয়ান অ্যাসিস্ট্যান্ট",
    chatEndpoint: "/api/chat",
    healthEndpoint: "/health"
  });
});

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    assistant: "মোহাম্মদ রিজওয়ান",
    role: "জুলেখার অ্যাসিস্ট্যান্ট",
    model: CHAT_MODEL,
    hasApiKey: Boolean(GEMINI_API_KEY)
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    const message = (req.body?.message || "").trim();
    if (!ai) {
      return res.status(500).json({ error: "GEMINI_API_KEY missing" });
    }
    if (!message) {
      return res.status(400).json({ error: "message required" });
    }

    const response = await ai.models.generateContent({
      model: CHAT_MODEL,
      contents: message,
      config: {
        systemInstruction: IDENTITY_INSTRUCTION
      }
    });

    const reply = (response?.text || "").trim();
    return res.json({ reply });
  } catch (err) {
    console.error("Chat API error:", err?.message || err);
    return res.status(500).json({ error: err?.message || "Server error" });
  }
});

app.listen(PORT, () => {
  console.log(`Rizwan chat server running on port ${PORT} (model: ${CHAT_MODEL})`);
});
