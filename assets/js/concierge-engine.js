const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'am', 'was', 'were', 'be', 'been',
  'do', 'does', 'did', 'can', 'could', 'would', 'should', 'will',
  'i', 'me', 'my', 'we', 'our', 'you', 'your', 'it', 'its', 'this', 'that',
  'in', 'on', 'at', 'to', 'for', 'of', 'with', 'from', 'by', 'about',
  'what', 'which', 'who', 'how', 'please', 'tell', 'give', 'know', 'want', 'need'
]);

const SYNONYM_GROUPS = [
  ['price', 'prices', 'pricing', 'cost', 'costs', 'rate', 'rates', 'fee', 'fees', 'charge', 'charges', 'much', 'rupees', 'rs', 'inr'],
  ['hours', 'timing', 'timings', 'open', 'opens', 'opening', 'close', 'closes', 'closing', 'schedule', 'days', 'off', 'weekend', 'sunday', 'monday'],
  ['location', 'address', 'where', 'map', 'maps', 'directions', 'landmark', 'reach', 'near', 'metro', 'area'],
  ['book', 'booking', 'appointment', 'slot', 'slots', 'reserve', 'reservation', 'schedule', 'visit', 'trial', 'table'],
  ['contact', 'phone', 'call', 'number', 'whatsapp', 'dm', 'instagram', 'reach', 'talk', 'human', 'desk'],
  ['service', 'services', 'menu', 'package', 'packages', 'treatment', 'treatments', 'offer', 'offers', 'plan', 'plans']
];

const SYNONYM_MAP = new Map();
for (const group of SYNONYM_GROUPS) {
  const canonical = group[0];
  for (const word of group) {
    SYNONYM_MAP.set(word, canonical);
  }
}

export function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(text) {
  const norm = normalizeText(text);
  if (!norm) return [];
  const raw = norm.split(' ');
  const tokens = [];
  for (const w of raw) {
    if (w.length < 2 || STOPWORDS.has(w)) continue;
    tokens.push(SYNONYM_MAP.get(w) || w);
  }
  return tokens;
}

function editDistance(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[a.length][b.length];
}

function tokenMatchScore(queryToken, targetToken) {
  if (queryToken === targetToken) return 1.0;
  if (queryToken.length >= 4 && targetToken.length >= 4) {
    if (targetToken.startsWith(queryToken) || queryToken.startsWith(targetToken)) return 0.85;
    const dist = editDistance(queryToken, targetToken);
    if (dist === 1) return 0.78;
  }
  return 0;
}

function scoreCandidate(queryNorm, queryTokens, keywordList = [], extraText = '') {
  let score = 0;

  // Phrase hits on raw keywords get highest boost
  for (const kw of keywordList) {
    const kwNorm = normalizeText(kw);
    if (!kwNorm) continue;
    if (queryNorm.includes(kwNorm)) {
      score += kwNorm.includes(' ') ? 3.2 : 2.2;
    }
  }

  // Token + fuzzy matching across keywords
  const kwTokens = new Set(keywordList.flatMap(k => tokenize(k)));
  for (const qt of queryTokens) {
    let best = 0;
    for (const kt of kwTokens) {
      best = Math.max(best, tokenMatchScore(qt, kt));
    }
    score += best * 1.4;
  }

  // Secondary match against question / description text
  if (extraText) {
    const extraTokens = new Set(tokenize(extraText));
    for (const qt of queryTokens) {
      let best = 0;
      for (const et of extraTokens) {
        best = Math.max(best, tokenMatchScore(qt, et));
      }
      score += best * 0.7;
    }
  }

  return score;
}

export function createConciergeEngine(config) {
  const { meta = {}, services = [], faqs = [], contact = {}, knowledge_base = {}, chatbot = {} } = config;

  function formatServicesSummary() {
    if (!services.length) return 'Ask us about our services and we will share full details on WhatsApp!';
    const lines = services.slice(0, 5).map(s =>
      `• **${s.name}** — ${s.price || 'Price on inquiry'}${s.duration ? ` (${s.duration})` : ''}`
    );
    return `Here are our popular options at **${meta.business_name}**:\n\n${lines.join('\n')}`;
  }

  function formatContactSummary() {
    const parts = [];
    if (contact.hours) parts.push(`**Hours:** ${contact.hours}`);
    if (contact.address) parts.push(`**Address:** ${contact.address}`);
    if (contact.phone || contact.whatsapp) parts.push(`**Phone/WhatsApp:** ${contact.phone || contact.whatsapp}`);
    return parts.length ? parts.join('\n') : 'Use the inquiry card below to reach our team directly.';
  }

  function respond(userText) {
    const queryNorm = normalizeText(userText);
    const queryTokens = tokenize(userText);

    if (!queryNorm) {
      return {
        text: chatbot.greeting || `Hi! How can I help you with ${meta.business_name}?`,
        showLeadForm: false,
        confident: true,
        source: 'greeting'
      };
    }

    // 1. Greetings / Thanks
    if (/^(hi|hello|hey|hii|helo|namaste|good morning|good evening|good afternoon)\b/.test(queryNorm) && queryTokens.length <= 2) {
      return {
        text: chatbot.greeting || `Hi! Welcome to **${meta.business_name}**. Tap a quick topic below or ask me anything!`,
        showLeadForm: false,
        confident: true,
        source: 'greeting'
      };
    }
    if (/^(thanks|thank you|thx|ty|ok|okay|great|cool|awesome)\b/.test(queryNorm) && queryTokens.length <= 2) {
      return {
        text: `You're welcome! Let me know if you'd like to book a slot or ask anything else about **${meta.business_name}**.`,
        showLeadForm: false,
        confident: true,
        source: 'courtesy'
      };
    }

    // 2. Quick-reply shortcuts
    if (queryNorm === 'services & pricing' || queryNorm === 'membership plans' || queryNorm === 'menu & must-try' || queryNorm === 'treatments & consultation') {
      return {
        text: formatServicesSummary(),
        showLeadForm: false,
        confident: true,
        source: 'catalog_summary'
      };
    }
    if (queryNorm === 'timings & location') {
      return {
        text: formatContactSummary(),
        showLeadForm: false,
        confident: true,
        source: 'contact_summary'
      };
    }

    // 3. Explicit Booking Intent
    const bookingKeywords = chatbot.booking_trigger_keywords || ['book', 'appointment', 'slot', 'reserve'];
    const bookingScore = scoreCandidate(queryNorm, queryTokens, bookingKeywords);
    if (bookingScore >= 2.2 && !queryNorm.includes('cancel') && !queryNorm.includes('reschedule')) {
      return {
        text: `I can help set up your booking at **${meta.business_name}**! ${chatbot.lead_capture_prompt || 'Share your name and WhatsApp number below so our desk confirms your slot.'}`,
        showLeadForm: true,
        leadContext: userText,
        confident: true,
        source: 'booking_intent'
      };
    }

    // 4. Score all FAQs
    let bestFaq = null;
    let bestFaqScore = 0;
    for (const faq of faqs) {
      const s = scoreCandidate(queryNorm, queryTokens, faq.keywords || [], `${faq.question} ${faq.category || ''}`);
      if (s > bestFaqScore) {
        bestFaqScore = s;
        bestFaq = faq;
      }
    }

    // 5. Score Services directly
    let bestService = null;
    let bestServiceScore = 0;
    for (const svc of services) {
      const s = scoreCandidate(queryNorm, queryTokens, [svc.name, svc.category || ''], svc.description || '');
      if (s > bestServiceScore) {
        bestServiceScore = s;
        bestService = svc;
      }
    }

    // 6. Score Objection Handlers
    let bestObjection = null;
    let bestObjectionScore = 0;
    for (const obj of knowledge_base.objection_handlers || []) {
      const s = scoreCandidate(queryNorm, queryTokens, obj.keywords || []);
      if (s > bestObjectionScore) {
        bestObjectionScore = s;
        bestObjection = obj;
      }
    }

    // Choose best grounded match
    if (bestFaq && bestFaqScore >= 1.8 && bestFaqScore >= bestServiceScore) {
      if (!bestFaq.answer) {
        return {
          text: `Great question about **${bestFaq.category || 'this service'}**! Exact details for that aren't listed in our quick sheet—drop your name and WhatsApp number below and our team at **${meta.business_name}** will confirm right away.`,
          showLeadForm: true,
          leadContext: bestFaq.question,
          confident: true,
          source: 'missing_info_fallback'
        };
      }
      return {
        text: bestFaq.answer,
        showLeadForm: Boolean(bestFaq.trigger_lead_capture),
        leadContext: bestFaq.question,
        confident: true,
        source: `faq:${bestFaq.id}`
      };
    }

    if (bestService && bestServiceScore >= 1.8) {
      if (!bestService.price) {
        return {
          text: `**${bestService.name}**: ${bestService.description}\n\nPricing depends on your exact requirements—share your name and WhatsApp number below for a quick custom quote!`,
          showLeadForm: true,
          leadContext: bestService.name,
          confident: true,
          source: 'service_missing_price'
        };
      }
      return {
        text: `**${bestService.name}** (${bestService.price}${bestService.duration ? `, ${bestService.duration}` : ''}): ${bestService.description}`,
        showLeadForm: false,
        confident: true,
        source: 'service_match'
      };
    }

    if (bestObjection && bestObjectionScore >= 1.8) {
      return {
        text: bestObjection.response,
        showLeadForm: true,
        leadContext: userText,
        confident: true,
        source: 'objection_handler'
      };
    }

    // 7. Generic price/services catch-all
    if (queryTokens.includes('price') || queryTokens.includes('service')) {
      return {
        text: formatServicesSummary(),
        showLeadForm: false,
        confident: true,
        source: 'catalog_fallback'
      };
    }

    // 8. Safe Zero-Hallucination Fallback -> WhatsApp Lead Capture (or Hybrid LLM handoff if enabled)
    return {
      text: `I want to make sure you get accurate details from **${meta.business_name}** rather than guessing. Leave your name and WhatsApp number below and our desk will reply directly!`,
      showLeadForm: true,
      leadContext: userText,
      confident: false,
      source: 'safe_fallback'
    };
  }

  return { respond };
}
