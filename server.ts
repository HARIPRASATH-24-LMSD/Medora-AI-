import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { type AuthenticatedRequest, requireFirebaseAuth } from './server/auth.ts';
import {
  synthesizeSpeechWithGemini,
  transcribeAudioWithGemini,
} from './server/agents/geminiClient.ts';
import {
  continueAfterClientCommits,
  getMonitorSnapshot,
  markBufferedEventsAcked,
  orchestrateUserRequest,
  resolveApprovalAndResume,
  subscribeToMonitorStream,
} from './server/agents/orchestrator.ts';
import {
  type CareEventType,
  dispatchCareEvent,
  registerWorkspaceForMonitoring,
  startCareScheduler,
} from './server/agents/scheduler.ts';
import { dispatchExternalFamilyAlert } from './server/notifyWebhook.ts';
import type { AgentTriggerSource, AppLanguage, CareSnapshot, UserRole } from './src/types/medora.ts';

const elderAuthorizedUids = new Map<string, Set<string>>();

function recordAuthorizedBindings(elderId: string, uid: string, snapshot?: CareSnapshot): void {
  if (!elderId) return;
  let set = elderAuthorizedUids.get(elderId);
  if (!set) {
    set = new Set<string>([elderId]);
    elderAuthorizedUids.set(elderId, set);
  }
  if (uid === elderId) {
    set.add(uid);
  }
  if (snapshot?.linkedFamily) {
    for (const link of snapshot.linkedFamily) {
      if (link.status === 'active' && link.familyUid) {
        set.add(link.familyUid);
      }
    }
  }
}

function isAuthorizedForElder(elderId: string, uid: string, snapshot?: CareSnapshot): boolean {
  if (!elderId || !uid) return false;
  if (elderId === uid) return true;
  if (snapshot?.linkedFamily?.some((l) => l.status === 'active' && l.familyUid === uid)) {
    return true;
  }
  return elderAuthorizedUids.get(elderId)?.has(uid) ?? false;
}

function formatServerError(err: unknown, fallback: string): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err || fallback);
  const lower = raw.toLowerCase();
  if (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('429') ||
    lower.includes('resource_exhausted')
  ) {
    return {
      status: 503,
      message: 'AI service is experiencing temporary high traffic. Please try again in a few seconds.',
    };
  }
  return { status: 500, message: raw || fallback };
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT || 3000);

  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'MEDORA AI Multi-Agent Server',
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY',
      ),
      externalWebhookConfigured: Boolean(process.env.FAMILY_ALERT_WEBHOOK_URL),
      whatsappConfigured: Boolean(
        process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID,
      ),
    });
  });

  // Cloud Speech-to-Text (Tamil ta-IN, English en-IN, Tanglish)
  app.post('/api/voice/transcribe', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { audioBase64, mimeType, preferredLanguage } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        preferredLanguage?: AppLanguage;
      };

      if (!audioBase64 || typeof audioBase64 !== 'string') {
        res.status(400).json({ error: 'Missing audioBase64 payload.' });
        return;
      }

      if (audioBase64.length > 14_000_000) {
        res.status(413).json({ error: 'Audio recording exceeds maximum allowed size.' });
        return;
      }

      const result = await transcribeAudioWithGemini({
        audioBase64,
        mimeType: typeof mimeType === 'string' ? mimeType : 'audio/webm',
        preferredLanguage: preferredLanguage === 'en' ? 'en' : 'ta',
      });

      res.json(result);
    } catch (err) {
      const formatted = formatServerError(err, 'Transcription failed.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Cloud Text-to-Speech (Tamil & English)
  app.post('/api/voice/tts', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { text, language, voiceName } = req.body as {
        text?: string;
        language?: AppLanguage;
        voiceName?: string;
      };

      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Missing text to synthesize.' });
        return;
      }

      const result = await synthesizeSpeechWithGemini({
        text,
        language: language === 'en' ? 'en' : 'ta',
        voiceName,
      });

      res.json(result);
    } catch (err) {
      const formatted = formatServerError(err, 'Text-to-speech failed.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Multi-Agent Central Orchestrator Endpoint
  app.post('/api/agents/orchestrate', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.authUser?.uid;
      if (!uid) {
        res.status(401).json({ error: 'Unauthorized.' });
        return;
      }

      const { message, history, snapshot, preferredLanguage, triggerSource } = req.body as {
        message?: string;
        history?: Array<{ role: 'user' | 'assistant'; text: string }>;
        snapshot?: CareSnapshot;
        preferredLanguage?: AppLanguage;
        triggerSource?: AgentTriggerSource;
      };

      if (!message || typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'Message text is required.' });
        return;
      }
      if (!snapshot || typeof snapshot !== 'object') {
        res.status(400).json({ error: 'Care snapshot context is required.' });
        return;
      }

      const elderId = snapshot.elderId || snapshot.workspace?.elderId || uid;
      if (!isAuthorizedForElder(elderId, uid, snapshot)) {
        res.status(403).json({ error: 'Access denied for this elder workspace.' });
        return;
      }
      recordAuthorizedBindings(elderId, uid, snapshot);
      registerWorkspaceForMonitoring(elderId, uid, snapshot);

      const result = await orchestrateUserRequest({
        uid,
        userMessage: message.trim().slice(0, 2000),
        history: Array.isArray(history) ? history : [],
        snapshot,
        preferredLanguage: preferredLanguage === 'en' ? 'en' : 'ta',
        triggerSource: triggerSource || 'user_request',
      });

      res.json(result);
    } catch (err) {
      const formatted = formatServerError(err, 'Multi-agent orchestration failed.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Confirm Client Firestore Commits back to Orchestrator
  app.post('/api/agents/tool-result', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.authUser?.uid;
      if (!uid) {
        res.status(401).json({ error: 'Unauthorized.' });
        return;
      }

      const { sessionTurnId, toolResults } = req.body as {
        sessionTurnId?: string;
        toolResults?: Array<{ id: string; name: string; response: Record<string, unknown> }>;
      };

      if (!sessionTurnId || !Array.isArray(toolResults)) {
        res.status(400).json({ error: 'sessionTurnId and toolResults are required.' });
        return;
      }

      const result = await continueAfterClientCommits({
        uid,
        sessionTurnId,
        toolResults,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatServerError(err, 'Agent commit verification failed.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Approve or Reject Pending Agent Action
  app.post('/api/agents/approve', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.authUser?.uid;
      if (!uid) {
        res.status(401).json({ error: 'Unauthorized.' });
        return;
      }

      const { approvalId, decision, snapshot } = req.body as {
        approvalId?: string;
        decision?: 'approved' | 'rejected';
        snapshot?: CareSnapshot;
      };

      if (!approvalId || (decision !== 'approved' && decision !== 'rejected') || !snapshot) {
        res.status(400).json({ error: 'approvalId, decision (approved|rejected), and snapshot are required.' });
        return;
      }

      const elderId = snapshot.elderId || snapshot.workspace?.elderId || uid;
      if (!isAuthorizedForElder(elderId, uid, snapshot)) {
        res.status(403).json({ error: 'Access denied for this elder workspace.' });
        return;
      }

      const userRole: UserRole = snapshot.userRole === 'family' ? 'family' : 'elder';
      const result = await resolveApprovalAndResume({
        uid,
        elderId,
        userRole,
        approvalId,
        decision,
        snapshot,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatServerError(err, 'Approval execution failed.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Event-Driven Agent Workflow Trigger
  app.post('/api/agents/events', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.authUser?.uid;
      if (!uid) {
        res.status(401).json({ error: 'Unauthorized.' });
        return;
      }

      const { eventType, snapshot, payload } = req.body as {
        eventType?: CareEventType;
        snapshot?: CareSnapshot;
        payload?: Record<string, unknown>;
      };

      if (!eventType || !snapshot) {
        res.status(400).json({ error: 'eventType and snapshot are required.' });
        return;
      }

      const elderId = snapshot.elderId || snapshot.workspace?.elderId || uid;
      if (!isAuthorizedForElder(elderId, uid, snapshot)) {
        res.status(403).json({ error: 'Access denied for this elder workspace.' });
        return;
      }
      recordAuthorizedBindings(elderId, uid, snapshot);
      registerWorkspaceForMonitoring(elderId, uid, snapshot);

      const result = await dispatchCareEvent({
        uid,
        elderId,
        eventType,
        snapshot,
        payload,
      });

      res.json({ deduplicated: result === null, result });
    } catch (err) {
      const formatted = formatServerError(err, 'Event dispatch failed.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Sync Workspace Context with Background Scheduler + Retrieve Buffered Background Events
  app.post('/api/agents/sync-workspace', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.authUser?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const { snapshot } = req.body as { snapshot?: CareSnapshot };
    if (!snapshot || typeof snapshot !== 'object') {
      res.status(400).json({ error: 'Care snapshot is required.' });
      return;
    }

    const elderId = snapshot.elderId || snapshot.workspace?.elderId || uid;
    if (!isAuthorizedForElder(elderId, uid, snapshot)) {
      res.status(403).json({ error: 'Access denied for this elder workspace.' });
      return;
    }

    recordAuthorizedBindings(elderId, uid, snapshot);
    registerWorkspaceForMonitoring(elderId, uid, snapshot);

    const monitor = getMonitorSnapshot(elderId);
    res.json({
      ok: true,
      elderId,
      bufferedEvents: monitor.bufferedEvents,
      schedulerStats: monitor.schedulerStats,
    });
  });

  // Acknowledge Committed Background Scheduler Events
  app.post('/api/agents/ack-events', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.authUser?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const { elderId, eventIds } = req.body as { elderId?: string; eventIds?: string[] };
    const targetElder = elderId || uid;
    if (!isAuthorizedForElder(targetElder, uid)) {
      res.status(403).json({ error: 'Access denied for this elder workspace.' });
      return;
    }
    if (Array.isArray(eventIds) && eventIds.length > 0) {
      markBufferedEventsAcked(targetElder, eventIds);
    }
    res.json({ ok: true });
  });

  // Real-Time Agent Monitor Snapshot
  app.get('/api/agents/monitor', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.authUser?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const elderId =
      typeof req.query.elderId === 'string' && req.query.elderId.trim()
        ? req.query.elderId.trim()
        : uid;

    if (!isAuthorizedForElder(elderId, uid)) {
      res.status(403).json({ error: 'Access denied for this elder workspace.' });
      return;
    }
    res.json(getMonitorSnapshot(elderId));
  });

  // Real-Time SSE Stream for Live Agent Activity Monitor
  app.get('/api/agents/stream', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const uid = req.authUser?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const elderId =
      typeof req.query.elderId === 'string' && req.query.elderId.trim()
        ? req.query.elderId.trim()
        : uid;

    if (!isAuthorizedForElder(elderId, uid)) {
      res.status(403).json({ error: 'Access denied for this elder workspace.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload: ReturnType<typeof getMonitorSnapshot>) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent(getMonitorSnapshot(elderId));
    const unsubscribe = subscribeToMonitorStream(elderId, sendEvent);
    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // Backward-compatible Voice Assistant Chat Routes (Delegated to Multi-Agent Orchestrator)
  app.post('/api/assistant/chat', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.authUser?.uid;
      if (!uid) {
        res.status(401).json({ error: 'Unauthorized.' });
        return;
      }

      const { message, history, snapshot, preferredLanguage } = req.body as {
        message?: string;
        history?: Array<{ role: 'user' | 'assistant'; text: string }>;
        snapshot?: CareSnapshot;
        preferredLanguage?: AppLanguage;
      };

      if (!message || typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'Message text is required.' });
        return;
      }

      if (!snapshot || typeof snapshot !== 'object') {
        res.status(400).json({ error: 'Care snapshot context is required.' });
        return;
      }

      const elderId = snapshot.elderId || snapshot.workspace?.elderId || uid;
      recordAuthorizedBindings(elderId, uid, snapshot);
      registerWorkspaceForMonitoring(elderId, uid, snapshot);

      const result = await orchestrateUserRequest({
        uid,
        userMessage: message.trim().slice(0, 2000),
        history: Array.isArray(history) ? history : [],
        snapshot,
        preferredLanguage: preferredLanguage === 'en' ? 'en' : 'ta',
        triggerSource: 'voice',
      });

      res.json(result);
    } catch (err) {
      const formatted = formatServerError(err, 'Assistant request failed.');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post(
    '/api/assistant/tool-result',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const uid = req.authUser?.uid;
        if (!uid) {
          res.status(401).json({ error: 'Unauthorized.' });
          return;
        }

        const { sessionTurnId, toolResults } = req.body as {
          sessionTurnId?: string;
          toolResults?: Array<{ id: string; name: string; response: Record<string, unknown> }>;
        };

        if (!sessionTurnId || !Array.isArray(toolResults)) {
          res.status(400).json({ error: 'sessionTurnId and toolResults are required.' });
          return;
        }

        const result = await continueAfterClientCommits({
          uid,
          sessionTurnId,
          toolResults,
        });

        res.json(result);
      } catch (err) {
        const formatted = formatServerError(err, 'Assistant confirmation failed.');
        res.status(formatted.status).json({ error: formatted.message });
      }
    },
  );

  // Optional External Family & WhatsApp Alert Relay
  app.post('/api/alerts/relay', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { elderId, elderName, severity, message, senderName, recipientPhone, recipientName } =
        req.body as {
          elderId?: string;
          elderName?: string;
          severity?: 'sos' | 'health_warning' | 'family_message';
          message?: string;
          senderName?: string;
          recipientPhone?: string;
          recipientName?: string;
        };

      if (!elderId || !message) {
        res.status(400).json({ error: 'elderId and message are required.' });
        return;
      }

      const relayResult = await dispatchExternalFamilyAlert({
        elderId,
        elderName: elderName || 'Elder',
        severity: severity || 'family_message',
        message,
        senderName: senderName || req.authUser?.name || 'User',
        recipientPhone: typeof recipientPhone === 'string' ? recipientPhone : undefined,
        recipientName: typeof recipientName === 'string' ? recipientName : undefined,
      });

      res.json(relayResult);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Alert relay error.';
      res.status(500).json({ error: message });
    }
  });

  // Ensure unmatched /api/* routes return JSON instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Ensure Express body-parser or middleware errors on /api/* return JSON, never HTML
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (req.path.startsWith('/api')) {
        const status =
          typeof err === 'object' &&
          err !== null &&
          'status' in err &&
          typeof (err as { status?: unknown }).status === 'number'
            ? (err as { status: number }).status
            : 500;
        const message = err instanceof Error ? err.message : 'Unexpected server error.';
        res.status(status).json({ error: message });
        return;
      }
      next(err);
    },
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    startCareScheduler(30_000);
    console.log(`MEDORA AI Multi-Agent server listening on port ${port} (background scheduler active)`);
  });
}

startServer();
