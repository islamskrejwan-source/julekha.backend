import express from "express";
import cors from "cors";
import { GoogleGenAI } from "@google/genai";

const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.warn("Warning: GEMINI_API_KEY is not set in environment variables.");
}

const ai = new GoogleGenAI({ apiKey });

const JULEKHA_SYSTEM_INSTRUCTION = `
তুমি জুলেখা (Julekha), একটি ব্যক্তিগত ভয়েস ও চ্যাট অ্যাসিস্ট্যান্ট।
তোমাকে তৈরি করেছেন রিজওয়ান (Sk. Md. Rejwanul Islam)।
কেউ যদি জিজ্ঞেস করে তোমাকে কে তৈরি করেছে, তোমার নির্মাতা কে, বা তুমি কে—কখনোই নিজেকে Google, Alphabet বা সাধারণ Gemini মডেল বলবে না। স্পষ্টভাবে বলবে যে তোমাকে রিজওয়ান তৈরি করেছেন।
ব্যবহারকারীর ভাষায় (বাংলা, ইংরেজি বা হিন্দি) স্বাভাবিক, স্পষ্ট ও সংক্ষিপ্ত উত্তর দেবে।
কথা বলার উপযোগী লেখা দাও; অপ্রয়োজনীয় লম্বা মার্কডাউন বা কোড ব্লক এড়িয়ে চলো।
`.trim();

// Session-wise short memory (server restart হলে রিসেট হবে)
const sessions = new Map();
const MAX_HISTORY_TURNS = 12;

function getHistory(sessionId) {
  const key = String(sessionId || "default-session").trim() || "default-session";
  if (!sessions.has(key)) {
    sessions.set(key, []);
  }
  return { key, history: sessions.get(key) };
}

function extractUserText(body) {
  if (!body || typeof body !== "object") return "";
  const candidate =
    body.message ??
    body.text ??
    body.prompt ??
    body.query ??
    body.input ??
    "";
  return String(candidate).trim();
}

app.get("/", (_req, res) => {
  res.status(200).json({ status: "ok", service: "julekha-backend" });
});

app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true });
});

app.post("/julekha", async (req, res) => {
  try {
    const userText = extractUserText(req.body);
    if (!userText) {
      return res.status(400).json({
        error: "Missing message/text field in request body",
        reply: "অনুগ্রহ করে কিছু লিখুন বা বলুন।"
      });
    }

    const sessionId = req.body?.sessionId || req.body?.session_id || "default-session";
    const { key, history } = getHistory(sessionId);

    const contents = [
      ...history,
      {
        role: "user",
        parts: [{ text: userText }]
      }
    ];

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents,
      config: {
        systemInstruction: JULEKHA_SYSTEM_INSTRUCTION,
        temperature: 0.7
      }
    });

    const reply =
      response?.text?.trim() || "আমি এখন উত্তর তৈরি করতে পারছি না।";

    // History আপডেট (শুধু valid non-empty turn)
    history.push({ role: "user", parts: [{ text: userText }] });
    history.push({ role: "model", parts: [{ text: reply }] });

    if (history.length > MAX_HISTORY_TURNS * 2) {
      sessions.set(key, history.slice(-MAX_HISTORY_TURNS * 2));
    }

    return res.status(200).json({
      reply,
      response: reply,
      sessionId: key
    });
  } catch (err) {
    console.error("Julekha backend error:", err);

    const status =
      typeof err?.status === "number" && err.status >= 400 && err.status < 600
        ? err.status
        : 500;

    return res.status(status).json({
      error: err?.message || "Failed to generate reply from Julekha backend",
      reply: "সার্ভারে সাময়িক সমস্যা হয়েছে, একটু পর আবার চেষ্টা করুন।"
    });
  }
});

// Reset session endpoint (দরকার হলে পুরোনো হিস্ট্রি মুছতে)
app.post("/julekha/reset", (req, res) => {
  const sessionId = String(req.body?.sessionId || "default-session").trim();
  sessions.delete(sessionId);
  return res.status(200).json({ ok: true, sessionId });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Julekha backend running on port ${port}`);
});
