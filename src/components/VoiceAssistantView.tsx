import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Loader2,
  Mic,
  MicOff,
  Pause,
  Play,
  Send,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { ApiRequestError, postApiJson } from '../lib/apiClient';
import {
  appendChatHistory,
  decideAgentApproval,
  orchestrateAndCommitTurn,
  updateUserProfileSettings,
} from '../lib/careStore';
import { getTranslations } from '../lib/i18n';
import type {
  AppLanguage,
  CareSnapshot,
  ChatMessageDoc,
  PendingApprovalRequest,
  TtsVoice,
  UserProfile,
} from '../types/medora';

type VoicePhase = 'ready' | 'listening' | 'processing' | 'responding';

interface VoiceAssistantViewProps {
  user: UserProfile;
  elderId: string;
  snapshot: CareSnapshot;
  chatHistory: ChatMessageDoc[];
}

const VOICE_OPTIONS: Array<{ id: TtsVoice; label: string }> = [
  { id: 'Kore', label: 'Kore (Warm Female)' },
  { id: 'Zephyr', label: 'Zephyr (Gentle)' },
  { id: 'Puck', label: 'Puck (Clear Male)' },
  { id: 'Charon', label: 'Charon (Calm Deep)' },
  { id: 'Fenrir', label: 'Fenrir (Steady)' },
];

const SAMPLE_PROMPTS_TA = [
  'எனக்கு இன்னைக்கு என்ன மருந்து சாப்பிடணும்?',
  'என்னுடைய அடுத்த மாத்திரை எத்தனை மணிக்கு?',
  'என் BP அளவு என்ன?',
  'என் சர்க்கரை அளவு எவ்வளவு?',
  'இன்னைக்கு தண்ணீர் எவ்வளவு குடிக்கணும்?',
  'எனக்கு தண்ணீர் குடிக்க நினைவூட்டு.',
  'என் மகளுக்கு நான் நலமாக இருக்கிறேன் என்று ஒரு மெசேஜ் அனுப்பு.',
  'எனக்கு நாளைக்கு டாக்டர் appointment இருக்கு, நினைவூட்டு.',
  'இன்னைக்கு என்ன special?',
  'எனக்கு தூக்கம் வரல.',
  'என் health எப்படி இருக்கு?',
  'எனக்கு அவசர உதவி வேண்டும்.',
];

const SAMPLE_PROMPTS_EN = [
  'What medicines do I need to take today?',
  'When is my next pill?',
  'What is my latest BP and blood sugar?',
  'How much water have I drunk today?',
  'Log 250ml water now.',
  'Send a message to my daughter that I am doing well.',
  'Remind me of my doctor appointment tomorrow at 10:00.',
  'How is my overall health today?',
];

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.split(',')[1] || '';
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

export const VoiceAssistantView: React.FC<VoiceAssistantViewProps> = ({
  user,
  elderId,
  snapshot,
  chatHistory,
}) => {
  const t = getTranslations(user.language);
  const [phase, setPhase] = useState<VoicePhase>('ready');
  const [inputText, setInputText] = useState('');
  const [liveCaption, setLiveCaption] = useState('');
  const [audioLevel, setAudioLevel] = useState(0);
  const [errorBanner, setErrorBanner] = useState('');
  const [activeAudioUrl, setActiveAudioUrl] = useState<string | null>(null);
  const [isAudioPaused, setIsAudioPaused] = useState(false);
  const [speakingMessageText, setSpeakingMessageText] = useState('');
  const [pendingApprovals, setPendingApprovals] = useState<PendingApprovalRequest[]>([]);
  const [approvalBusyId, setApprovalBusyId] = useState('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelRafRef = useRef<number | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const liveCaptionRef = useRef('');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const speechPreviewRef = useRef<any>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatHistory.length, phase]);

  useEffect(() => {
    return () => {
      cleanupAudioCapture();
      stopPlayback();
    };
  }, []);

  function cleanupAudioCapture() {
    if (levelRafRef.current) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }
    if (speechPreviewRef.current) {
      try {
        speechPreviewRef.current.stop();
      } catch {
        // Ignore preview stop errors
      }
      speechPreviewRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    setAudioLevel(0);
  }

  function stopPlayback() {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    if (activeAudioUrl) {
      URL.revokeObjectURL(activeAudioUrl);
      setActiveAudioUrl(null);
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsAudioPaused(false);
    setSpeakingMessageText('');
    setPhase((prev) => (prev === 'responding' ? 'ready' : prev));
  }

  function pauseOrResumePlayback() {
    if (audioElRef.current) {
      if (audioElRef.current.paused) {
        void audioElRef.current.play();
        setIsAudioPaused(false);
      } else {
        audioElRef.current.pause();
        setIsAudioPaused(true);
      }
      return;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        setIsAudioPaused(false);
      } else if (window.speechSynthesis.speaking) {
        window.speechSynthesis.pause();
        setIsAudioPaused(true);
      }
    }
  }

  function speakWithBrowserFallback(text: string, language: AppLanguage) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setPhase('ready');
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = language === 'ta' ? 'ta-IN' : 'en-IN';
    utter.rate = 0.92;
    const voices = window.speechSynthesis.getVoices();
    const match = voices.find((v) =>
      v.lang.toLowerCase().startsWith(language === 'ta' ? 'ta' : 'en'),
    );
    if (match) utter.voice = match;
    utter.onstart = () => {
      setPhase('responding');
      setIsAudioPaused(false);
      setSpeakingMessageText(text);
    };
    utter.onend = () => {
      setPhase('ready');
      setSpeakingMessageText('');
      setIsAudioPaused(false);
    };
    utter.onerror = () => {
      setPhase('ready');
      setSpeakingMessageText('');
    };
    window.speechSynthesis.speak(utter);
  }

  async function speakText(text: string, language: AppLanguage) {
    stopPlayback();
    setPhase('responding');
    setSpeakingMessageText(text);

    try {
      const data = await postApiJson<{ audioBase64?: string; mimeType?: string }>('/api/voice/tts', {
        text,
        language,
        voiceName: user.ttsVoice || 'Kore',
      });
      if (!data.audioBase64) {
        throw new Error('No audio returned');
      }

      const binary = atob(data.audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: data.mimeType || 'audio/wav' });
      const url = URL.createObjectURL(blob);
      setActiveAudioUrl(url);

      const audio = new Audio(url);
      audioElRef.current = audio;
      setIsAudioPaused(false);

      audio.onended = () => {
        URL.revokeObjectURL(url);
        setActiveAudioUrl(null);
        audioElRef.current = null;
        setIsAudioPaused(false);
        setSpeakingMessageText('');
        setPhase('ready');
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        setActiveAudioUrl(null);
        audioElRef.current = null;
        speakWithBrowserFallback(text, language);
      };

      await audio.play();
    } catch {
      speakWithBrowserFallback(text, language);
    }
  }

  async function sendToAssistant(textToSend: string, autoSpeak: boolean) {
    const trimmed = textToSend.trim();
    if (!trimmed) return;

    stopPlayback();
    setErrorBanner('');
    setPhase('processing');

    const userLang: AppLanguage = /[\u0B80-\u0BFF]/.test(trimmed) ? 'ta' : user.language;
    await appendChatHistory({
      elderId,
      authorUid: user.uid,
      role: 'user',
      text: trimmed,
      language: userLang,
    });

    try {
      const recentHistory = chatHistory.slice(-10).map((m) => ({
        role: m.role,
        text: m.text,
      }));

      const res = await orchestrateAndCommitTurn({
        message: trimmed,
        history: recentHistory,
        snapshot,
        user,
        elderId,
        triggerSource: 'voice',
      });

      if (res.pendingApprovals && res.pendingApprovals.length > 0) {
        setPendingApprovals((prev) => [
          ...res.pendingApprovals,
          ...prev.filter((p) => !res.pendingApprovals.some((n) => n.approvalId === p.approvalId)),
        ]);
      }

      const finalReply = res.replyText || '';
      const finalLang: AppLanguage = res.language || user.language;
      const agentChain =
        res.handoffs && res.handoffs.length > 0
          ? res.handoffs.map((h) => `${h.fromAgent}→${h.toAgent}`).join(' · ')
          : res.involvedAgents.filter((a) => a !== 'orchestrator').join(', ');
      const toolSummary = res.toolTraces.map((t) => `${t.toolName}(${t.status})`).join(', ');
      const actionSummary = [agentChain, toolSummary].filter(Boolean).join(' · ').slice(0, 290);

      if (finalReply) {
        await appendChatHistory({
          elderId,
          authorUid: user.uid,
          role: 'assistant',
          text: finalReply,
          language: finalLang,
          actionSummary,
        });

        if (autoSpeak || user.ttsEnabled) {
          await speakText(finalReply, finalLang);
        } else {
          setPhase('ready');
        }
      } else {
        setPhase('ready');
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Unable to reach MEDORA AI.';
      const friendlyMsg =
        err instanceof ApiRequestError && err.isHtmlResponse
          ? user.language === 'ta'
            ? 'AI சேவையகம் தற்போது மறுதொடக்கம் ஆகிறது. சில வினாடிகள் கழித்து மீண்டும் முயற்சிக்கவும்.'
            : 'AI server is temporarily unavailable or restarting. Please try again in a few seconds.'
          : rawMsg;
      setErrorBanner(friendlyMsg);
      setPhase('ready');
    }
  }

  async function handleInlineApproval(approvalId: string, decision: 'approved' | 'rejected') {
    setApprovalBusyId(approvalId);
    setErrorBanner('');
    try {
      const res = await decideAgentApproval({
        approvalId,
        decision,
        snapshot,
        user,
        elderId,
      });
      setPendingApprovals((prev) => prev.filter((p) => p.approvalId !== approvalId));
      await appendChatHistory({
        elderId,
        authorUid: user.uid,
        role: 'assistant',
        text: res.replyText,
        language: res.language || user.language,
        actionSummary: `${res.primaryAgent} · ${decision}`,
      });
      if (user.ttsEnabled && res.replyText) {
        await speakText(res.replyText, res.language || user.language);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Approval action failed.');
    } finally {
      setApprovalBusyId('');
    }
  }

  async function startVoiceCapture() {
    // Allow interrupting assistant mid-speech
    if (phase === 'responding') {
      stopPlayback();
    }

    setErrorBanner('');
    setLiveCaption('');
    liveCaptionRef.current = '';

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setErrorBanner(
        user.language === 'ta'
          ? 'இந்த உலாவியில் மைக்ரோஃபோன் பதிவு ஆதரவு இல்லை. கீழே உள்ள பெட்டியில் தட்டச்சு செய்யலாம்.'
          : 'Microphone recording is not supported in this browser. Please type your question below.',
      );
      inputRef.current?.focus();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;

      // Audio volume meter
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const buf = new Uint8Array(analyser.frequencyBinCount);

        const updateMeter = () => {
          analyser.getByteFrequencyData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i];
          const avg = sum / buf.length;
          setAudioLevel(Math.min(100, Math.round((avg / 90) * 100)));
          levelRafRef.current = requestAnimationFrame(updateMeter);
        };
        updateMeter();
      }

      // Optional non-blocking Web Speech live caption preview
      const SpeechRec =
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRec) {
        try {
          const rec = new SpeechRec();
          rec.lang = user.language === 'ta' ? 'ta-IN' : 'en-IN';
          rec.interimResults = true;
          rec.continuous = true;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          rec.onresult = (evt: any) => {
            let text = '';
            for (let i = 0; i < evt.results.length; i++) {
              text += evt.results[i][0].transcript + ' ';
            }
            const caption = text.trim();
            liveCaptionRef.current = caption;
            setLiveCaption(caption);
          };
          rec.onerror = () => {
            // Silent ignore — cloud Gemini STT is primary!
          };
          rec.start();
          speechPreviewRef.current = rec;
        } catch {
          // Ignore optional preview errors
        }
      }

      const mimeType = pickSupportedAudioMime();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 24000 })
        : new MediaRecorder(stream, { audioBitsPerSecond: 24000 });
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        const recordedMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: recordedMime });
        cleanupAudioCapture();

        if (blob.size < 800) {
          setErrorBanner(
            user.language === 'ta'
              ? 'குரல் பதிவாகவில்லை. மைக் பட்டனை அழுத்தி தெளிவாகப் பேசுங்கள்.'
              : 'No voice audio captured. Tap the microphone and speak clearly.',
          );
          setPhase('ready');
          return;
        }

        setPhase('processing');
        try {
          const audioBase64 = await blobToBase64(blob);
          const sttData = await postApiJson<{
            transcript?: string;
            empty?: boolean;
            error?: string;
          }>('/api/voice/transcribe', {
            audioBase64,
            mimeType: recordedMime,
            preferredLanguage: user.language,
          });

          const finalTranscript = (sttData.transcript || liveCaptionRef.current || '').trim();
          liveCaptionRef.current = '';
          setLiveCaption('');

          if (!finalTranscript || sttData.empty) {
            setErrorBanner(
              user.language === 'ta'
                ? 'பேச்சு தெளிவாகக் கேட்கவில்லை. தயவுசெய்து மீண்டும் பேசவும் அல்லது கீழே தட்டச்சு செய்யவும்.'
                : 'Could not hear speech clearly. Please try again or type your question below.',
            );
            setPhase('ready');
            return;
          }

          await sendToAssistant(finalTranscript, true);
        } catch (err) {
          const fallbackPreview = liveCaptionRef.current.trim();
          liveCaptionRef.current = '';
          setLiveCaption('');
          if (fallbackPreview) {
            await sendToAssistant(fallbackPreview, true);
            return;
          }
          const rawMsg = err instanceof Error ? err.message : '';
          const friendlyMsg =
            err instanceof ApiRequestError && err.isHtmlResponse
              ? user.language === 'ta'
                ? 'குரல் சேவையகம் தற்போது மறுதொடக்கம் ஆகிறது. சில வினாடிகள் கழித்து மீண்டும் பேசவும் அல்லது கீழே தட்டச்சு செய்யவும்.'
                : 'Voice server is temporarily unavailable or restarting. Please try again in a few seconds or type below.'
              : rawMsg.includes('503') ||
                  rawMsg.toLowerCase().includes('high traffic') ||
                  rawMsg.toLowerCase().includes('high demand')
                ? user.language === 'ta'
                  ? 'குரல் சேவையில் தற்போது அதிக பயனர்கள் உள்ளனர். தயவுசெய்து சில வினாடிகள் கழித்து மீண்டும் பேசவும் அல்லது கீழே தட்டச்சு செய்யவும்.'
                  : 'Voice AI service is temporarily busy. Please try again in a few seconds or type below.'
                : rawMsg || 'Could not transcribe voice. Please check your connection or type below.';
          setErrorBanner(friendlyMsg);
          setPhase('ready');
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setPhase('listening');
    } catch (err) {
      cleanupAudioCapture();
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setErrorBanner(
          user.language === 'ta'
            ? 'மைக்ரோஃபோன் அனுமதி மறுக்கப்பட்டது. உலாவி அமைப்பில் மைக்ரோஃபோனை அனுமதிக்கவும் அல்லது கீழே தட்டச்சு செய்யவும்.'
            : 'Microphone permission was denied. Allow microphone access in browser settings or type below.',
        );
      } else if (errName === 'NotFoundError') {
        setErrorBanner(
          user.language === 'ta'
            ? 'மைக்ரோஃபோன் சாதனம் கிடைக்கவில்லை. கீழே உள்ள உரைப் பெட்டியில் தட்டச்சு செய்யவும்.'
            : 'No microphone hardware found on this device. Please type your message below.',
        );
      } else {
        setErrorBanner(
          err instanceof Error ? err.message : 'Unable to access microphone. Please type below.',
        );
      }
      inputRef.current?.focus();
      setPhase('ready');
    }
  }

  function stopVoiceCapture() {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      cleanupAudioCapture();
      setPhase('ready');
    }
  }

  function handleMicPress() {
    if (phase === 'listening') {
      stopVoiceCapture();
    } else if (phase === 'processing') {
      return;
    } else {
      void startVoiceCapture();
    }
  }

  const stateTitle =
    phase === 'listening'
      ? t.voiceListening
      : phase === 'processing'
        ? t.voiceProcessing
        : phase === 'responding'
          ? t.voiceResponding
          : t.voiceReady;

  const micActionLabel =
    phase === 'listening'
      ? t.tapToStop
      : phase === 'responding'
        ? t.tapToInterrupt
        : t.tapToSpeak;

  const isFamily = user.role === 'family';
  const rawSamplePrompts = user.language === 'ta' ? SAMPLE_PROMPTS_TA : SAMPLE_PROMPTS_EN;
  const samplePrompts = isFamily
    ? rawSamplePrompts.filter(
        (p) =>
          !p.includes('மெசேஜ்') &&
          !p.includes('அவசர') &&
          !p.toLowerCase().includes('message') &&
          !p.toLowerCase().includes('sos'),
      )
    : rawSamplePrompts;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left/Top Voice Stage */}
      <section className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0f6b73] dark:text-teal-400">
              {user.language === 'ta' ? 'தமிழ் & English குரல் AI' : 'Tamil & English Voice AI'}
            </p>
            <h2 className="text-2xl font-display font-semibold mt-1">{stateTitle}</h2>
          </div>

          <button
            type="button"
            onClick={() =>
              void updateUserProfileSettings(user.uid, { ttsEnabled: !user.ttsEnabled })
            }
            className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium inline-flex items-center gap-2 hover:bg-slate-50 dark:hover:bg-slate-800"
            title="Toggle automatic voice replies"
          >
            {user.ttsEnabled ? (
              <>
                <Volume2 className="w-4 h-4 text-[#0f6b73]" />
                <span>{user.language === 'ta' ? 'குரல் பதில்' : 'Auto Speak'}</span>
              </>
            ) : (
              <>
                <VolumeX className="w-4 h-4 text-slate-400" />
                <span>{user.language === 'ta' ? 'மௌனம்' : 'Muted'}</span>
              </>
            )}
          </button>
        </div>

        {/* Central Elderly-Friendly Large Mic Button */}
        <div className="flex flex-col items-center justify-center py-4 space-y-4">
          <button
            type="button"
            onClick={handleMicPress}
            disabled={phase === 'processing'}
            aria-label={micActionLabel}
            className={`w-32 h-32 rounded-full flex flex-col items-center justify-center gap-1.5 font-semibold text-white shadow-lg transition-transform active:scale-95 focus:outline-none focus:ring-4 ${
              phase === 'listening'
                ? 'bg-red-600 hover:bg-red-700 focus:ring-red-300 animate-pulse'
                : phase === 'processing'
                  ? 'bg-amber-600 cursor-wait focus:ring-amber-300'
                  : phase === 'responding'
                    ? 'bg-[#c77a1a] hover:bg-[#b26c14] focus:ring-amber-300'
                    : 'bg-[#0f6b73] hover:bg-[#0c565d] focus:ring-teal-300'
            }`}
          >
            {phase === 'listening' ? (
              <MicOff className="w-10 h-10" />
            ) : phase === 'processing' ? (
              <Loader2 className="w-10 h-10 animate-spin" />
            ) : (
              <Mic className="w-10 h-10" />
            )}
            <span className="text-xs px-2 text-center leading-tight">{micActionLabel}</span>
          </button>

          {/* Audio Level Bar during Listening */}
          {phase === 'listening' && (
            <div className="w-full max-w-xs space-y-2">
              <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-red-500 transition-all duration-100"
                  style={{ width: `${Math.max(8, audioLevel)}%` }}
                />
              </div>
              {liveCaption && (
                <p className="text-sm text-center text-slate-600 dark:text-slate-300 italic">
                  “{liveCaption}”
                </p>
              )}
            </div>
          )}
        </div>

        {/* TTS Playback Controls */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4] dark:bg-[#0f191d] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {user.language === 'ta' ? 'குரல் கட்டுப்பாடு (TTS)' : 'Voice Playback Controls'}
            </span>
            <select
              aria-label="Voice Selection"
              value={user.ttsVoice || 'Kore'}
              onChange={(e) =>
                void updateUserProfileSettings(user.uid, { ttsVoice: e.target.value as TtsVoice })
              }
              className="text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#142226] px-2.5 py-1.5"
            >
              {VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!speakingMessageText && chatHistory.filter((m) => m.role === 'assistant').length === 0}
              onClick={() => {
                if (phase === 'responding') {
                  pauseOrResumePlayback();
                } else {
                  const lastAssistant = [...chatHistory]
                    .reverse()
                    .find((m) => m.role === 'assistant');
                  if (lastAssistant) {
                    void speakText(lastAssistant.text, lastAssistant.language);
                  }
                }
              }}
              className="min-h-[44px] flex-1 px-4 rounded-xl bg-[#0f6b73] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-40"
            >
              {phase === 'responding' && !isAudioPaused ? (
                <>
                  <Pause className="w-4 h-4" />
                  {t.pauseAudio}
                </>
              ) : phase === 'responding' && isAudioPaused ? (
                <>
                  <Play className="w-4 h-4" />
                  {t.resumeAudio}
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  {t.playAudio}
                </>
              )}
            </button>

            <button
              type="button"
              disabled={phase !== 'responding'}
              onClick={stopPlayback}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-40"
            >
              <Square className="w-4 h-4" />
              {t.stopAudio}
            </button>
          </div>
        </div>

        {errorBanner && (
          <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3.5 text-sm text-red-700 dark:text-red-300 flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{errorBanner}</span>
          </div>
        )}

        {/* Natural Tamil / English Sample Prompts */}
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {user.language === 'ta'
              ? 'உதாரணக் கேள்விகள் (எதை வேண்டுமானாலும் இயல்பாகக் கேட்கலாம்)'
              : 'Try Asking Naturally'}
          </p>
          <div className="flex flex-wrap gap-2">
            {samplePrompts.slice(0, 8).map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={phase === 'processing'}
                onClick={() => void sendToAssistant(prompt, user.ttsEnabled)}
                className="text-left text-xs px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] hover:border-[#0f6b73] transition-colors"
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Right Conversation Thread + Text Fallback */}
      <section className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] flex flex-col h-[640px]">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-base">
              {user.language === 'ta' ? 'உரையாடல் பதிவு' : 'Care Conversation'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {snapshot.elderName} · Tamil, English & Tanglish
            </p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {chatHistory.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 space-y-3 text-slate-500 dark:text-slate-400">
              <Volume2 className="w-10 h-10 text-[#0f6b73]/60" />
              <p className="text-base font-medium text-slate-700 dark:text-slate-200">
                {user.language === 'ta'
                  ? isFamily
                    ? 'வணக்கம்! மருந்துகள், BP, சர்க்கரை, உணவு அல்லது தண்ணீர் விவரங்களைத் தமிழில் கேட்கலாம்.'
                    : 'வணக்கம்! மருந்துகள், BP, சர்க்கரை, தண்ணீர் அல்லது குடும்பத்திற்கு செய்தி அனுப்ப தமிழில் பேசுங்கள்.'
                  : isFamily
                    ? 'Hello! Speak or type in Tamil, English, or Tanglish about medicines, BP/sugar, meals, water, or appointments.'
                    : 'Hello! Speak or type in Tamil, English, or Tanglish about medicines, BP/sugar, water, or family messages.'}
              </p>
            </div>
          ) : (
            chatHistory.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.role === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-3 text-base leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-[#0f6b73] text-white'
                      : 'bg-[#faf8f4] dark:bg-[#0f191d] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.text}</p>
                  {msg.actionSummary && (
                    <p className="mt-2 pt-2 border-t border-slate-200/60 dark:border-slate-700 text-xs font-medium text-[#0f6b73] dark:text-teal-300">
                      {msg.actionSummary}
                    </p>
                  )}
                </div>
                {msg.role === 'assistant' && (
                  <button
                    type="button"
                    onClick={() => void speakText(msg.text, msg.language)}
                    className="mt-1.5 px-2.5 py-1 text-xs font-medium text-[#0f6b73] dark:text-teal-400 inline-flex items-center gap-1 hover:underline"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {t.playAudio}
                  </button>
                )}
              </div>
            ))
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Inline Agent Confirmation / Approval Queue */}
        {pendingApprovals.length > 0 && (
          <div className="px-4 py-3 border-t border-sky-200 dark:border-sky-900 bg-sky-50/90 dark:bg-sky-950/30 space-y-2">
            {pendingApprovals.map((app) => (
              <div
                key={app.approvalId}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-semibold text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>{app.actionTitle}</span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">{app.actionSummary}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={approvalBusyId === app.approvalId}
                    onClick={() => void handleInlineApproval(app.approvalId, 'approved')}
                    className="min-h-[36px] px-3 rounded-lg bg-[#0f6b73] text-white font-semibold inline-flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{user.language === 'ta' ? 'உறுதிப்படுத்து' : 'Confirm'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={approvalBusyId === app.approvalId}
                    onClick={() => void handleInlineApproval(app.approvalId, 'rejected')}
                    className="min-h-[36px] px-3 rounded-lg border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 font-semibold inline-flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>{user.language === 'ta' ? 'வேண்டாம்' : 'Decline'}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Accessible Text Input Fallback */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const val = inputText.trim();
            if (!val || phase === 'processing') return;
            setInputText('');
            void sendToAssistant(val, user.ttsEnabled);
          }}
          className="p-4 border-t border-slate-200 dark:border-slate-800 flex gap-2.5"
        >
          <input
            ref={inputRef}
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={t.typeFallbackPlaceholder}
            className="flex-1 min-h-[48px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] text-base focus:outline-none focus:border-[#0f6b73]"
          />
          <button
            type="submit"
            disabled={!inputText.trim() || phase === 'processing'}
            className="min-h-[48px] px-5 rounded-xl bg-[#0f6b73] text-white font-semibold inline-flex items-center gap-2 disabled:opacity-40 hover:bg-[#0c565d]"
          >
            <Send className="w-4 h-4" />
            <span>{t.send}</span>
          </button>
        </form>
      </section>
    </div>
  );
};
