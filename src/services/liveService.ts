import { processCommand } from "./commandService";
import { getZoyaAudio, getZoyaResponse } from "./geminiService";
import { playAudio, stopAllAudio } from "../utils/audioUtils";

type SessionState = "idle" | "listening" | "processing" | "speaking";
type VoiceMode = "connecting" | "live" | "turn-based";

export class LiveSessionManager {
  private ws: WebSocket | null = null;
  private mode: VoiceMode = "connecting";
  private stopped = false;

  // Live PCM audio resources
  private audioContext: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private playbackContext: AudioContext | null = null;
  private nextPlayTime = 0;

  // Turn-based SpeechRecognition fallback resources
  private recognition: any = null;
  private isHandlingTurn = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private historyProvider: () => { sender: "user" | "zoya"; text: string }[];

  private userName: string;
  private extraContext: string;

  public isMuted = false;
  public onStateChange: (state: SessionState) => void = () => {};
  public onMessage: (sender: "user" | "zoya", text: string) => void = () => {};
  public onCommand: (url: string) => void = () => {};
  public onPermissionError: () => void = () => {};
  public onStop: () => void = () => {};

  constructor(
    userName: string = "User",
    extraContext: string = "",
    historyProvider: () => { sender: "user" | "zoya"; text: string }[] = () => []
  ) {
    this.userName = userName;
    this.extraContext = extraContext;
    this.historyProvider = historyProvider;
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.mode = "connecting";
    this.onStateChange("processing");

    // Attempt server-side Live API WebSocket bridge first.
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/api/live`;

    try {
      await this.tryLiveWebSocket(wsUrl);
    } catch {
      if (!this.stopped) {
        this.startTurnBasedMode();
      }
    }
  }

  private tryLiveWebSocket(wsUrl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const failToFallback = () => {
        if (settled) return;
        settled = true;
        this.cleanupWebSocket();
        reject(new Error("Live WebSocket unavailable"));
      };

      const timeout = setTimeout(failToFallback, 6000);

      ws.onopen = () => {
        if (this.stopped) {
          clearTimeout(timeout);
          ws.close();
          return;
        }
        ws.send(
          JSON.stringify({
            type: "setup",
            extraContext: this.extraContext,
          })
        );
      };

      ws.onmessage = async (event) => {
        if (this.stopped) return;
        let msg: any;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === "ready") {
          clearTimeout(timeout);
          if (!settled) {
            settled = true;
            this.mode = "live";
            try {
              await this.startLiveAudioCapture();
              this.onStateChange("listening");
              resolve();
            } catch (err) {
              this.cleanupWebSocket();
              this.cleanupLiveAudio();
              this.onPermissionError();
              this.stop();
              resolve();
            }
          }
          return;
        }

        if (msg.type === "fallback") {
          clearTimeout(timeout);
          if (!settled) {
            settled = true;
            this.cleanupWebSocket();
            reject(new Error("Fallback requested"));
          } else {
            this.cleanupWebSocket();
            this.cleanupLiveAudio();
            if (!this.stopped) {
              this.startTurnBasedMode();
            }
          }
          return;
        }

        if (msg.type === "audio" && typeof msg.data === "string") {
          this.onStateChange("speaking");
          this.playAudioChunk(msg.data);
        } else if (msg.type === "interrupted") {
          this.resetPlaybackContext();
          this.onStateChange("listening");
        } else if (msg.type === "transcript" && msg.text) {
          this.onMessage(msg.sender === "user" ? "user" : "zoya", msg.text);
        } else if (msg.type === "command" && typeof msg.url === "string") {
          this.onCommand(msg.url);
        } else if (msg.type === "closed") {
          this.stop();
        }
      };

      ws.onerror = () => {
        clearTimeout(timeout);
        failToFallback();
      };

      ws.onclose = () => {
        clearTimeout(timeout);
        if (!settled) {
          failToFallback();
        } else if (this.mode === "live" && !this.stopped) {
          this.stop();
        }
      };
    });
  }

  private async startLiveAudioCapture(): Promise<void> {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    this.audioContext = new AudioContextClass({ sampleRate: 16000 });
    this.playbackContext = new AudioContextClass({ sampleRate: 24000 });
    this.nextPlayTime = this.playbackContext.currentTime;

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });

    if (this.stopped) {
      this.cleanupLiveAudio();
      return;
    }

    this.source = this.audioContext.createMediaStreamSource(this.mediaStream);
    this.processor = this.audioContext.createScriptProcessor(4096, 1, 1);

    this.processor.onaudioprocess = (e) => {
      if (this.stopped || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const inputData = e.inputBuffer.getChannelData(0);
      const pcm16 = new Int16Array(inputData.length);
      for (let i = 0; i < inputData.length; i++) {
        const s = Math.max(-1, Math.min(1, inputData[i]));
        pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }

      const bytes = new Uint8Array(pcm16.buffer);
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }

      this.ws.send(JSON.stringify({ type: "audio", data: btoa(binary) }));
    };

    this.source.connect(this.processor);
    this.processor.connect(this.audioContext.destination);
  }

  private startTurnBasedMode(): void {
    this.mode = "turn-based";
    const SpeechRecognitionClass = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognitionClass) {
      this.onMessage(
        "zoya",
        "Voice recognition isn't supported in this browser, Boss. Use the keyboard button to chat with me!"
      );
      this.stop();
      return;
    }

    const recognition = new SpeechRecognitionClass();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = "en-US";
    this.recognition = recognition;

    recognition.onstart = () => {
      if (!this.stopped && !this.isHandlingTurn) {
        this.onStateChange("listening");
      }
    };

    recognition.onresult = (event: any) => {
      if (this.stopped) return;
      const result = event.results?.[event.results.length - 1];
      const transcript = result?.[0]?.transcript?.trim();
      if (transcript) {
        void this.handleTurn(transcript, true);
      }
    };

    recognition.onerror = (event: any) => {
      if (this.stopped) return;
      const errType = event?.error;
      if (errType === "not-allowed" || errType === "service-not-allowed") {
        this.onPermissionError();
        this.stop();
        return;
      }
      // Ignore benign 'no-speech' / 'aborted' errors and keep listening
    };

    recognition.onend = () => {
      if (this.stopped || this.isHandlingTurn) return;
      this.scheduleRecognitionRestart();
    };

    this.safeStartRecognition();
  }

  private safeStartRecognition(): void {
    if (this.stopped || this.isHandlingTurn || !this.recognition) return;
    try {
      this.recognition.start();
    } catch {
      // Recognition may already be started; retry briefly if needed
      this.scheduleRecognitionRestart(400);
    }
  }

  private scheduleRecognitionRestart(delayMs: number = 250): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
    }
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.safeStartRecognition();
    }, delayMs);
  }

  private async handleTurn(text: string, emitUserMessage: boolean): Promise<void> {
    if (this.stopped || this.isHandlingTurn) return;
    this.isHandlingTurn = true;

    try {
      this.recognition?.abort?.();
    } catch {
      // ignore
    }

    if (emitUserMessage) {
      this.onMessage("user", text);
    }

    this.onStateChange("processing");
    const commandResult = processCommand(text);

    if (commandResult.isBrowserAction) {
      const responseText = commandResult.action;
      this.onMessage("zoya", responseText);

      if (!this.isMuted && !this.stopped) {
        this.onStateChange("speaking");
        const audioData = await getZoyaAudio(responseText);
        if (audioData && !this.stopped && !this.isMuted) {
          await playAudio(audioData.audio, audioData.mimeType);
        }
      }

      if (commandResult.url && !this.stopped) {
        this.onCommand(commandResult.url);
      }
    } else {
      const history = this.historyProvider();
      const responseText = await getZoyaResponse(text, history, this.userName, this.extraContext);
      if (this.stopped) return;

      this.onMessage("zoya", responseText);

      if (!this.isMuted && !this.stopped) {
        this.onStateChange("speaking");
        const audioData = await getZoyaAudio(responseText);
        if (audioData && !this.stopped && !this.isMuted) {
          await playAudio(audioData.audio, audioData.mimeType);
        }
      }
    }

    this.isHandlingTurn = false;
    if (!this.stopped) {
      this.onStateChange("listening");
      this.scheduleRecognitionRestart(300);
    }
  }

  private playAudioChunk(base64Data: string): void {
    if (!this.playbackContext || this.isMuted) return;

    try {
      const binaryString = atob(base64Data);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      const buffer = new Int16Array(bytes.buffer);
      const audioBuffer = this.playbackContext.createBuffer(1, buffer.length, 24000);
      const channelData = audioBuffer.getChannelData(0);
      for (let i = 0; i < buffer.length; i++) {
        channelData[i] = buffer[i] / 32768.0;
      }

      const source = this.playbackContext.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.playbackContext.destination);

      const currentTime = this.playbackContext.currentTime;
      if (this.nextPlayTime < currentTime) {
        this.nextPlayTime = currentTime;
      }

      source.start(this.nextPlayTime);
      this.nextPlayTime += audioBuffer.duration;

      source.onended = () => {
        if (
          !this.stopped &&
          this.playbackContext &&
          this.playbackContext.currentTime >= this.nextPlayTime - 0.1
        ) {
          this.onStateChange("listening");
        }
      };
    } catch (e) {
      console.error("Error playing audio chunk:", e);
    }
  }

  private resetPlaybackContext(): void {
    if (this.playbackContext) {
      this.playbackContext.close().catch(() => {});
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      this.playbackContext = new AudioContextClass({ sampleRate: 24000 });
      this.nextPlayTime = this.playbackContext.currentTime;
    }
  }

  private cleanupLiveAudio(): void {
    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
    if (this.source) {
      this.source.disconnect();
      this.source = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    if (this.playbackContext) {
      this.playbackContext.close().catch(() => {});
      this.playbackContext = null;
    }
  }

  private cleanupWebSocket(): void {
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
      this.ws = null;
    }
  }

  stop(): void {
    const wasStopped = this.stopped;
    this.stopped = true;
    this.isHandlingTurn = false;

    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    if (this.recognition) {
      this.recognition.onstart = null;
      this.recognition.onresult = null;
      this.recognition.onerror = null;
      this.recognition.onend = null;
      try {
        this.recognition.abort();
      } catch {
        // ignore
      }
      this.recognition = null;
    }

    this.cleanupWebSocket();
    this.cleanupLiveAudio();
    stopAllAudio();
    this.onStateChange("idle");
    if (!wasStopped) {
      this.onStop();
    }
  }

  sendText(text: string): void {
    if (this.stopped) return;
    if (this.mode === "live" && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "text", text }));
    } else if (this.mode === "turn-based") {
      // Caller already persisted the user message
      void this.handleTurn(text, false);
    }
  }
}
