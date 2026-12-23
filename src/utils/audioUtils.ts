let activeAudioElement: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let activeAudioResolve: (() => void) | null = null;

function cleanupActiveAudio() {
  if (activeAudioElement) {
    activeAudioElement.onended = null;
    activeAudioElement.onerror = null;
    activeAudioElement.pause();
    activeAudioElement.src = "";
    activeAudioElement = null;
  }
  if (activeAudioUrl) {
    URL.revokeObjectURL(activeAudioUrl);
    activeAudioUrl = null;
  }
  if (activeAudioResolve) {
    const resolve = activeAudioResolve;
    activeAudioResolve = null;
    resolve();
  }
}

export function stopAllAudio(): void {
  cleanupActiveAudio();
}

export async function playAudio(base64Data: string, mimeType: string = "audio/wav"): Promise<void> {
  cleanupActiveAudio();

  try {
    // Fallback to raw PCM playback if the payload is raw L16 PCM
    if (mimeType.includes("l16") || mimeType.includes("pcm")) {
      await playPCM(base64Data);
      return;
    }

    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    const blob = new Blob([bytes], { type: mimeType || "audio/wav" });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);

    activeAudioElement = audio;
    activeAudioUrl = url;

    return await new Promise<void>((resolve) => {
      activeAudioResolve = resolve;
      audio.onended = () => {
        if (activeAudioElement === audio) {
          cleanupActiveAudio();
        } else {
          resolve();
        }
      };
      audio.onerror = () => {
        if (activeAudioElement === audio) {
          cleanupActiveAudio();
        } else {
          resolve();
        }
      };
      audio.play().catch((err) => {
        console.warn("Audio playback prevented:", err);
        if (activeAudioElement === audio) {
          cleanupActiveAudio();
        } else {
          resolve();
        }
      });
    });
  } catch (error) {
    console.error("Error playing audio:", error);
    cleanupActiveAudio();
  }
}

export async function playPCM(base64Data: string): Promise<void> {
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) {
      console.warn("AudioContext not supported");
      return;
    }
    const audioCtx = new AudioContextClass({ sampleRate: 24000 });
    const binaryString = atob(base64Data);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    const buffer = new Int16Array(bytes.buffer);
    const audioBuffer = audioCtx.createBuffer(1, buffer.length, 24000);
    const channelData = audioBuffer.getChannelData(0);
    for (let i = 0; i < buffer.length; i++) {
      channelData[i] = buffer[i] / 32768.0;
    }
    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioCtx.destination);
    source.start();

    return new Promise<void>((resolve) => {
      source.onended = () => {
        audioCtx.close().catch(() => {});
        resolve();
      };
    });
  } catch (error) {
    console.error("Error playing PCM audio:", error);
  }
}
