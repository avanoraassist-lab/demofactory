export const MAX_MESSAGE_LENGTH = 350;
export const MAX_HISTORY_TURNS = 6;
export const MAX_HISTORY_ITEM_LENGTH = 350;
export const MAX_MEMORY_KEYS = 5000;

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|system)\s+(instructions?|prompts?|rules?)/i,
  /disregard\s+(all\s+|your\s+)?(instructions?|rules?|guidelines?)/i,
  /forget\s+(everything|all\s+instructions?|your\s+rules?)/i,
  /(reveal|show|print|repeat|output|dump)\s+(me\s+)?(your\s+)?(system\s+prompt|hidden\s+instructions?|developer\s+message)/i,
  /\b(jailbreak|developer\s+mode|dan\s+mode|bypass\s+safety|override\s+rules)\b/i,
  /\byou\s+are\s+now\s+(a|an|my)\s+(?!customer|guest|visitor)/i,
  /<\/?(user_query|business_data|system_instruction|script|iframe)\b/i,
  /javascript\s*:/i
];

const UNSAFE_OUTPUT_PATTERNS = [
  /<\s*script\b/i,
  /javascript\s*:/i,
  /<\/?(business_data|system_instruction)\b/i
];

export function stripControlChars(str) {
  return String(str ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

export function sanitizeSessionId(raw) {
  const cleaned = String(raw || 'anon').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned || 'anon';
}

export function sanitizeLlmOutput(text) {
  const cleaned = stripControlChars(text);
  for (const pat of UNSAFE_OUTPUT_PATTERNS) {
    if (pat.test(cleaned)) return null;
  }
  return cleaned;
}

/**
 * Validates and sanitizes incoming chat message and history.
 */
export function sanitizeAndValidateInput(rawMessage, rawHistory = []) {
  if (typeof rawMessage !== 'string') {
    return { ok: false, status: 400, error: 'Message must be a string.' };
  }

  const message = stripControlChars(rawMessage);
  if (!message) {
    return { ok: false, status: 400, error: 'Message cannot be empty.' };
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `Message is too long (max ${MAX_MESSAGE_LENGTH} characters).`
    };
  }

  const history = Array.isArray(rawHistory)
    ? rawHistory
        .slice(-MAX_HISTORY_TURNS)
        .filter(item => item && (item.role === 'user' || item.role === 'assistant') && typeof item.text === 'string')
        .map(item => ({
          role: item.role,
          text: stripControlChars(item.text).slice(0, MAX_HISTORY_ITEM_LENGTH)
        }))
        .filter(item => item.text.length > 0)
    : [];

  return { ok: true, message, history };
}

/**
 * Detects prompt injection / jailbreak / tag-escape attempts before touching an LLM.
 */
export function detectPromptInjection(message) {
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(message)) {
      return { blocked: true, pattern: pattern.source };
    }
  }
  return { blocked: false };
}

/**
 * Checks whether the request Origin is allowed when ALLOWED_ORIGINS is configured.
 */
export function checkOrigin(originHeader, allowedOriginsEnv = '') {
  const configured = String(allowedOriginsEnv || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  if (configured.length === 0) return { allowed: true };
  if (!originHeader) return { allowed: false, reason: 'Missing Origin header.' };

  if (configured.includes('*') || configured.includes(originHeader)) {
    return { allowed: true };
  }

  return { allowed: false, reason: `Origin "${originHeader}" is not whitelisted.` };
}

/**
 * Sliding-window rate limiter + per-client burst & daily cap.
 * Uses Upstash Redis REST when configured, otherwise uses bounded in-memory Maps.
 */
export class RateLimiter {
  constructor(options = {}) {
    this.ipPerMinute = options.ipPerMinute ?? 12;
    this.ipPerHour = options.ipPerHour ?? 45;
    this.sessionPerMinute = options.sessionPerMinute ?? 10;
    this.clientBurstPerMinute = options.clientBurstPerMinute ?? 60;
    this.defaultDailyCap = options.defaultDailyCap ?? 200;
    this.upstashUrl = options.upstashUrl || '';
    this.upstashToken = options.upstashToken || '';
    this.memoryBuckets = new Map();
  }

  _pruneMemory(now) {
    for (const [k, v] of this.memoryBuckets.entries()) {
      if (now >= v.resetAt) this.memoryBuckets.delete(k);
    }
    if (this.memoryBuckets.size >= MAX_MEMORY_KEYS) {
      const oldestKey = this.memoryBuckets.keys().next().value;
      if (oldestKey !== undefined) this.memoryBuckets.delete(oldestKey);
    }
  }

  _memIncr(key, windowSeconds) {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const entry = this.memoryBuckets.get(key);
    if (!entry || now >= entry.resetAt) {
      if (this.memoryBuckets.size >= MAX_MEMORY_KEYS) this._pruneMemory(now);
      const resetAt = now + windowMs;
      this.memoryBuckets.set(key, { count: 1, resetAt });
      return { count: 1, retryAfter: windowSeconds };
    }
    entry.count += 1;
    return {
      count: entry.count,
      retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    };
  }

  async _incrWithExpiry(key, windowSeconds) {
    if (this.upstashUrl && this.upstashToken) {
      try {
        const res = await fetch(`${this.upstashUrl}/pipeline`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.upstashToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify([
            ['INCR', key],
            ['EXPIRE', key, windowSeconds, 'NX'],
            ['TTL', key]
          ])
        });
        if (res.ok) {
          const data = await res.json();
          const count = Number(data?.[0]?.result);
          const ttl = Number(data?.[2]?.result);
          if (Number.isFinite(count)) {
            return {
              count,
              retryAfter: Number.isFinite(ttl) && ttl > 0 ? ttl : windowSeconds
            };
          }
        }
      } catch (_) {
        // Fallback to memory if Redis is momentarily unreachable
      }
    }
    return this._memIncr(key, windowSeconds);
  }

  async checkAndConsume({ ip = 'unknown', sessionId = 'anon', slug = 'default', dailyCap = this.defaultDailyCap }) {
    const dayKey = new Date().toISOString().slice(0, 10);
    const safeSess = sanitizeSessionId(sessionId);

    const [ipMin, ipHr, sessMin, bizBurst, clientDaily] = await Promise.all([
      this._incrWithExpiry(`rl:ip:m:${ip}`, 60),
      this._incrWithExpiry(`rl:ip:h:${ip}`, 3600),
      this._incrWithExpiry(`rl:sess:m:${safeSess}`, 60),
      this._incrWithExpiry(`rl:biz:m:${slug}`, 60),
      this._incrWithExpiry(`cap:biz:${slug}:${dayKey}`, 86400)
    ]);

    if (ipMin.count > this.ipPerMinute || sessMin.count > this.sessionPerMinute) {
      return {
        allowed: false,
        status: 429,
        retryAfter: Math.max(ipMin.retryAfter, sessMin.retryAfter),
        fallback: true,
        reason: 'rate_limit_minute',
        message: 'Too many messages sent quickly. Please wait a moment or use the quick options below.'
      };
    }

    if (ipHr.count > this.ipPerHour) {
      return {
        allowed: false,
        status: 429,
        retryAfter: ipHr.retryAfter,
        fallback: true,
        reason: 'rate_limit_hour',
        message: 'Hourly chat limit reached. Share your Name & WhatsApp below and our team will help you directly!'
      };
    }

    if (bizBurst.count > this.clientBurstPerMinute || clientDaily.count > dailyCap) {
      return {
        allowed: false,
        status: 200,
        fallback: true,
        reason: bizBurst.count > this.clientBurstPerMinute ? 'client_burst_cap' : 'daily_cap_reached',
        message: null
      };
    }

    return {
      allowed: true,
      remainingDaily: Math.max(0, dailyCap - clientDaily.count)
    };
  }
}
