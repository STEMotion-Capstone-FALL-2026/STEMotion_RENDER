import fs from 'node:fs';
import getMP3Duration from 'get-mp3-duration';

export async function synthesizeGoogleCloud(text: string, outPath: string, options: {
  apiKey: string; voice: string; speed: number;
  fetcher?: typeof fetch; measure?: (buffer: Buffer) => number;
}): Promise<number | null> {
  // API keys use x-goog-api-key; Authorization: Bearer is for OAuth access tokens.
  // Do not propagate provider/network exceptions: their URLs or messages can contain credentials.
  try {
    const response = await (options.fetcher ?? fetch)('https://texttospeech.googleapis.com/v1/text:synthesize', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': options.apiKey},
      body: JSON.stringify({input: {text}, voice: {languageCode: 'vi-VN', name: options.voice || undefined},
        audioConfig: {audioEncoding: 'MP3', speakingRate: options.speed || 1}}),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      console.warn(`[tts] Google TTS responded ${response.status}`);
      return null;
    }
    const body = await response.json() as {audioContent?: string};
    if (!body.audioContent) { console.warn('[tts] Google TTS returned no audio'); return null; }
    const buffer = Buffer.from(body.audioContent, 'base64');
    const milliseconds = (options.measure ?? getMP3Duration)(buffer);
    if (milliseconds <= 0) { console.warn('[tts] Google TTS audio duration unavailable'); return null; }
    fs.writeFileSync(outPath, buffer);
    return milliseconds / 1000;
  } catch {
    console.warn('[tts] Google TTS request failed');
    return null;
  }
}
