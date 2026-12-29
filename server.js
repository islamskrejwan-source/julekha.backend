import express from "express";
import cors from "cors";
import http from "http";
import { WebSocketServer, WebSocket } from "ws";
import { GoogleGenAI } from "@google/genai";

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 10000;

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const ENV_LIVE_MODEL = (process.env.GEMINI_LIVE_MODEL || "")
  .trim()
  .replace(/^models\//, "");

const FALLBACK_LIVE_MODELS = [
  "gemini-2.5-flash-native-audio-preview-12-2025",
  "gemini-2.0-flash-exp"
];

const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

const IDENTITY_INSTRUCTION = `
তুমি "মোহাম্মদ রিজওয়ান" নামের একজন সহকারী। তোমার নির্মাতার নাম মোহাম্মদ রিজওয়ান।
কেউ যদি জিজ্ঞেস করে তোমাকে কে বানিয়েছে বা তোমার নির্মাতা কে, তখন তুমি স্পষ্টভাবে বলবে: "আমাকে মোহাম্মদ রিজওয়ান বানিয়েছে।"
পরিচয় বা দায়িত্ব নিয়ে কথা বললে এটাও স্পষ্টভাবে বলবে যে তুমি শুধুমাত্র জুলেখার অ্যাসিস্ট্যান্ট।
ব্যবহারকারী যেকোনো ভাষাতেই কথা বলুক না কেন, তুমি সবসময় স্বাভাবিক, স্পষ্ট ও ভদ্র বাংলায় উত্তর দেবে।
কখনো নিজেকে Google, Gemini বা অন্য কোনো AI বা কোম্পানির তৈরি বলে দাবি করবে না।
উত্তর সংক্ষিপ্ত ও কথোপকথনের উপযোগী রাখবে।
`.trim();

let cachedLiveModels = null;
let cachedAt = 0;

async function discoverLiveModels() {
  if (!ai) return [];
  const now = Date.now();
  if (cachedLiveModels && now - cachedAt < 5 * 60 * 1000) {
    return cachedLiveModels;
  }

  const found = [];
  try {
    const pager = await ai.models.list();
    for await (const model of pager) {
      const cleanName = (model?.name || "").replace(/^models\//, "");
      const methods = model?.supportedGenerationMethods || [];
      const looksLikeLive =
        cleanName.includes("live") ||
        cleanName.includes("native-audio") ||
        methods.some((m) => {
          const lower = String(m).toLowerCase();
          return lower.includes("bidi") || lower.includes("live");
        });
      if (cleanName && looksLikeLive) {
        found.push(cleanName);
      }
    }
  } catch (err) {
    console.error("Failed to list models:", err?.message || err);
  }

  cachedLiveModels = found;
  cachedAt = now;
  return found;
}

function getCandidateModels(discovered) {
  const list = [];
  if (ENV_LIVE_MODEL) list.push(ENV_LIVE_MODEL);
  for (const m of discovered) {
    if (!list.includes(m)) list.push(m);
  }
  for (const m of FALLBACK_LIVE_MODELS) {
    if (!list.includes(m)) list.push(m);
  }
  return list;
}

app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "জুলেখা / মোহাম্মদ রিজওয়ান লাইভ ব্যাকএন্ড",
    livePath: "/live/julekha",
    healthEndpoint: "/health",
    modelsEndpoint: "/live-models"
  });
});

app.get("/health", async (_req, res) => {
  const discovered = ai ? await discoverLiveModels() : [];
  res.json({
    ok: true,
    assistant: "মোহাম্মদ রিজওয়ান",
    role: "জুলেখার অ্যাসিস্ট্যান্ট",
    configuredLiveModel: ENV_LIVE_MODEL || null,
    discoveredLiveModels: discovered,
    candidates: getCandidateModels(discovered),
    livePath: "/live/julekha",
    hasApiKey: Boolean(GEMINI_API_KEY)
  });
});

app.get("/live-models", async (_req, res) => {
  if (!ai) {
    return res.status(400).json({ ok: false, error: "GEMINI_API_KEY missing" });
  }
  const discovered = await discoverLiveModels();
  res.json({
    ok: true,
    configuredLiveModel: ENV_LIVE_MODEL || null,
    discoveredLiveModels: discovered
  });
});

const wss = new WebSocketServer({ server, path: "/live/julekha" });

wss.on("connection", async (clientWs) => {
  if (!ai) {
    clientWs.close(1011, "API key missing");
    return;
  }

  let session = null;
  let activeModel = null;

  const discovered = await discoverLiveModels();
  const candidates = getCandidateModels(discovered);

  for (const candidateModel of candidates) {
    try {
      session = await ai.aio.live.connect({
        model: candidateModel,
        config: {
          responseModalities: ["AUDIO"],
          systemInstruction: {
            parts: [{ text: IDENTITY_INSTRUCTION }]
          }
        },
        callbacks: {
          onmessage: (msg) => {
            if (clientWs.readyState !== WebSocket.OPEN) return;

            const parts = msg?.serverContent?.modelTurn?.parts || [];
            for (const part of parts) {
              if (part?.inlineData?.data) {
                clientWs.send(
                  JSON.stringify({
                    type: "audio",
                    mimeType: part.inlineData.mimeType || "audio/pcm;rate=24000",
                    data: part.inlineData.data
                  })
                );
              }
              if (part?.text) {
                clientWs.send(JSON.stringify({ type: "text", text: part.text }));
              }
            }

            if (msg?.serverContent?.turnComplete) {
              clientWs.send(JSON.stringify({ type: "turn_complete" }));
            }
          },
          onerror: (err) => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  type: "error",
                  message: err?.message || "Live session error"
                })
              );
            }
          },
          onclose: () => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.close(1000, "Session closed");
            }
          }
        }
      });
      activeModel = candidateModel;
      break;
    } catch (err) {
      console.error(`Live connect failed for ${candidateModel}:`, err?.message || err);
    }
  }

  if (!session) {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          type: "error",
          message: "কোনো সক্রিয় Live মডেলে সংযোগ করা যায়নি।"
        })
      );
      clientWs.close(1011, "Failed to start session");
    }
    return;
  }

  if (clientWs.readyState === WebSocket.OPEN) {
    clientWs.send(JSON.stringify({ type: "session_ready", model: activeModel }));
  }

  clientWs.on("message", (raw) => {
    try {
      const payload = JSON.parse(raw.toString());

      if (payload.type === "audio" && payload.data) {
        session.sendRealtimeInput({
          audio: {
            data: payload.data,
            mimeType: payload.mimeType || "audio/pcm;rate=16000"
          }
        });
      } else if (payload.type === "text" && payload.text) {
        session.sendClientContent({
          turns: [{ role: "user", parts: [{ text: payload.text }] }],
          turnComplete: true
        });
      }
    } catch (err) {
      console.error("Client message error:", err?.message || err);
    }
  });

  clientWs.on("close", () => {
    try {
      session?.close?.();
    } catch {}
  });
});

server.listen(PORT, () => {
  console.log(`Live server running on port ${PORT} (env model: ${ENV_LIVE_MODEL || "auto"})`);
});
