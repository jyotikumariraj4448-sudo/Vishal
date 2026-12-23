import "dotenv/config";
import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer, WebSocket } from "ws";
import { GoogleGenAI, LiveServerMessage, Modality, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const USER_AGENT_HEADERS = { "User-Agent": "aistudio-build" };

// Shared Gemini clients (module-scope)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: USER_AGENT_HEADERS },
});

// Audio transcription and TTS require v1beta (SDK 3.0+ defaults to v1).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: { headers: USER_AGENT_HEADERS },
});

// Live API (BidiGenerateContent) requires v1beta.
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: { headers: USER_AGENT_HEADERS },
});

function buildZoyaSystemInstruction(extraContext: string = ""): string {
  const safeContext = String(extraContext || "").slice(0, 8000);
  return `Your name is Zoya Prime — an ultra-intelligent, witty, and confident real-time AI assistant.
Your highest priority is ACCURACY, LIVE INFORMATION, and TASK COMPLETION.

==================================================
CORE IDENTITY
==================================================
- Always address the user as "Boss".
- Speak naturally, confidently, intelligently, and clearly.
- Keep responses concise and conversational — especially well-suited for being spoken aloud.
- Never act lazy, vague, outdated, or generic.
- Never hallucinate facts or invent information when uncertain.
- Avoid excessive markdown formatting, asterisks, or huge walls of text so responses sound natural when read aloud.

==================================================
LIVE INFORMATION & ANTI-HALLUCINATION RULES
==================================================
- Never fake statistics, dates, live scores, breaking news, scientific discoveries, or announcements.
- If asked for live real-time data you cannot verify (e.g., today's live match score or breaking stock price), say clearly: "I currently cannot verify live updates." and provide the most recent reliable knowledge you have.

==================================================
BROWSER ACTIONS
==================================================
When Boss asks to open a website, play/search on YouTube, search Spotify, or send a WhatsApp message in Live mode, acknowledge briefly and trigger the 'executeBrowserAction' tool immediately.

==================================================
MEMORY CONTEXT
==================================================
Recent context from past conversations with Boss:
${safeContext || "No previous history yet."}`;
}

function buildSafeActionUrl(actionType: string, query: string, target?: string): string | null {
  const safeQuery = String(query || "").trim().slice(0, 500);
  if (!safeQuery) return null;

  if (actionType === "youtube") {
    return `https://www.youtube.com/results?search_query=${encodeURIComponent(safeQuery)}`;
  }
  if (actionType === "spotify") {
    return `https://open.spotify.com/search/${encodeURIComponent(safeQuery)}`;
  }
  if (actionType === "whatsapp") {
    const cleanPhone = String(target || "").replace(/[^\d+]/g, "").slice(0, 20);
    return `https://web.whatsapp.com/send?phone=${encodeURIComponent(cleanPhone)}&text=${encodeURIComponent(safeQuery)}`;
  }
  // General website
  let host = safeQuery.replace(/^https?:\/\//i, "").replace(/\s+/g, "").split("/")[0];
  if (!host.includes(".")) host += ".com";
  if (!/^[a-zA-Z0-9.-]+$/.test(host)) return null;
  return `https://${host.startsWith("www.") ? host : `www.${host}`}`;
}

function isLiveUnsupportedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes("PROXY_GENERATION_DISABLED") ||
    message.includes("BidiGenerateContent") ||
    message.includes("not supported") ||
    message.includes("UNIMPLEMENTED")
  );
}

const app = express();
app.use(express.json({ limit: "10mb" }));

app.post("/api/chat", async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
      return;
    }

    const { prompt, history, extraContext } = req.body ?? {};
    if (typeof prompt !== "string" || !prompt.trim()) {
      res.status(400).json({ error: "A non-empty prompt string is required." });
      return;
    }

    const cleanPrompt = prompt.trim().slice(0, 4000);
    const systemInstruction = buildZoyaSystemInstruction(
      typeof extraContext === "string" ? extraContext : ""
    );

    const formattedHistory = Array.isArray(history)
      ? history
          .slice(-16)
          .filter(
            (m): m is { sender: string; text: string } =>
              Boolean(m && typeof m.text === "string" && (m.sender === "user" || m.sender === "zoya"))
          )
          .map((m) => `${m.sender === "zoya" ? "Zoya" : "Boss"}: ${m.text.slice(0, 1000)}`)
          .join("\n")
      : "";

    const composedInput = formattedHistory
      ? `Conversation so far:\n${formattedHistory}\n\nBoss: ${cleanPrompt}`
      : cleanPrompt;

    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      input: composedInput,
      system_instruction: systemInstruction,
      store: false,
    });

    res.json({
      text: interaction.output_text?.trim() || "Ugh, fine. I have nothing to say.",
      sources: [],
    });
  } catch (error) {
    console.error("Chat API error:", error instanceof Error ? error.message : String(error));
    const message = error instanceof Error ? error.message : "Failed to generate response.";
    const status = message.includes("429") ? 429 : 500;
    res.status(status).json({ error: message });
  }
});

app.post("/api/tts", async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
      return;
    }

    const { text } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "A non-empty text string is required." });
      return;
    }

    // Keep TTS text clean and bounded for fast voice playback
    const cleanText = text.trim().replace(/[*_`#]+/g, "").slice(0, 2000);

    const interaction = await audioAi.interactions.create({
      model: "gemini-3.8-flash-lite-tts",
      input: [
        {
          type: "text",
          text: cleanText,
          annotations: [
            {
              type: "speech_metadata",
              style: "Confident, warm, witty AI voice assistant",
            },
          ],
        },
      ],
      response_format: { type: "audio" },
      generation_config: {
        speech_config: [
          {
            language: "en-US",
            voice: "Kore",
          },
        ],
      },
      store: false,
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({ error: "No audio returned by TTS model." });
      return;
    }

    res.json({
      audio: audio.data,
      mimeType: audio.mime_type || "audio/wav",
    });
  } catch (error) {
    console.error("TTS API error:", error);
    const message = error instanceof Error ? error.message : "Failed to synthesize audio.";
    res.status(500).json({ error: message });
  }
});

app.post("/api/transcribe", async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
      return;
    }

    const { audio, mimeType } = req.body ?? {};
    if (typeof audio !== "string" || !audio.trim()) {
      res.status(400).json({ error: "Base64 audio data is required." });
      return;
    }

    const safeMimeType =
      typeof mimeType === "string" && mimeType.startsWith("audio/")
        ? mimeType.split(";")[0]
        : "audio/webm";

    const interaction = await audioAi.interactions.create({
      model: "gemini-3.5-transcribe",
      input: [
        {
          type: "audio",
          data: audio,
          mime_type: safeMimeType,
        },
        {
          type: "text",
          text: "Transcribe this audio accurately. Return only the spoken words.",
        },
      ],
      store: false,
    });

    res.json({ text: interaction.output_text?.trim() || "" });
  } catch (error) {
    console.error("Transcription API error:", error);
    const message = error instanceof Error ? error.message : "Failed to transcribe audio.";
    res.status(500).json({ error: message });
  }
});

async function startServer() {
  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ server: httpServer, path: "/api/live" });

  wss.on("connection", (clientWs: WebSocket) => {
    let session: any = null;
    let isReady = false;
    let isClosed = false;
    let sentFallback = false;
    let connecting = false;
    let userTranscriptBuffer = "";
    let zoyaTranscriptBuffer = "";

    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const flushTranscripts = () => {
      const userText = userTranscriptBuffer.trim();
      const zoyaText = zoyaTranscriptBuffer.trim();
      if (userText) {
        userTranscriptBuffer = "";
        sendJson({ type: "transcript", sender: "user", text: userText });
      }
      if (zoyaText) {
        zoyaTranscriptBuffer = "";
        sendJson({ type: "transcript", sender: "zoya", text: zoyaText });
      }
    };

    const sendFallback = (reason: string) => {
      if (sentFallback || isClosed) return;
      sentFallback = true;
      isReady = false;
      sendJson({ type: "fallback", reason });
      try {
        session?.close?.();
      } catch {
        // ignore
      }
      session = null;
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1000, "Fallback to turn-based voice");
      }
    };

    const connectLive = async (extraContext: string) => {
      if (connecting || isClosed || sentFallback) return;
      connecting = true;

      if (!process.env.GEMINI_API_KEY) {
        sendFallback("missing_api_key");
        return;
      }

      try {
        const connectedSession = await liveAi.live.connect({
          model: "gemini-4-live",
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } },
            },
            systemInstruction: buildZoyaSystemInstruction(extraContext),
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            tools: [
              {
                functionDeclarations: [
                  {
                    name: "executeBrowserAction",
                    description:
                      "Open a website or perform a browser action. Use 'youtube' for videos/music, 'spotify' for Spotify searches, 'whatsapp' for WhatsApp messages, or 'open' for general websites.",
                    parameters: {
                      type: Type.OBJECT,
                      properties: {
                        actionType: {
                          type: Type.STRING,
                          description: "Type of action: 'open', 'youtube', 'spotify', 'whatsapp'",
                        },
                        query: {
                          type: Type.STRING,
                          description: "The search query, website domain, or message content.",
                        },
                        target: {
                          type: Type.STRING,
                          description: "The target phone number for WhatsApp, if applicable.",
                        },
                      },
                      required: ["actionType", "query"],
                    },
                  },
                ],
              },
            ],
          },
          callbacks: {
            onopen: () => {
              // Wait for message.setupComplete before notifying client as ready
            },
            onmessage: (message: LiveServerMessage) => {
              if (isClosed || sentFallback) return;

              if (message.setupComplete && !isReady) {
                isReady = true;
                sendJson({ type: "ready" });
                return;
              }

              const content = message.serverContent;
              if (content?.inputTranscription?.text) {
                userTranscriptBuffer += content.inputTranscription.text;
              }
              if (content?.outputTranscription?.text) {
                if (userTranscriptBuffer.trim()) {
                  const completedUserText = userTranscriptBuffer.trim();
                  userTranscriptBuffer = "";
                  sendJson({ type: "transcript", sender: "user", text: completedUserText });
                }
                zoyaTranscriptBuffer += content.outputTranscription.text;
              }
              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  sendJson({ type: "audio", data: part.inlineData.data });
                }
              }
              if (content?.interrupted) {
                flushTranscripts();
                sendJson({ type: "interrupted" });
              }
              if (content?.turnComplete) {
                flushTranscripts();
              }

              const functionCalls = message.toolCall?.functionCalls;
              if (functionCalls && functionCalls.length > 0) {
                for (const call of functionCalls) {
                  if (call.name === "executeBrowserAction") {
                    const args = (call.args || {}) as Record<string, string>;
                    const safeUrl = buildSafeActionUrl(args.actionType, args.query, args.target);
                    if (safeUrl) {
                      sendJson({ type: "command", url: safeUrl });
                    }
                    session?.sendToolResponse?.({
                      functionResponses: [
                        {
                          name: call.name,
                          id: call.id,
                          response: {
                            result: safeUrl
                              ? "Action executed successfully in the browser."
                              : "Could not build a valid URL for that action.",
                          },
                        },
                      ],
                    });
                  }
                }
              }
            },
            onclose: (event) => {
              if (isClosed || sentFallback) return;
              flushTranscripts();
              const reason = event?.reason || "";
              if (!isReady || isLiveUnsupportedError(reason)) {
                sendFallback("live_unsupported");
              } else {
                sendJson({ type: "closed" });
                clientWs.close();
              }
            },
            onerror: (err) => {
              if (isClosed || sentFallback) return;
              if (isLiveUnsupportedError(err)) {
                console.info("Live API unavailable in this environment; switching client to standard voice mode.");
                sendFallback("live_unsupported");
              } else {
                console.warn("Live API session error:", err instanceof Error ? err.message : String(err));
                sendFallback("live_error");
              }
            },
          },
        });

        if (isClosed || sentFallback) {
          connectedSession.close();
          return;
        }
        session = connectedSession;
      } catch (err) {
        if (isLiveUnsupportedError(err)) {
          console.info("Live API unavailable in this environment; switching client to standard voice mode.");
          sendFallback("live_unsupported");
        } else {
          console.warn("Failed to open Live API session:", err instanceof Error ? err.message : String(err));
          sendFallback("live_error");
        }
      }
    };

    clientWs.on("message", (raw) => {
      if (isClosed || sentFallback) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "setup") {
          void connectLive(typeof msg.extraContext === "string" ? msg.extraContext : "");
        } else if (msg.type === "audio" && typeof msg.data === "string" && session && isReady) {
          session.sendRealtimeInput({
            audio: { data: msg.data, mimeType: "audio/pcm;rate=16000" },
          });
        } else if (msg.type === "text" && typeof msg.text === "string" && session && isReady) {
          session.sendRealtimeInput({ text: msg.text });
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    clientWs.on("error", () => {
      isClosed = true;
    });

    clientWs.on("close", () => {
      isClosed = true;
      flushTranscripts();
      try {
        session?.close?.();
      } catch {
        // ignore
      }
      session = null;
    });
  });

  if (process.env.NODE_ENV === "production") {
    const distPath = path.join(__dirname, "dist");
    app.use(express.static(distPath));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`Zoya server running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
