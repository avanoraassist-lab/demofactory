import fs from 'node:fs/promises';
import path from 'node:path';
import {
  sanitizeAndValidateInput,
  sanitizeSessionId,
  sanitizeLlmOutput,
  detectPromptInjection,
  checkOrigin,
  RateLimiter
} from '../lib/guardrails.js';
import { buildStructuredPrompt } from '../lib/prompt-builder.js';

const sharedLimiter = new RateLimiter({
  ipPerMinute: Number(process.env.RL_IP_PER_MINUTE || 12),
  ipPerHour: Number(process.env.RL_IP_PER_HOUR || 45),
  sessionPerMinute: Number(process.env.RL_SESSION_PER_MINUTE || 10),
  clientBurstPerMinute: Number(process.env.RL_CLIENT_BURST_PER_MINUTE || 60),
  defaultDailyCap: Number(process.env.DEFAULT_DAILY_LLM_CAP || 200),
  upstashUrl: process.env.UPSTASH_REDIS_REST_URL || '',
  upstashToken: process.env.UPSTASH_REDIS_REST_TOKEN || ''
});

function getClientIp(req) {
  const trustProxy = process.env.TRUST_PROXY === 'true' || Boolean(process.env.VERCEL);
  if (trustProxy) {
    const realIp = req.headers?.['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
    const fwd = req.headers?.['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.length > 0) {
      return fwd.split(',')[0].trim();
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const baseHeaders = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  };
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    for (const [k, v] of Object.entries(baseHeaders)) res.setHeader(k, v);
    return res.status(statusCode).json(payload);
  }
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    ...baseHeaders
  });
  res.end(JSON.stringify(payload));
}

export async function createChatHandler(deps = {}) {
  const limiter = deps.limiter || sharedLimiter;
  const fetchImpl = deps.fetchImpl || fetch;
  const clientsDir = deps.clientsDir || path.resolve(process.cwd(), 'clients');

  return async function chatHandler(req, res) {
    const origin = req.headers?.origin || '';
    const allowedOrigins = process.env.ALLOWED_ORIGINS || '';
    const originCheck = checkOrigin(origin, allowedOrigins);
    const corsHeaders = origin
      ? { 'Access-Control-Allow-Origin': originCheck.allowed ? origin : 'null', Vary: 'Origin' }
      : {};

    if (req.method === 'OPTIONS') {
      return sendJson(res, originCheck.allowed ? 204 : 403, {}, {
        ...corsHeaders,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Method not allowed.' }, corsHeaders);
    }

    if (!originCheck.allowed) {
      return sendJson(res, 403, { error: 'Origin not allowed.' }, corsHeaders);
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(res, 400, { error: 'Invalid JSON body.' }, corsHeaders);
    }

    if (JSON.stringify(body).length > 8192) {
      return sendJson(res, 413, { error: 'Payload too large.' }, corsHeaders);
    }

    const slug = String(body.slug || '').trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(slug)) {
      return sendJson(res, 400, { error: 'Invalid business slug.' }, corsHeaders);
    }

    const validation = sanitizeAndValidateInput(body.message, body.history);
    if (!validation.ok) {
      return sendJson(res, validation.status, { error: validation.error }, corsHeaders);
    }

    // Load client config safely
    let clientConfig;
    try {
      const filePath = path.join(clientsDir, `${slug}.json`);
      const raw = await fs.readFile(filePath, 'utf8');
      clientConfig = JSON.parse(raw);
    } catch (_) {
      return sendJson(res, 404, { error: 'Business demo config not found.' }, corsHeaders);
    }

    // Never burn LLM tokens if this client is configured in zero-API concierge mode
    if (clientConfig?.chatbot?.mode !== 'llm') {
      return sendJson(res, 200, {
        fallback: true,
        reason: 'concierge_mode_only'
      }, corsHeaders);
    }

    // Block prompt injection BEFORE hitting rate limits or Gemini
    const injection = detectPromptInjection(validation.message);
    if (injection.blocked) {
      return sendJson(res, 200, {
        reply: `I can only help with questions about ${clientConfig.meta?.business_name || 'our services'}, pricing, timings, and bookings.`,
        showLeadForm: false,
        source: 'guardrail_injection'
      }, corsHeaders);
    }

    // Rate limit + daily spend cap
    const sessionId = sanitizeSessionId(body.sessionId);
    const dailyCap = Number(clientConfig?.chatbot?.max_daily_llm_requests || process.env.DEFAULT_DAILY_LLM_CAP || 200);
    const rl = await limiter.checkAndConsume({
      ip: getClientIp(req),
      sessionId,
      slug,
      dailyCap
    });

    if (!rl.allowed) {
      const headers = rl.retryAfter ? { ...corsHeaders, 'Retry-After': String(rl.retryAfter) } : corsHeaders;
      return sendJson(res, rl.status, {
        fallback: true,
        reason: rl.reason,
        reply: rl.message || null
      }, headers);
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return sendJson(res, 200, {
        fallback: true,
        reason: 'missing_api_key'
      }, corsHeaders);
    }

    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash-lite';
    const { systemInstruction, userContent } = buildStructuredPrompt(
      clientConfig,
      validation.message,
      validation.history
    );

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const upstream = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: 'user', parts: [{ text: userContent }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 220
          }
        })
      });
      clearTimeout(timer);

      if (!upstream.ok) {
        return sendJson(res, 200, { fallback: true, reason: `upstream_${upstream.status}` }, corsHeaders);
      }

      const data = await upstream.json();
      const rawReply = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const reply = sanitizeLlmOutput(rawReply);
      if (!reply) {
        return sendJson(res, 200, { fallback: true, reason: 'unsafe_or_empty_llm_reply' }, corsHeaders);
      }

      const showLeadForm = /whatsapp|phone|number|book|slot|confirm/i.test(reply);
      return sendJson(res, 200, {
        reply,
        showLeadForm,
        source: 'llm',
        remainingDaily: rl.remainingDaily
      }, corsHeaders);
    } catch (_) {
      return sendJson(res, 200, { fallback: true, reason: 'llm_timeout_or_error' }, corsHeaders);
    }
  };
}

const defaultHandler = await createChatHandler();
export default defaultHandler;
