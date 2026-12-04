import { createConciergeEngine } from './concierge-engine.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBasicMarkdown(str) {
  return escapeHtml(str).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function safeHexColor(val, fallback = '#0f766e') {
  const s = String(val || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return fallback;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function mountWidget(config) {
  const root = document.getElementById('avn-widget-root');
  if (!root) return { open: () => {} };

  const { meta = {}, theme = {}, contact = {}, chatbot = {} } = config;
  const engine = createConciergeEngine(config);
  const sessionId = `sess_${Math.random().toString(36).slice(2, 10)}`;
  const history = [];
  let lastSendAt = 0;
  let isBusy = false;
  let activeLeadTopic = '';
  let userMessageCount = 0;
  let hasAutoOpenedLeadPopup = false;
  let hasSubmittedLead = false;

  const brandColor = safeHexColor(theme.primary_color, '#0f766e');
  const container = document.createElement('div');
  container.id = 'avn-widget-container';
  if (theme.mode === 'dark') container.classList.add('avn-dark');
  container.style.setProperty('--avn-brand', brandColor);
  container.style.setProperty('--avn-brand-light', `${brandColor}33`);

  const quickReplies = chatbot.quick_replies || ['Services & Pricing', 'Timings & Location', 'Book Appointment'];
  const assistantTitle = escapeHtml(chatbot.assistant_name || `${meta.business_name || 'Business'} Desk`);
  const shortBrand = escapeHtml(meta.business_name ? meta.business_name.split(' ')[0] : 'Us');

  container.innerHTML = `
    <div class="avn-window" role="dialog" aria-label="${assistantTitle}">
      <div class="avn-header">
        <div>
          <div class="avn-header-title">${assistantTitle}</div>
          <div class="avn-header-sub">
            <span class="avn-status-dot"></span>
            <span>${chatbot.mode === 'llm' ? 'Hybrid AI Concierge' : 'Instant Smart Concierge'}</span>
          </div>
        </div>
        <button class="avn-close" type="button" aria-label="Close chat">✕</button>
      </div>
      <div class="avn-messages" id="avn-messages"></div>
      <div class="avn-chips" id="avn-chips">
        ${quickReplies.map(q => `<button type="button" class="avn-chip">${escapeHtml(q)}</button>`).join('')}
      </div>
      <form class="avn-input-row" id="avn-form">
        <input type="text" id="avn-input" maxlength="350" placeholder="Ask about prices, timings, booking..." autocomplete="off">
        <button type="submit" class="avn-send-btn" id="avn-send-btn">Send</button>
      </form>

      <!-- Lead Capture Popup Modal -->
      <div class="avn-modal-backdrop" id="avn-lead-modal" aria-hidden="true">
        <div class="avn-modal-card" role="dialog" aria-modal="true" aria-labelledby="avn-modal-title">
          <div class="avn-modal-head">
            <div>
              <div class="avn-modal-eyebrow">Quick WhatsApp Callback</div>
              <div class="avn-modal-title" id="avn-modal-title">Get Instant Confirmation</div>
            </div>
            <button type="button" class="avn-modal-close" id="avn-modal-close" aria-label="Close popup">✕</button>
          </div>
          <p class="avn-modal-sub" id="avn-modal-sub">
            Share your name and WhatsApp number so ${escapeHtml(meta.business_name || 'our team')} can reply directly.
          </p>
          <form class="avn-modal-form" id="avn-modal-form">
            <label>
              Your Name
              <input type="text" name="name" id="avn-lead-name" maxlength="80" placeholder="e.g. Aarav Sharma" required>
            </label>
            <label>
              WhatsApp Number
              <input type="tel" name="phone" id="avn-lead-phone" maxlength="20" placeholder="e.g. +91 98XXXXXXXX" required>
            </label>
            <label>
              Preferred Slot / Note (Optional)
              <input type="text" name="note" id="avn-lead-note" maxlength="120" placeholder="e.g. Tomorrow evening">
            </label>
            <div class="avn-modal-actions">
              <button type="button" class="avn-modal-later" id="avn-modal-later">Later</button>
              <button type="submit" class="avn-lead-btn">Send on WhatsApp →</button>
            </div>
          </form>
        </div>
      </div>
    </div>
    <button class="avn-launcher" type="button" id="avn-launcher">
      <span>💬</span>
      <span>Ask ${shortBrand}</span>
    </button>
  `;

  root.innerHTML = '';
  root.appendChild(container);

  const messagesEl = container.querySelector('#avn-messages');
  const formEl = container.querySelector('#avn-form');
  const inputEl = container.querySelector('#avn-input');
  const sendBtn = container.querySelector('#avn-send-btn');
  const launcherEl = container.querySelector('#avn-launcher');
  const closeEl = container.querySelector('.avn-close');

  const modalEl = container.querySelector('#avn-lead-modal');
  const modalSubEl = container.querySelector('#avn-modal-sub');
  const modalFormEl = container.querySelector('#avn-modal-form');
  const modalCloseBtn = container.querySelector('#avn-modal-close');
  const modalLaterBtn = container.querySelector('#avn-modal-later');
  const leadNameInput = container.querySelector('#avn-lead-name');
  const leadNoteInput = container.querySelector('#avn-lead-note');

  function appendMessage(role, text) {
    const div = document.createElement('div');
    div.className = `avn-msg avn-msg-${role}`;
    div.innerHTML = formatBasicMarkdown(text);
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function showTypingBubble() {
    const bubble = document.createElement('div');
    bubble.className = 'avn-msg avn-msg-bot avn-typing';
    bubble.setAttribute('aria-label', 'Receptionist is typing');
    bubble.innerHTML = '<span class="avn-typing-dot"></span><span class="avn-typing-dot"></span><span class="avn-typing-dot"></span>';
    messagesEl.appendChild(bubble);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return bubble;
  }

  function openLeadModal(topic = '') {
    activeLeadTopic = topic;
    if (topic) {
      modalSubEl.textContent = `Regarding "${topic.slice(0, 90)}" — leave your details and ${meta.business_name || 'our team'} will confirm on WhatsApp.`;
      leadNoteInput.value = topic.slice(0, 120);
    } else {
      modalSubEl.textContent = `Share your name and WhatsApp number so ${meta.business_name || 'our team'} can reply directly.`;
    }
    modalEl.classList.add('avn-modal-open');
    modalEl.setAttribute('aria-hidden', 'false');
    setTimeout(() => leadNameInput.focus(), 80);
  }

  function closeLeadModal() {
    modalEl.classList.remove('avn-modal-open');
    modalEl.setAttribute('aria-hidden', 'true');
  }

  function appendLeadTriggerPill(topic = '') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'avn-lead-reopen';
    btn.textContent = '📲 Enter Name & WhatsApp →';
    btn.addEventListener('click', () => openLeadModal(topic));
    messagesEl.appendChild(btn);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  modalCloseBtn.addEventListener('click', closeLeadModal);
  modalLaterBtn.addEventListener('click', closeLeadModal);
  modalEl.addEventListener('click', (e) => {
    if (e.target === modalEl) closeLeadModal();
  });
  container.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalEl.classList.contains('avn-modal-open')) {
      closeLeadModal();
    }
  });

  modalFormEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = modalFormEl.elements.name.value.trim();
    const phone = modalFormEl.elements.phone.value.trim();
    const note = modalFormEl.elements.note.value.trim() || activeLeadTopic || 'Booking / Pricing details';
    const waTarget = (contact.whatsapp || contact.phone || '').replace(/[^\d]/g, '');
    const text = `Hi ${meta.business_name}! I'm ${name} (${phone}). Inquiry: ${note}`;

    if (waTarget) {
      window.open(`https://wa.me/${waTarget}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
    }

    hasSubmittedLead = true;
    closeLeadModal();
    modalFormEl.reset();
    appendMessage('bot', `Thanks **${name}**! Your inquiry (${phone}) is ready—our desk will reach out on WhatsApp shortly.`);
  });

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function handleUserQuery(text) {
    const trimmed = String(text || '').trim().slice(0, 350);
    if (!trimmed || isBusy) return;

    const now = Date.now();
    if (now - lastSendAt < 1000) return;
    lastSendAt = now;

    isBusy = true;
    sendBtn.disabled = true;
    userMessageCount += 1;

    appendMessage('user', trimmed);
    history.push({ role: 'user', text: trimmed });

    const typingEl = showTypingBubble();
    const minDelayMs = prefersReducedMotion() ? 60 : 420;
    const delayPromise = sleep(minDelayMs);

    try {
      const localReply = engine.respond(trimmed);
      let finalReply = {
        text: localReply.text,
        showLeadForm: localReply.showLeadForm,
        leadContext: localReply.leadContext || trimmed
      };

      if (!localReply.confident && chatbot.mode === 'llm' && chatbot.llm_endpoint) {
        try {
          const res = await fetch(chatbot.llm_endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              slug: meta.slug,
              message: trimmed,
              sessionId,
              history: history.slice(-6)
            })
          });
          const data = await res.json();
          if (data && data.reply) {
            finalReply = {
              text: data.reply,
              showLeadForm: data.fallback ? true : Boolean(data.showLeadForm),
              leadContext: trimmed
            };
          }
        } catch (_) {
          // Keep zero-cost local fallback reply
        }
      }

      await delayPromise;
      typingEl.remove();

      appendMessage('bot', finalReply.text);
      history.push({ role: 'assistant', text: finalReply.text });

      const shouldShowPill = userMessageCount >= 2 || finalReply.showLeadForm;
      if (shouldShowPill) {
        appendLeadTriggerPill(finalReply.leadContext);
      }

      if (userMessageCount === 2 && !hasAutoOpenedLeadPopup && !hasSubmittedLead) {
        hasAutoOpenedLeadPopup = true;
        const popupDelay = prefersReducedMotion() ? 60 : 280;
        setTimeout(() => openLeadModal(finalReply.leadContext), popupDelay);
      }
    } finally {
      if (typingEl.isConnected) typingEl.remove();
      isBusy = false;
      sendBtn.disabled = false;
    }
  }

  // Initial greeting
  appendMessage('bot', chatbot.greeting || `Hi! Welcome to **${meta.business_name}**. Ask me anything!`);

  launcherEl.addEventListener('click', () => {
    container.classList.toggle('avn-is-open');
    if (container.classList.contains('avn-is-open')) inputEl.focus();
  });
  closeEl.addEventListener('click', () => {
    closeLeadModal();
    container.classList.remove('avn-is-open');
  });

  container.querySelectorAll('.avn-chip').forEach(btn => {
    btn.addEventListener('click', () => handleUserQuery(btn.textContent));
  });

  formEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = inputEl.value;
    inputEl.value = '';
    handleUserQuery(val);
  });

  return {
    open: () => {
      container.classList.add('avn-is-open');
      inputEl.focus();
    }
  };
}
