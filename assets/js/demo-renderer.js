import { mountWidget } from './widget.js';

function resolveSlug() {
  const params = new URLSearchParams(window.location.search);
  const qSlug = params.get('slug');
  if (qSlug && /^[a-z0-9-]+$/i.test(qSlug.trim())) return qSlug.trim().toLowerCase();

  const match = window.location.pathname.match(/\/demo\/([a-z0-9-]+)\/?$/i);
  if (match && match[1]) return match[1].toLowerCase();

  return null;
}

function safeHexColor(val, fallback) {
  const s = String(val || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return fallback;
}

function safeHttpUrl(raw) {
  if (!raw) return null;
  try {
    const parsed = new URL(String(raw));
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch (_) {}
  return null;
}

function setCssColorTheme(theme = {}) {
  const root = document.documentElement;
  const primary = safeHexColor(theme.primary_color, '#0f766e');
  const accent = safeHexColor(theme.accent_color, primary);
  root.style.setProperty('--brand', primary);
  root.style.setProperty('--brand-accent', accent);
  root.style.setProperty('--brand-soft', `${primary}1a`);

  document.body.classList.remove('theme-dark', 'font-editorial', 'font-bold', 'font-modern');
  if (theme.mode === 'dark') document.body.classList.add('theme-dark');
  const fontStyle = ['modern', 'editorial', 'bold'].includes(theme.font_style) ? theme.font_style : 'modern';
  document.body.classList.add(`font-${fontStyle}`);
}

function buildWhatsAppHref(rawPhone, text) {
  if (!rawPhone) return null;
  const digits = rawPhone.replace(/[^\d]/g, '');
  if (!digits) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSite(cfg) {
  const { meta, theme, hero, services = [], reviews = {}, faqs = [], contact = {}, knowledge_base = {} } = cfg;

  document.title = `${meta.business_name} — Interactive Preview`;
  setCssColorTheme(theme);

  // Preview Banner
  const bannerText = meta.preview_banner_text || `Interactive Preview built for ${meta.business_name}`;
  document.getElementById('preview-banner-text').textContent = bannerText;
  document.getElementById('nav-brand').textContent = meta.business_name;
  document.getElementById('footer-copy').textContent = `© ${new Date().getFullYear()} ${meta.business_name}`;

  // Hero
  document.getElementById('hero-badge').textContent = hero.badge || `${meta.area || meta.city}`;
  document.getElementById('hero-headline').textContent = hero.headline;
  document.getElementById('hero-subheadline').textContent = hero.subheadline;
  document.getElementById('hero-primary-cta').textContent = hero.primary_cta_text || 'Book Appointment';
  document.getElementById('nav-cta').textContent = hero.primary_cta_text || 'Book Now';

  const secondaryBtn = document.getElementById('hero-secondary-cta');
  secondaryBtn.textContent = hero.secondary_cta_text || 'Ask AI Receptionist';

  const highlightsEl = document.getElementById('hero-highlights');
  highlightsEl.innerHTML = (hero.trust_highlights || [])
    .map(item => `<span class="trust-pill">✓ ${escapeHtml(item)}</span>`)
    .join('');

  // Quick Info Card
  document.getElementById('card-location').textContent = meta.area ? `${meta.area}, ${meta.city}` : meta.city;
  document.getElementById('card-hours').textContent = contact.hours || 'See contact / ask chat';
  document.getElementById('card-phone').textContent = contact.phone || contact.whatsapp || 'Via inquiry form';
  document.getElementById('card-rating').textContent = reviews.rating
    ? `★ ${reviews.rating}${reviews.review_count ? ` (${reviews.review_count})` : ''}`
    : 'Top-rated local spot';

  // Services
  const servicesEl = document.getElementById('services-grid');
  servicesEl.innerHTML = services.map(svc => `
    <article class="service-card">
      <div class="service-top">
        <span class="service-cat">${escapeHtml(svc.category || 'Service')}</span>
        ${svc.popular ? '<span class="service-pop">Popular</span>' : ''}
      </div>
      <h3 class="service-name">${escapeHtml(svc.name)}</h3>
      <p class="service-desc">${escapeHtml(svc.description)}</p>
      <div class="service-foot">
        <span class="service-price">${svc.price ? escapeHtml(svc.price) : 'Price on inquiry'}</span>
        <span class="service-dur">${svc.duration ? escapeHtml(svc.duration) : ''}</span>
      </div>
    </article>
  `).join('');

  // Reviews
  const reviewItems = reviews.items || [];
  if (reviewItems.length > 0) {
    document.getElementById('reviews-title').textContent = reviews.rating
      ? `Rated ${reviews.rating}★ by Local Customers`
      : `What Customers Say About ${meta.business_name}`;
    document.getElementById('reviews-grid').innerHTML = reviewItems.map(r => `
      <article class="review-card">
        <div class="review-stars">${'★'.repeat(Math.min(5, Math.max(1, r.rating || 5)))}</div>
        <p class="review-quote">“${escapeHtml(r.quote)}”</p>
        <div class="review-meta"><strong>${escapeHtml(r.author)}</strong>${r.service ? ` · ${escapeHtml(r.service)}` : ''}</div>
      </article>
    `).join('');
  } else {
    document.getElementById('reviews').hidden = true;
  }

  // FAQs (render answered FAQs marked show_on_page)
  const visibleFaqs = faqs.filter(f => f.answer && f.show_on_page !== false);
  const faqEl = document.getElementById('faq-list');
  if (visibleFaqs.length > 0) {
    faqEl.innerHTML = visibleFaqs.map((f, idx) => `
      <details class="faq-item" ${idx === 0 ? 'open' : ''}>
        <summary>${escapeHtml(f.question)}</summary>
        <div class="faq-answer">${escapeHtml(f.answer)}</div>
      </details>
    `).join('');
  } else {
    document.getElementById('faq').hidden = true;
  }

  // Contact & Form
  document.getElementById('contact-heading').textContent = `Visit ${meta.business_name}`;
  document.getElementById('contact-summary').textContent = knowledge_base.summary || '';
  document.getElementById('contact-address').textContent = contact.address || `${meta.area || ''} ${meta.city}`.trim();
  document.getElementById('contact-hours').textContent = contact.hours || 'Contact us for today’s slots';

  const phoneLink = document.getElementById('contact-phone-link');
  const displayPhone = contact.phone || contact.whatsapp;
  if (displayPhone) {
    phoneLink.textContent = displayPhone;
    phoneLink.href = `tel:${displayPhone.replace(/\s+/g, '')}`;
  } else {
    phoneLink.textContent = 'Available via form';
    phoneLink.removeAttribute('href');
  }

  if (contact.instagram) {
    document.getElementById('contact-ig-row').hidden = false;
    document.getElementById('contact-ig').textContent = contact.instagram;
  }

  const safeMapsUrl = safeHttpUrl(contact.google_maps_url);
  if (safeMapsUrl) {
    const mapsBtn = document.getElementById('contact-maps-btn');
    mapsBtn.href = safeMapsUrl;
    mapsBtn.hidden = false;
  }

  const waTarget = contact.whatsapp || contact.phone;
  const waHref = buildWhatsAppHref(waTarget, `Hi ${meta.business_name}, I saw your website preview and had a quick question!`);
  if (waHref) {
    const waBtn = document.getElementById('contact-wa-direct');
    waBtn.href = waHref;
    waBtn.hidden = false;
  }

  document.getElementById('booking-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('lead-name').value.trim();
    const phone = document.getElementById('lead-phone').value.trim();
    const service = document.getElementById('lead-service').value.trim() || 'General Inquiry';
    const status = document.getElementById('booking-form-status');

    const msg = `Hi ${meta.business_name}! My name is ${name} (${phone}). I'd like to inquire about: ${service}.`;
    const link = buildWhatsAppHref(waTarget, msg);
    if (link) {
      window.open(link, '_blank', 'noopener');
      status.textContent = 'Opening WhatsApp with your details...';
    } else {
      status.textContent = `Thanks ${name}! Demo callback recorded for ${phone}.`;
    }
  });

  // Reveal content
  document.getElementById('state-panel').hidden = true;
  document.getElementById('site-content').hidden = false;

  // Mount Smart Concierge Widget
  const widgetApi = mountWidget(cfg);
  secondaryBtn.addEventListener('click', () => widgetApi.open());
  document.getElementById('hero-open-chat').addEventListener('click', () => widgetApi.open());
}

async function init() {
  const slug = resolveSlug();
  const stateMsg = document.getElementById('state-message');
  if (!slug) {
    stateMsg.textContent = 'Private preview link required. Please open the exact demo link shared with you.';
    return;
  }
  try {
    const res = await fetch(`/clients/${encodeURIComponent(slug)}.json`);
    if (!res.ok) throw new Error('Preview not found');
    const cfg = await res.json();
    if (cfg?.meta?.expires_at) {
      const today = new Date().toISOString().slice(0, 10);
      if (today > String(cfg.meta.expires_at)) {
        stateMsg.textContent = 'This preview link has expired. Please reply on WhatsApp for an updated link.';
        return;
      }
    }
    renderSite(cfg);
  } catch (_) {
    stateMsg.textContent = 'This preview link is invalid or unavailable. Please check the exact link shared with you.';
  }
}

init();
