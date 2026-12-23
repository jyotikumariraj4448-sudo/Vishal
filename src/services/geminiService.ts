export interface ZoyaAudioResult {
  audio: string;
  mimeType: string;
}

export function resetZoyaSession() {
  // Sessions are managed statelessly on the server.
}

export async function getZoyaResponse(
  prompt: string,
  history: { sender: "user" | "zoya"; text: string }[] = [],
  userName: string = "User",
  extraContext: string = ""
): Promise<string> {
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        history: history.slice(-16),
        userName,
        extraContext,
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("Chat request failed:", data?.error || response.statusText);
      return data?.error
        ? `Sorry Boss, I ran into an issue: ${data.error}`
        : "Uff, my connection glitched. Try again in a moment, Boss.";
    }

    return data.text || "Ugh, fine. I have nothing to say.";
  } catch (error) {
    console.error("Chat request error:", error);
    return "Uff, I couldn't reach the server right now. Try again in a moment, Boss.";
  }
}

export async function getZoyaAudio(text: string): Promise<ZoyaAudioResult | null> {
  try {
    const response = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      console.warn("TTS unavailable:", errData?.error || response.statusText);
      return null;
    }

    const data = await response.json();
    if (!data?.audio) return null;
    return {
      audio: data.audio,
      mimeType: data.mimeType || "audio/wav",
    };
  } catch (error) {
    console.warn("TTS request error:", error);
    return null;
  }
}

export async function transcribeAudio(base64Audio: string, mimeType: string = "audio/webm"): Promise<string> {
  try {
    const response = await fetch("/api/transcribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audio: base64Audio, mimeType }),
    });

    if (!response.ok) {
      return "";
    }

    const data = await response.json();
    return typeof data?.text === "string" ? data.text.trim() : "";
  } catch {
    return "";
  }
}
