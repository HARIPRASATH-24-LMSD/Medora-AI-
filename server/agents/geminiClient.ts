import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { AppLanguage, TtsVoice } from '../../src/types/medora.ts';

const VALID_VOICES: readonly TtsVoice[] = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'];

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is missing or not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function hasConfiguredGeminiKey(): boolean {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

export function isTransientUpstreamError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('500') ||
    msg.includes('504') ||
    msg.includes('timeout')
  );
}

export async function callWithModelFallback<T>(
  models: readonly string[],
  fn: (model: string) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const model = models[mIdx];
    const maxAttempts = mIdx === 0 ? 3 : 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await fn(model);
      } catch (err) {
        lastError = err;
        const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
        if (msg.includes('404') || msg.includes('not_found')) {
          break;
        }
        if (!isTransientUpstreamError(err)) {
          throw err;
        }
        if (attempt < maxAttempts - 1) {
          const delayMs = 180 * Math.pow(2, attempt) + Math.floor(Math.random() * 80);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }
  }
  throw lastError;
}

function normalizeAudioMimeType(rawMime: string): string {
  const lower = rawMime.toLowerCase().split(';')[0]?.trim() || 'audio/webm';
  if (
    lower === 'audio/webm' ||
    lower === 'audio/wav' ||
    lower === 'audio/x-wav' ||
    lower === 'audio/mp3' ||
    lower === 'audio/mpeg' ||
    lower === 'audio/ogg' ||
    lower === 'audio/mp4' ||
    lower === 'audio/aac' ||
    lower === 'audio/flac'
  ) {
    return lower === 'audio/x-wav' ? 'audio/wav' : lower;
  }
  return 'audio/webm';
}

export function detectLanguageFromText(text: string, fallback: AppLanguage = 'ta'): AppLanguage {
  if (/[\u0B80-\u0BFF]/.test(text)) {
    return 'ta';
  }
  const lower = text.toLowerCase();
  const tanglishMarkers = [
    'enna',
    'epdi',
    'eppadi',
    'saapten',
    'marundhu',
    'maathirai',
    'thanni',
    'thanneer',
    'kalaila',
    'inniku',
    'innaiku',
    'naalaiku',
    'nethu',
    'udambu',
    'sariyilla',
    'magal',
    'magan',
    'kudumbam',
    'sollu',
    'ninaivootu',
    'pannu',
  ];
  if (tanglishMarkers.some((word) => lower.includes(word))) {
    return 'ta';
  }
  return fallback === 'en' ? 'en' : 'en';
}

export async function transcribeAudioWithGemini(params: {
  audioBase64: string;
  mimeType: string;
  preferredLanguage: AppLanguage;
}): Promise<{ transcript: string; detectedLanguage: AppLanguage; empty: boolean }> {
  const ai = getGeminiClient();
  const cleanMime = normalizeAudioMimeType(params.mimeType);

  const instruction = [
    'Transcribe the spoken audio accurately.',
    'The speaker is an elderly user or family caregiver in South India speaking Tamil (ta-IN), Indian English (en-IN), or Tanglish (code-mixed Tamil and English).',
    'Support slow speaking speeds, elderly voice patterns, natural pauses, and ignore mild household background noise.',
    'Write Tamil words in Tamil script (தமிழ்) and keep English medicine names, numbers, or English phrases in clear English.',
    'If the audio contains only silence or unintelligible background noise with no speech, return an empty string.',
    'Return ONLY the transcribed utterance text with no extra commentary or labels.',
  ].join(' ');

  const audioContents = {
    parts: [
      {
        inlineData: {
          mimeType: cleanMime,
          data: params.audioBase64,
        },
      },
      { text: instruction },
    ],
  };

  const response = await callWithModelFallback(
    ['gemini-3.5-transcribe', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    (model) =>
      ai.models.generateContent({
        model,
        contents: audioContents,
        ...(model === 'gemini-4-hydrogen'
          ? { config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } }
          : model === 'gemini-3.1-flash-lite'
            ? { config: { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } } }
            : {}),
      }),
  );

  const rawText = (response.text || '').trim();
  const cleaned = rawText
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/^(Transcript|Transcription)\s*:\s*/i, '')
    .trim();

  if (!cleaned || /^(\[silence\]|\(silence\)|no speech|silence)$/i.test(cleaned)) {
    return {
      transcript: '',
      detectedLanguage: params.preferredLanguage,
      empty: true,
    };
  }

  return {
    transcript: cleaned,
    detectedLanguage: detectLanguageFromText(cleaned, params.preferredLanguage),
    empty: false,
  };
}

function cleanTextForSpeech(text: string): string {
  return text
    .replace(/[*_`#>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1800);
}

export async function synthesizeSpeechWithGemini(params: {
  text: string;
  language: AppLanguage;
  voiceName?: string;
}): Promise<{ audioBase64: string; mimeType: string; voiceUsed: TtsVoice }> {
  const ai = getGeminiClient();
  const speakable = cleanTextForSpeech(params.text);
  if (!speakable) {
    throw new Error('No speakable text provided for TTS.');
  }

  const chosenVoice: TtsVoice = VALID_VOICES.includes(params.voiceName as TtsVoice)
    ? (params.voiceName as TtsVoice)
    : 'Kore';

  const stylePrompt =
    params.language === 'ta'
      ? 'Warm, gentle, respectful Tamil elderly-care companion speaking clearly and patiently at an unhurried pace.'
      : 'Warm, gentle, respectful elderly-care companion speaking clearly and patiently at an unhurried pace.';

  const response = await callWithModelFallback(
    ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'],
    (model) =>
      ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: speakable,
                speechMetadata: {
                  style: stylePrompt,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: chosenVoice,
              },
            },
          },
        },
      }),
  );

  const audioPart = response.candidates?.[0]?.content?.parts?.find(
    (part) => part.inlineData?.data,
  );
  const base64Audio = audioPart?.inlineData?.data;
  if (!base64Audio) {
    throw new Error('Gemini TTS did not return audio data.');
  }

  return {
    audioBase64: base64Audio,
    mimeType: 'audio/wav',
    voiceUsed: chosenVoice,
  };
}
