// Builds the site from content/*.json (the files the control panel edits):
//   js/content.js            the data the home page script reads
//   index.html               Arabic home: structured data and plain-HTML lists for search engines and AI tools
//   en/index.html            English home
//   work/<id>/index.html     a page per project (Arabic), and en/work/<id>/index.html (English)
//   sitemap.xml, llms.txt
// Run after any content change:   node scripts/build.mjs
// GitHub Actions runs it on every push before publishing (.github/workflows/deploy.yml).
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SITE = 'https://wasb.studio/';
const root = fileURLToPath(new URL('..', import.meta.url));
const read = f => JSON.parse(readFileSync(root + 'content/' + f, 'utf8'));
const P = read('projects.json'), S = read('sites.json'), C = read('contact.json'), T = read('tags.json'), I = read('texts.json');
// the three service pages (content/services.json) and the site's tracking IDs (content/tracking.json; empty = off)
const SV = read('services.json');
const TR = existsSync(root + 'content/tracking.json') ? read('tracking.json') : {};

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const abs = p => !p ? '' : /^(https?:)?\//.test(p) ? p : '/' + p;
const full = p => SITE + abs(p).slice(1);
const L = (o, l) => (o && (o[l] || o.ar)) || '';
const t = (k, l) => (I[l] && I[l][k]) || I.ar[k] || k;
const tags = (p, l) => p.tags.filter(k => T[k]).map(k => T[k][l]).join(l === 'ar' ? '، ' : ', ');
const intl = n => '+966' + String(n).replace(/\D/g, '').replace(/^(966|0)/, '');
const base = l => l === 'en' ? '/en/' : '/';
const workPath = (id, l) => `${base(l)}work/${id}/`;
const hash = s => createHash('sha1').update(s).digest('hex').slice(0, 8);
const write = (f, s) => { mkdirSync(root + f.replace(/[^/]*$/, ''), { recursive: true }); writeFileSync(root + f, s); };

// pixel size from the file header (WebP, PNG, JPEG, SVG), so the gallery can lay out rows before images load
const sizes = new Map();
function imgSize(p) {
  if (sizes.has(p)) return sizes.get(p);
  let out = [4, 3];
  try {
    const b = readFileSync(root + abs(p).slice(1));
    if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const c = b.toString('ascii', 12, 16);
      if (c === 'VP8X') out = [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
      else if (c === 'VP8L') { const n = b.readUInt32LE(21); out = [1 + (n & 0x3fff), 1 + ((n >>> 14) & 0x3fff)]; }
      else if (c === 'VP8 ') out = [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    } else if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') out = [b.readUInt32BE(16), b.readUInt32BE(20)];
    else if (b[0] === 0xFF && b[1] === 0xD8) {
      for (let i = 2; i < b.length - 9;) {
        if (b[i] !== 0xFF) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) { out = [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; break; }
        i += 2 + b.readUInt16BE(i + 2);
      }
    } else {
      const vb = b.toString('utf8', 0, 4000).match(/viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/);
      if (vb) out = [+vb[1], +vb[2]];
    }
  } catch (e) {}
  sizes.set(p, out);
  return out;
}
// very tall images (long website shots) show their top part; the panel uses the same limits
const ratio = p => { const [w, h] = imgSize(p); return w / h; };
// gallery entries are { src, half }; older files may hold plain paths
const gsrc = g => typeof g === 'string' ? g : g.src;
const gimgs = p => (p.gallery || []).map(gsrc);
// Behance-style column: every image at full width, except two half-width images in a row,
// which share one line at the same height (the panel uses the same rule)
function galLayout(items) {
  const out = items.map(g => ({ src: gsrc(g), half: !!(g && g.half), r: ratio(gsrc(g)), s: 1, full: true }));
  for (let i = 0; i < out.length - 1; i++) {
    const a = out[i], b = out[i + 1];
    if (a.half && b.half) { const sum = a.r + b.r; a.full = b.full = false; a.s = a.r / sum; b.s = b.r / sum; i++; }
  }
  return out;
}

// ---------- checks: a broken entry should fail the build, not the live site ----------
const ids = new Set();
for (const p of P) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(p.id || '')) throw new Error('bad project id: ' + p.id);
  if (ids.has(p.id)) throw new Error('duplicate project id: ' + p.id);
  ids.add(p.id);
  if (!p.cover) throw new Error(p.id + ': no cover image');
  for (const f of [p.cover, ...gimgs(p)])
    if (f && !/^https?:/.test(f) && !existsSync(root + abs(f).slice(1))) throw new Error(`${p.id}: missing image ${f}`);
}

let sharp = null;
try { sharp = (await import('sharp')).default; } catch (e) { console.warn('build: sharp is not installed, project pages share their cover as is'); }
// the main colour of each gallery image fills its frame until the image arrives
const tone = new Map();
if (sharp) {
  const files = new Set([...P.flatMap(p => [p.cover, ...gimgs(p)]), ...S.map(x => x.src)].filter(f => f && !/^https?:/.test(f)).map(abs));
  await Promise.all([...files].map(async f => {
    try { const { dominant: d } = await sharp(root + f.slice(1)).stats(); tone.set(f, '#' + [d.r, d.g, d.b].map(v => v.toString(16).padStart(2, '0')).join('')); } catch (e) {}
  }));
}

// cards show their images in grey, so their frame takes the grey of the image's main colour
const grey = f => { const h = tone.get(abs(f)); if (!h) return ''; const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); const y = Math.round(.2126 * r + .7152 * g + .0722 * b).toString(16).padStart(2, '0'); return '#' + y + y + y; };

// ---------- js/content.js ----------
// the home page needs only what a tile shows; the gallery lives on each project's own page
// projects marked hidden in the panel keep their page but stay off the home page grid
const HOME = P.filter(p => p.featured !== false);
const projects = HOME.map(p => ({ id: p.id, name: p.name, line: p.line, tags: p.tags, cover: abs(p.cover), focus: p.focus, tone: grey(p.cover) || undefined }));
const sites = S.map(s => ({ ...s, src: abs(s.src) }));
const contentJs = `/* generated by scripts/build.mjs from content/*.json — edit those (or use /admin/), not this file */
window.WASB_CONTACT = ${JSON.stringify(C)};
window.WASB_I18N = ${JSON.stringify(I)};
window.WASB_TAGS = ${JSON.stringify(T)};
window.WASB_PROJECTS = ${JSON.stringify(projects)};
window.WASB_SITES = ${JSON.stringify(sites)};
`;
write('js/content.js', contentJs);
const V = hash(contentJs);
const css = readFileSync(root + 'css/style.css', 'utf8'), pageJs = readFileSync(root + 'js/page.js', 'utf8');
const mainJs = readFileSync(root + 'js/main.js', 'utf8');
const VC = hash(css), VP = hash(pageJs), VM = hash(mainJs);

// ---------- structured data ----------
for (const s of SV) if (!/^[a-z0-9][a-z0-9-]*$/.test(s.id || '')) throw new Error('bad service id: ' + s.id);
const svcPath = (s, l) => `${base(l)}services/${s.id}/`;
const SERVICES = SV.map(s => ({ ar: s.name.ar, en: s.name.en, dAr: s.about.ar, dEn: s.about.en, url: SITE + svcPath(s, 'ar').slice(1) }));
const org = {
  '@type': 'ProfessionalService', '@id': SITE + '#studio', name: 'وثب استوديو', alternateName: ['WASB Studio', 'وثب', 'WASB'],
  description: 'استوديو تصميم وهوية بصرية في الرياض للشركات الناشئة والمتوسطة في السعودية: تصميم شعار وهوية بصرية، تطوير الهوية، بروفايل شركات وبروشورات، ومواقع إلكترونية.',
  url: SITE, logo: SITE + 'assets/wasb/symbol.svg', image: SITE + 'assets/share-wasb-v2.jpg',
  telephone: (C.phones || []).map(intl), email: C.email || undefined,
  address: { '@type': 'PostalAddress', streetAddress: 'حي الفلاح', addressLocality: 'الرياض', addressCountry: 'SA' },
  areaServed: { '@type': 'Country', name: 'Saudi Arabia' },
  parentOrganization: { '@type': 'Organization', name: 'Blue Network', url: 'https://blue-network.sa/' },
  contactPoint: { '@type': 'ContactPoint', contactType: 'sales', telephone: C.phones && C.phones[0] ? intl(C.phones[0]) : undefined, email: C.email || undefined, availableLanguage: ['ar', 'en'], url: C.whatsapp ? 'https://wa.me/' + C.whatsapp : undefined },
  knowsLanguage: ['ar', 'en'],
  sameAs: ['https://blue-network.sa/', C.instagram, C.behance, C.linkedin, C.x].filter(Boolean),
  hasOfferCatalog: { '@type': 'OfferCatalog', name: 'الخدمات', itemListElement: SERVICES.map(s => ({ '@type': 'Offer', itemOffered: { '@type': 'Service', '@id': s.url + '#service', name: s.ar, alternateName: s.en, description: s.dAr, url: s.url, areaServed: 'SA' } })) }
};

// ---------- tracking: Search Console and Meta domain checks, Meta Pixel, and WhatsApp clicks ----------
// Every page carries the click listener. A tap on a wa.me link with a number is a lead (Meta: Contact);
// a wa.me link without a number is a share. Each also goes to window.dataLayer, ready for GA4 or Tag Manager.
// data-wa on a link names where it was tapped (contact, project:<id>, service:<id>); otherwise the page path.
const gsc = String(TR.googleSiteVerification || '').trim(), pixel = String(TR.metaPixelId || '').replace(/\D/g, '');
const fbDomain = String(TR.metaDomainVerification || '').trim();
// A tap on a tel: link is a lead too (Meta: Contact, category phone; dataLayer: phone_click).
const waTrack = `<script>(function(){function h(e){var a=e.target.closest&&e.target.closest('a[href*="wa.me/"],a[href^="tel:"]');if(!a)return;var tel=a.href.indexOf('tel:')===0,lead=tel||/wa\\.me\\/\\d/.test(a.href),src=a.getAttribute('data-wa')||location.pathname,dl=window.dataLayer=window.dataLayer||[];if(window.fbq){if(lead)fbq('track','Contact',{content_name:src,content_category:tel?'phone':'whatsapp'});else fbq('trackCustom','ShareWhatsApp',{content_name:src});}dl.push({event:tel?'phone_click':lead?'whatsapp_click':'whatsapp_share',wa_source:src,page_language:document.documentElement.lang});}document.addEventListener('click',h,true);document.addEventListener('auxclick',h,true);})();</script>`;
const trackHead = [
  gsc && `<meta name="google-site-verification" content="${esc(gsc)}">`,
  fbDomain && `<meta name="facebook-domain-verification" content="${esc(fbDomain)}">`,
  pixel && `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixel}');fbq('track','PageView');</script>`,
  waTrack
].filter(Boolean).join('\n');
const works = {
  '@type': 'ItemList', name: 'أعمال وثب استوديو',
  itemListElement: P.map((p, i) => ({ '@type': 'ListItem', position: i + 1, item: {
    '@type': 'CreativeWork', name: p.name.ar, alternateName: p.name.en, description: p.line.ar + ' (' + tags(p, 'ar') + ')',
    image: full(p.cover), url: SITE + 'work/' + p.id + '/', creator: { '@id': SITE + '#studio' } } }))
    .concat(S.map((s, i) => ({ '@type': 'ListItem', position: P.length + i + 1, item: { '@type': 'WebSite', name: s.label, url: s.url, creator: { '@id': SITE + '#studio' } } })))
};
const website = { '@type': 'WebSite', '@id': SITE + '#site', url: SITE, name: 'وثب استوديو', alternateName: 'WASB Studio', inLanguage: ['ar', 'en'], publisher: { '@id': SITE + '#studio' } };
const ldTag = o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;

// ---------- home pages ----------
const put = (html, name, body) => {
  const re = new RegExp(`(<!-- seo:${name} -->)[\\s\\S]*?(<!-- /seo:${name} -->)`);
  if (!re.test(html)) throw new Error('marker missing: ' + name);
  return html.replace(re, (m, a, b) => a + body + b);
};
const stamp = h => h.replace(/\/js\/content\.js\?v=[^"]*/, '/js/content.js?v=' + V).replace(/\/css\/style\.css\?v=[^"]*/, '/css/style.css?v=' + VC).replace(/\/js\/main\.js\?v=[^"]*/, '/js/main.js?v=' + VM);
// a title like «Client · Company Profile»: the dot holds on to the word before it, so a wrapped line never starts with it
const nameHtml = s => esc(s).replace(/ · /g, '&nbsp;· ');
// the project page's big title: the client on one line, the kind of work under it, in grey and with no dot
const titleHtml = s => { const i = s.indexOf(' · '); return i < 0 ? esc(s) : `${esc(s.slice(0, i))} <span class="phead__kind">${esc(s.slice(i + 3))}</span>`; };
const tilesFor = l => HOME.map(p => `<a class="tile" href="${workPath(p.id, l)}" style="--focus:${esc(p.focus || '50% 50%')}"><span class="tile__img"><img src="${abs(p.cover)}" alt="${esc(L(p.line, l))}" loading="lazy"></span><span class="tile__cap"><span class="tile__name">${nameHtml(L(p.name, l))}</span><span class="tile__tags">${esc(tags(p, l))}</span></span></a>`).join('');
// the hero slogan: one row per line of the text, the middle row large, each word its own span (main.js does the same)
const sloganFor = l => { const rows = String(t('hero.slogan', l)).split('\n').map(r => r.trim()).filter(Boolean); const big = rows.length >= 3 ? 1 : -1; return rows.map((r, i) => `<span class="sl__l${i === big ? ' sl__big' : ''}">${r.split(/\s+/).map(w => `<span class="sl__w">${esc(w)}</span>`).join(' ')}</span>`).join(' '); };
const putSlogan = (h, l) => h.replace(/(<p class="hero__slogan"[^>]*>)[\s\S]*?(<\/p>)/, (m, o, c) => o + sloganFor(l) + c);
const sitesList = `<ul>${S.map(s => `<li><a href="${esc(s.url)}">${esc(s.label)}</a></li>`).join('')}</ul>`;

let ar = readFileSync(root + 'index.html', 'utf8');
ar = put(ar, 'ld', ldTag({ '@context': 'https://schema.org', '@graph': [org, website, works] }));
ar = put(ar, 'track', trackHead);
ar = put(ar, 'works', tilesFor('ar'));
ar = put(ar, 'sites', sitesList);
ar = putSlogan(ar, 'ar');
ar = stamp(ar);
writeFileSync(root + 'index.html', ar);

// English: the same page, with the English words already in place for anyone who reads the HTML
const EN_TITLE = 'WASB Studio | Logo and brand identity design, websites and company profiles in Saudi Arabia';
const EN_DESC = 'WASB Studio is a design studio in Riyadh for startups and SMEs across Saudi Arabia: logo and brand identity design, rebranding, company profiles, brochures and websites.';
const meta = (h, attr, key, val) => h.replace(new RegExp(`(<meta ${attr}="${key}" content=")[^"]*(")`), (m, a, b) => a + esc(val) + b);
let en = ar.replace('<html lang="ar" dir="rtl">', '<html lang="en" dir="ltr">');
en = en.replace(/<title>[^<]*<\/title>/, `<title>${esc(EN_TITLE)}</title>`);
en = meta(en, 'name', 'description', EN_DESC);
en = meta(en, 'property', 'og:title', 'WASB Studio | Brand identity, websites and company profiles');
en = meta(en, 'property', 'og:description', EN_DESC);
en = meta(en, 'property', 'og:locale', 'en_US');
en = meta(en, 'property', 'og:locale:alternate', 'ar_SA');
en = meta(en, 'property', 'og:url', SITE + 'en/');
en = meta(en, 'property', 'og:image:alt', 'WASB Studio, the design and brand identity studio of Blue Network');
en = meta(en, 'name', 'twitter:description', EN_DESC);
en = meta(en, 'name', 'twitter:title', 'وثب استوديو | WASB Studio');
en = en.split(SITE + 'assets/share-wasb-v2.jpg').join(SITE + 'assets/share-en.jpg');
en = en.replace('<link rel="canonical" href="https://wasb.studio/">', '<link rel="canonical" href="https://wasb.studio/en/">');
en = en.replace(/(<([a-z0-9]+)\b[^>]*\sdata-i18n="([^"]+)"[^>]*>)([^<]*)(<\/\2>)/g, (m, open, tag, key, text, close) => open + esc(t(key, 'en')) + close);
en = en.replace(/(\sdata-i18n-label="([^"]+)"\s+aria-label=")[^"]*"/g, (m, a, key) => a + esc(t(key, 'en')) + '"');
en = en.replace('id="langToggle" aria-label="Switch to English">EN<', 'id="langToggle" aria-label="التبديل إلى العربية">عربي<');
en = put(en, 'works', tilesFor('en'));
en = putSlogan(en, 'en');
write('en/index.html', en);

// ---------- share images: each project's cover as a 1200x630 JPEG, cropped around its focus point ----------
// (chat apps show these when a project link is shared; WebP covers are often skipped)
const shareImg = new Map();
if (sharp) {
  rmSync(root + 'assets/share', { recursive: true, force: true });
  mkdirSync(root + 'assets/share', { recursive: true });
  for (const p of P) {
    const [w, h] = imgSize(p.cover);
    const [fx, fy] = (p.focus || '50% 50%').split(' ').map(v => (parseFloat(v) || 50) / 100);
    const k = Math.max(1200 / w, 630 / h), sw = Math.ceil(w * k), sh = Math.ceil(h * k);
    const name = `assets/share/${p.id}-${hash(p.cover + '|' + p.focus)}.jpg`;
    await sharp(root + abs(p.cover).slice(1)).resize(sw, sh)
      .extract({ left: Math.round(fx * (sw - 1200)), top: Math.round(fy * (sh - 630)), width: 1200, height: 630 })
      .flatten({ background: '#0E0E0E' }).jpeg({ quality: 82, mozjpeg: true }).toFile(root + name);
    shareImg.set(p.id, name);
  }
}

// ---------- project pages ----------
const symbols = ['wasb-symbol', 'wasb-word', 'wasb-latin', 'i-arrow', 'i-wa'].map(id => {
  const m = ar.match(new RegExp(`<symbol id="${id}"[\\s\\S]*?</symbol>`));
  if (!m) throw new Error('symbol missing: ' + id);
  return m[0];
}).join('\n  ') + `
  <symbol id="i-share" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></g></symbol>
  <symbol id="i-mail" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6.5 8.5-6.5"/></g></symbol>
  <symbol id="i-link" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></g></symbol>
  <symbol id="i-x" viewBox="0 0 24 24"><path fill="currentColor" d="M17.8 3h3.1l-6.8 7.7L22 21h-6.2l-4.9-6.4L5.3 21H2.2l7.3-8.3L2 3h6.4l4.4 5.8L17.8 3Zm-1.1 16.2h1.7L7.4 4.7H5.5l11.2 14.5Z"/></symbol>
  <symbol id="i-in" viewBox="0 0 24 24"><path fill="currentColor" d="M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM3 9.75h4v11H3v-11Zm6.5 0h3.8v1.5h.06c.53-1 1.83-2.05 3.77-2.05 4.03 0 4.77 2.65 4.77 6.1v5.45h-4v-4.83c0-1.15-.02-2.63-1.6-2.63-1.6 0-1.85 1.25-1.85 2.55v4.91h-3.95v-11Z"/></symbol>`;
const arrow = '<svg aria-hidden="true"><use href="#i-arrow"/></svg>';
const pad = n => String(n).padStart(2, '0');
// the works page's filters; a service on a project page links to the filter that holds it
const WALL_FILTERS = { identity: ['identity', 'logo', 'merch', 'signage'], profile: ['profile'], website: ['website'] };
const filterOf = k => Object.keys(WALL_FILTERS).find(f => WALL_FILTERS[f].includes(k));
function facts(p, l) {
  const svc = p.tags.filter(k => T[k]).map(k => { const f = filterOf(k); return f ? `<a href="${base(l)}work/?type=${f}">${esc(T[k][l])}</a>` : `<span>${esc(T[k][l])}</span>`; });
  const rows = [];
  if (svc.length) rows.push(`<div><dt>${esc(t('page.services', l))}</dt><dd>${svc.join('<i aria-hidden="true"> · </i>')}</dd></div>`);
  if (p.year) rows.push(`<div><dt>${esc(t('page.year', l))}</dt><dd>${esc(p.year)}</dd></div>`);
  return rows.length ? `<dl class="phead__facts">${rows.join('')}</dl>` : '';
}
// the back link's arrow points the way back: right in Arabic, left in English
const backChev = l => `<svg class="pg__chev" viewBox="0 0 24 24" aria-hidden="true"><path d="${l === 'ar' ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
// the project opens on the image its card showed: the cover leads the gallery, at full width.
// If the cover was half of a pair, its partner stands alone at full width.
function withCover(p) {
  const items = (p.gallery || []).map(g => ({ src: gsrc(g), half: !!(g && g.half) }));
  const k = items.findIndex(g => abs(g.src) === abs(p.cover));
  if (k >= 0) {
    // pairs form the way galLayout forms them: two halves in a row
    for (let i = 0; i < items.length - 1; i++) if (items[i].half && items[i + 1].half) { if (i === k) items[i + 1].half = false; if (i + 1 === k) items[i].half = false; i++; }
    items.splice(k, 1);
  }
  return [{ src: p.cover, half: false }, ...items];
}
function gallery(p, l) {
  const alt = esc(L(p.name, l) + ' · ' + tags(p, l));
  const figs = galLayout(withCover(p)).map((g, i) => {
    const [w, h] = imgSize(g.src), bg = tone.get(abs(g.src));
    const load = i === 0 ? 'fetchpriority="high"' : i < 3 ? 'loading="eager" decoding="async"' : 'loading="lazy" decoding="async"';
    return `<figure class="gal__it${g.full ? ' is-full' : ''}${i === 0 ? ' is-lead' : ''}" style="--r:${g.r.toFixed(4)};--s:${g.s.toFixed(4)}${bg ? ';--tone:' + bg : ''}"><img src="${abs(g.src)}" alt="${alt}" width="${w}" height="${h}" ${load}></figure>`;
  });
  // the lead image sits in the header, so on phones it comes straight after the title, before the about text
  return { lead: figs[0], rest: `<section class="gal">${figs.slice(1).join('')}</section>` };
}
const tile = (p, l) => `<a class="tile" href="${workPath(p.id, l)}" style="--focus:${esc(p.focus || '50% 50%')}${grey(p.cover) ? ';--tone:' + grey(p.cover) : ''}" aria-label="${esc(L(p.name, l))}: ${esc(t('plate.open', l))}"><img src="${abs(p.cover)}" alt="${esc(L(p.line, l))}" loading="lazy" decoding="async"><span class="tile__cap"><span class="tile__name">${nameHtml(L(p.name, l))}</span><span class="tile__tags">${esc(tags(p, l))}</span></span><span class="tile__go" aria-hidden="true">${arrow}</span></a>`;

// one frame for every inner page: head, bar, footer
function shell(l, { path, title, desc, image, type = 'website', ld, body, back }) {
  const other = l === 'ar' ? 'en' : 'ar';
  const studio = l === 'ar' ? 'وثب استوديو' : 'WASB Studio';
  const url = SITE + base(l).slice(1) + path, arUrl = SITE + path, enUrl = SITE + 'en/' + path;
  return `<!doctype html>
<html lang="${l}" dir="${l === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | ${esc(studio)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="ar" href="${arUrl}">
<link rel="alternate" hreflang="en" href="${enUrl}">
<link rel="alternate" hreflang="x-default" href="${arUrl}">
<meta name="robots" content="index, follow, max-image-preview:large">
<meta name="theme-color" content="#0E0E0E">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="وثب استوديو | WASB Studio">
<meta property="og:locale" content="${l === 'ar' ? 'ar_SA' : 'en_US'}">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)} | ${esc(studio)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${image}">
<meta property="og:image:secure_url" content="${image}">${/\.jpg$/.test(image) ? `
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">` : ''}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)} | ${esc(studio)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${image}">
${ldTag(ld)}
${trackHead}
<link rel="icon" type="image/svg+xml" href="/assets/wasb/symbol.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Alexandria:wght@300;400;500;600;700;800;900&family=IBM+Plex+Sans+Arabic:wght@300;400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/style.css?v=${VC}">
</head>
<body class="pg">
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  ${symbols}
</defs></svg>
<header class="pg__bar">
  <div class="pg__start">
    <a class="pg__home" href="${base(l)}" aria-label="${esc(studio)}">
      <svg class="pg__sym" viewBox="0 0 263 358" aria-hidden="true"><use href="#wasb-symbol"/></svg>
      ${l === 'ar' ? '<svg class="pg__word" viewBox="0 0 257.7 90.3" aria-hidden="true"><use href="#wasb-word"/></svg>' : '<svg class="pg__word" viewBox="0 0 263.17 69.84" aria-hidden="true"><use href="#wasb-latin"/></svg>'}
    </a>${back ? `
    <a class="pg__back" href="${esc(back.href)}" data-back>${backChev(l)}<span>${esc(back.label)}</span></a>` : ''}
  </div>
  <div class="pg__nav">
    <a class="pg__lang" href="${base(other)}${path}" hreflang="${other}" lang="${other}">${other === 'en' ? 'EN' : 'عربي'}</a>
    <button class="menu-btn" type="button" id="burger" aria-expanded="false" aria-controls="menu" data-open="${esc(t('nav.menu', l))}" data-close="${esc(t('nav.close', l))}"><span class="menu-btn__roll">${esc(t('nav.menu', l))}</span></button>
  </div>
</header>
<div class="menu" id="menu" hidden>
  <nav class="menu__links" aria-label="${esc(t('nav.menu', l))}">
    <a href="${base(l)}work/">${esc(t('nav.works', l))}</a>
    <a href="${base(l)}work/?type=website">${esc(t('nav.sites', l))}</a>
    <a href="${base(l)}services/">${esc(t('nav.services', l))}</a>
    <a href="${base(l)}#approach">${esc(t('nav.approach', l))}</a>
    <a href="${base(l)}#about">${esc(t('nav.about', l))}</a>
    <a href="${base(l)}#contact">${esc(t('cta.start', l))}</a>
  </nav>
</div>
<main>
${body}
</main>
<footer class="foot wrap">
  <span>© <span class="year">${new Date().getFullYear()}</span> ${esc(t('foot.name', l))}</span>
  <a href="${base(l)}#contact">${esc(t('cta.start', l))}</a>
</footer>
<script src="/js/page.js?v=${VP}"></script>
</body>
</html>
`;
}

// the bar under every project: share it, or start a project about it on WhatsApp
function bar(name, url, l, src) {
  const wa = String(C.whatsapp || '').replace(/\D/g, '');
  const msg = t('page.waMsg', l).replace('{name}', name) + '\n' + url;
  const shareText = `${name} | ${l === 'ar' ? 'وثب استوديو' : 'WASB Studio'}`;
  const enc = encodeURIComponent;
  const ico = id => `<svg aria-hidden="true"><use href="#${id}"/></svg>`;
  const start = wa ? `https://wa.me/${wa}?text=${enc(msg)}` : `${base(l)}#contact`;
  return `<div class="pbar" id="pbar" data-url="${esc(url)}" data-title="${esc(shareText)}" data-copied="${esc(t('page.copied', l))}">
  <div class="pbar__in">
    <div class="pbar__share">
      <button class="pbar__btn" type="button" id="shareBtn" aria-expanded="false" aria-controls="shareMenu">${ico('i-share')}<span>${esc(t('page.share', l))}</span></button>
      <div class="share" id="shareMenu" hidden>
        <button type="button" data-copy>${ico('i-link')}${esc(t('page.copy', l))}</button>
        <a href="https://wa.me/?text=${enc(shareText + '\n' + url)}" target="_blank" rel="noopener">${ico('i-wa')}${esc(t('contact.whatsapp', l))}</a>
        <a href="https://x.com/intent/post?url=${enc(url)}&amp;text=${enc(shareText)}" target="_blank" rel="noopener">${ico('i-x')}${esc(t('contact.x', l))}</a>
        <a href="https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}" target="_blank" rel="noopener">${ico('i-in')}${esc(t('contact.linkedin', l))}</a>
        <a href="mailto:?subject=${enc(shareText)}&amp;body=${enc(url)}">${ico('i-mail')}${esc(t('contact.email', l))}</a>
      </div>
    </div>
    <span class="pbar__sep" aria-hidden="true"></span>
    <a class="pbar__btn pbar__btn--start" href="${esc(start)}" data-wa="${esc(src)}"${wa ? ' target="_blank" rel="noopener"' : ''}><span>${esc(t('cta.start', l))}</span></a>
  </div>
</div>`;
}

// similar work: most shared services first, then the nearest in the list
function similar(p, i) {
  const n = P.length;
  return P.map((q, k) => ({ q, k, score: q.tags.filter(x => p.tags.includes(x)).length, dist: (k - i + n) % n }))
    .filter(x => x.q !== p)
    .sort((a, b) => b.score - a.score || a.dist - b.dist)
    .slice(0, 4).map(x => x.q);
}
const chev = l => `<svg class="pg__chev" viewBox="0 0 24 24" aria-hidden="true"><path d="${l === 'ar' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function page(p, i, l) {
  const other = l === 'ar' ? 'en' : 'ar';
  const n = P.length, next = P[(i + 1) % n];
  const name = L(p.name, l), line = L(p.line, l), about = L(p.about, l);
  const studio = l === 'ar' ? 'وثب استوديو' : 'WASB Studio';
  const desc = [line, tags(p, l)].filter(Boolean).join('. ') + (about ? '. ' + about.replace(/\s+/g, ' ').slice(0, 150) : '');
  const url = SITE + workPath(p.id, l).slice(1);
  const ld = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'CreativeWork', '@id': url + '#work', name, alternateName: L(p.name, other), headline: name, description: desc, url, inLanguage: l,
      image: [p.cover, ...gimgs(p)].filter((s, k, a) => a.indexOf(s) === k).slice(0, 12).map(full),
      keywords: tags(p, l), dateCreated: p.year || undefined, creator: { '@type': 'ProfessionalService', '@id': SITE + '#studio', name: 'وثب استوديو', url: SITE } },
    { '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: studio, item: SITE + base(l).slice(1) },
      { '@type': 'ListItem', position: 2, name: t('nav.works', l), item: SITE + base(l).slice(1) + 'work/' },
      { '@type': 'ListItem', position: 3, name, item: url } ] }
  ] };
  const gal = gallery(p, l);
  const body = `  <article>
    <header class="phead">
      <div class="phead__top">
        <p class="pg__crumb"><a href="${base(l)}work/">${esc(t('nav.works', l))}</a> <span aria-hidden="true">/</span> ${pad(i + 1)}</p>
        <nav class="pg__pn" aria-label="${esc(t('nav.works', l))}">
          <a href="${workPath(next.id, l)}" rel="next">${esc(t('page.next', l))}${chev(l)}</a>
        </nav>
      </div>
      <div class="phead__main${about ? '' : ' is-single'}">
        <div class="phead__id">
          <h1 class="phead__title">${titleHtml(name)}</h1>
          <p class="phead__line">${esc(line)}</p>
          ${facts(p, l)}
        </div>
        ${about ? `<div class="phead__about"><h2>${esc(t('page.about', l))}</h2><p>${esc(about)}</p></div>` : ''}
        ${gal.lead}
      </div>
    </header>
    ${gal.rest}
  </article>
  <section class="similar" aria-labelledby="similarTitle">
    <div class="similar__head"><h2 id="similarTitle">${esc(t('page.similar', l))}</h2><a href="${base(l)}work/">${esc(t('page.all', l))}${chev(l)}</a></div>
    <div class="similar__grid">${similar(p, i).map(q => tile(q, l)).join('')}</div>
  </section>
${bar(name, url, l, 'project:' + p.id)}`;
  return shell(l, { path: `work/${p.id}/`, title: name, desc, image: full(shareImg.get(p.id) || p.cover), type: 'article', ld, body, back: { href: base(l) + 'work/', label: t('nav.works', l) } });
}

// /sites/ moved into the works page, on its websites tab
function sitesMoved(l) {
  const to = `${base(l)}work/?type=website`;
  return `<!doctype html>
<html lang="${l}" dir="${l === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex, follow">
<title>${esc(t('worksPage.title', l))}</title>
<link rel="canonical" href="${SITE}${to.slice(1)}">
<meta http-equiv="refresh" content="0; url=${to}">
<script>location.replace(${JSON.stringify(to)})</script>
</head>
<body><a href="${to}">${esc(t('worksPage.title', l))}</a></body>
</html>
`;
}

const siteTileFor = (x, l) => `<a class="tile tile--site" data-tags="website" href="${esc(x.url)}" target="_blank" rel="noopener"${grey(x.src) ? ` style="--tone:${grey(x.src)}"` : ''} aria-label="${esc(x.label)}: ${esc(t('page.visit', l))}"><span class="tile__ext" aria-hidden="true">${esc(t('page.visit', l))}${arrow}</span><img src="${abs(x.src)}" alt="${esc(t('nav.sites', l) + ' · ' + x.label)}" loading="lazy" decoding="async"><span class="tile__cap"><span class="tile__kind">${esc((T.website && T.website[l]) || t('nav.sites', l))}</span><span class="tile__name" dir="ltr">${esc(x.label)}</span></span><span class="tile__go" aria-hidden="true">${arrow}</span></a>`;

// ---------- service pages: /services/<id>/ and the /services/ hub ----------
const waNum = String(C.whatsapp || '').replace(/\D/g, '');
const svcItems = (s, l) => ['a', 'b', 'c', 'd'].map(k => `svc.${s.svc}.${k}`).filter(k => I.ar[k]).map(k => t(k, l));
// questions every service page answers, then the service's own (content/services.json); answers use only facts the site already states
function svcFaq(s, l) {
  const list = (l === 'ar' ? '، ' : ', ');
  const fill = x => x.replace('{sites}', S.map(z => z.label).join(list)).replace('{wa}', waNum ? intl(waNum) : '').replace('{email}', C.email || '');
  return [
    { q: t('svcPage.qGet', l), a: svcItems(s, l).join(list) + (l === 'ar' ? '.' : '.') },
    ...(s.faq || []).map(f => ({ q: L(f.q, l), a: fill(L(f.a, l)) })),
    { q: t('svcPage.qArea', l), a: t('svcPage.aArea', l) },
    ...(waNum || C.email ? [{ q: t('svcPage.qStart', l), a: fill(t('svcPage.aStart', l)) }] : [])
  ];
}
// related work: the service's projects, the ones on the home page first; websites show the launched sites
function svcWork(s, l) {
  if (s.filter === 'website') return S.slice(0, 4).map(x => siteTileFor(x, l));
  const keys = WALL_FILTERS[s.filter] || [];
  return P.filter(p => p.tags.some(k => keys.includes(k))).sort((a, b) => (b.featured !== false) - (a.featured !== false)).slice(0, 4).map(p => tile(p, l));
}
const waBtn = (s, l, cls = '') => {
  if (!waNum) return `<a class="svc-btn${cls}" href="${base(l)}#contact"><span>${esc(t('cta.start', l))}</span>${arrow}</a>`;
  const msg = t('svcPage.waMsg', l).replace('{name}', L(s.name, l)) + '\n' + SITE + svcPath(s, l).slice(1);
  return `<a class="svc-btn${cls}" href="https://wa.me/${waNum}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener" data-wa="service:${s.id}"><svg aria-hidden="true"><use href="#i-wa"/></svg><span>${esc(t('svcPage.ask', l))}</span></a>`;
};
function servicePage(s, l) {
  const name = L(s.name, l), title = L(s.title, l), url = SITE + svcPath(s, l).slice(1);
  const lede = t(`svc.${s.svc}.text`, l), about = L(s.about, l);
  const desc = `${about} ${lede}`.replace(/\s+/g, ' ').trim();
  const faq = svcFaq(s, l), work = svcWork(s, l);
  const studio = l === 'ar' ? 'وثب استوديو' : 'WASB Studio';
  const ld = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'Service', '@id': SITE + svcPath(s, 'ar').slice(1) + '#service', name, alternateName: L(s.name, l === 'ar' ? 'en' : 'ar'), serviceType: name, description: desc, url, inLanguage: l,
      provider: { '@type': 'ProfessionalService', '@id': SITE + '#studio', name: 'وثب استوديو', url: SITE },
      areaServed: { '@type': 'Country', name: 'Saudi Arabia' },
      hasOfferCatalog: { '@type': 'OfferCatalog', name: t('svcPage.get', l), itemListElement: svcItems(s, l).map(x => ({ '@type': 'Offer', itemOffered: { '@type': 'Service', name: x } })) } },
    { '@type': 'FAQPage', mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
    { '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: studio, item: SITE + base(l).slice(1) },
      { '@type': 'ListItem', position: 2, name: t('nav.services', l), item: SITE + base(l).slice(1) + 'services/' },
      { '@type': 'ListItem', position: 3, name, item: url } ] }
  ] };
  const body = `  <header class="case__head">
    <div class="wrap">
      <div>
        <p class="pg__crumb"><a href="${base(l)}">${esc(t('page.home', l))}</a> <span aria-hidden="true">/</span> <a href="${base(l)}services/">${esc(t('nav.services', l))}</a></p>
        <h1 class="case__title">${esc(name)}</h1>
        <p class="case__line">${esc(lede)}</p>
      </div>
      <div class="svc-head__cta">${waBtn(s, l)}</div>
    </div>
  </header>
  <section class="svc wrap">
    <div class="svc__col"><h2>${esc(t('svcPage.offer', l))}</h2><p>${esc(about)}</p></div>
    <div class="svc__col"><h2>${esc(t('svcPage.get', l))}</h2><ul class="svc__list">${svcItems(s, l).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
  </section>${work.length ? `
  <section class="similar" aria-labelledby="svcWork">
    <div class="similar__head"><h2 id="svcWork">${esc(t(`svc.${s.svc}.cta`, l))}</h2><a href="${base(l)}work/?type=${s.filter}">${esc(t('page.all', l))}${chev(l)}</a></div>
    <div class="similar__grid">${work.join('')}</div>
  </section>` : ''}
  <section class="faq wrap" aria-labelledby="svcFaq">
    <h2 id="svcFaq">${esc(t('svcPage.faq', l))}</h2>
    ${faq.map((f, k) => `<details${k === 0 ? ' open' : ''}><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('\n    ')}
  </section>
  <section class="svc-end wrap">
    <h2>${esc(t('contact.title', l))}</h2>
    <p>${esc(t('contact.lede', l))}</p>
    ${waBtn(s, l)}
  </section>`;
  // the share image: the cover of the service's first project (1200x630), else the site's own
  const lead = P.find(p => p.featured !== false && p.tags.some(k => (WALL_FILTERS[s.filter] || []).includes(k)) && shareImg.has(p.id));
  const image = lead ? full(shareImg.get(lead.id)) : SITE + `assets/share-${l}.jpg`;
  return shell(l, { path: `services/${s.id}/`, title, desc, image, ld, body, back: { href: base(l) + 'services/', label: t('nav.services', l) } });
}
function servicesHub(l) {
  const title = l === 'ar' ? 'خدمات التصميم والهوية البصرية في السعودية' : 'Design and brand identity services in Saudi Arabia', desc = t('services.title', l) + ' ' + SV.map(s => L(s.name, l)).join(l === 'ar' ? '، ' : ', ') + '.';
  const url = SITE + base(l).slice(1) + 'services/';
  const ld = { '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, description: desc, url, inLanguage: l, about: { '@id': SITE + '#studio' },
    mainEntity: { '@type': 'ItemList', itemListElement: SV.map((s, k) => ({ '@type': 'ListItem', position: k + 1, name: L(s.name, l), url: SITE + svcPath(s, l).slice(1) })) } };
  const body = `  <header class="case__head">
    <div class="wrap">
      <div>
        <p class="pg__crumb"><a href="${base(l)}">${esc(t('page.home', l))}</a> <span aria-hidden="true">/</span> ${esc(t('nav.services', l))}</p>
        <h1 class="case__title">${esc(t('services.title', l))}</h1>
      </div>
    </div>
  </header>
  <section class="svc-rows wrap">
    ${SV.map((s, k) => `<a class="svc-row" href="${svcPath(s, l)}"><span class="svc-row__n">${pad(k + 1)}</span><span class="svc-row__t"><h2>${esc(L(s.name, l))}</h2><p>${esc(t(`svc.${s.svc}.text`, l))}</p></span><span class="svc-row__go" aria-hidden="true">${arrow}</span></a>`).join('\n    ')}
  </section>`;
  return shell(l, { path: 'services/', title, desc, image: SITE + `assets/share-${l}.jpg`, ld, body });
}

// every project, shown on the home page or not, with the same filters as the home page
function worksPage(l) {
  const title = t('worksPage.title', l), desc = t('worksPage.note', l);
  const url = SITE + base(l).slice(1) + 'work/';
  const ld = { '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, description: desc, url, inLanguage: l,
    about: { '@id': SITE + '#studio' },
    mainEntity: { '@type': 'ItemList', itemListElement: [...P.map(p => ({ url: SITE + workPath(p.id, l).slice(1), name: L(p.name, l) })), ...S.map(x => ({ url: x.url, name: x.label }))].map((x, k) => ({ '@type': 'ListItem', position: k + 1, ...x })) } };
  const used = Object.keys(WALL_FILTERS).filter(f => f === 'website' ? S.length || P.some(p => p.tags.includes('website')) : P.some(p => p.tags.some(k => WALL_FILTERS[f].includes(k))));
  const siteTile = x => siteTileFor(x, l);
  const body = `  <header class="case__head">
    <div class="wrap">
      <div>
        <p class="pg__crumb"><a href="${base(l)}">${esc(t('page.home', l))}</a> <span aria-hidden="true">/</span> ${esc(t('nav.works', l))}</p>
        <h1 class="case__title">${esc(title)}</h1>
        <p class="case__line">${esc(desc)}</p>
      </div>
    </div>
  </header>
  <section class="wall wrap" data-filters='${esc(JSON.stringify(WALL_FILTERS))}'>
    <div class="filters wall__filters" role="group" aria-label="${esc(t('nav.works', l))}">
      <button type="button" class="is-on" data-filter="all" aria-pressed="true">${esc(t('filter.all', l))}</button>${used.map(f => `
      <button type="button" data-filter="${f}" aria-pressed="false">${esc(t('filter.' + f, l))}</button>`).join('')}
    </div>
    <div class="wall__grid">${P.map(p => tile(p, l).replace('<a class="tile"', `<a class="tile" data-tags="${esc(p.tags.join(' '))}"`)).join('')}${S.map(siteTile).join('')}</div>
  </section>`;
  return shell(l, { path: 'work/', title, desc, image: SITE + `assets/share-${l}.jpg`, ld, body });
}

for (const dir of ['work', 'en/work', 'sites', 'en/sites', 'services', 'en/services']) rmSync(root + dir, { recursive: true, force: true });
for (const l of ['ar', 'en']) {
  write(`${base(l).slice(1)}services/index.html`, servicesHub(l));
  SV.forEach(s => write(`${base(l).slice(1)}services/${s.id}/index.html`, servicePage(s, l)));
}
P.forEach((p, i) => { write(`work/${p.id}/index.html`, page(p, i, 'ar')); write(`en/work/${p.id}/index.html`, page(p, i, 'en')); });
write('work/index.html', worksPage('ar')); write('en/work/index.html', worksPage('en'));
write('sites/index.html', sitesMoved('ar')); write('en/sites/index.html', sitesMoved('en'));

// ---------- sitemap.xml ----------
const today = new Date().toISOString().slice(0, 10);
const entry = (arPath, enPath, imgs) => [arPath, enPath].map(loc => `  <url>
    <loc>${SITE}${loc}</loc>
    <lastmod>${today}</lastmod>
    <xhtml:link rel="alternate" hreflang="ar" href="${SITE}${arPath}"/>
    <xhtml:link rel="alternate" hreflang="en" href="${SITE}${enPath}"/>
${imgs.map(s => `    <image:image><image:loc>${full(s)}</image:loc></image:image>`).join('\n')}
  </url>`).join('\n');
writeFileSync(root + 'sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${entry('', 'en/', P.map(p => p.cover))}
${entry('services/', 'en/services/', [])}
${SV.map(s => entry(`services/${s.id}/`, `en/services/${s.id}/`, [])).join('\n')}
${entry('work/', 'en/work/', P.map(p => p.cover))}
${P.map(p => entry(`work/${p.id}/`, `en/work/${p.id}/`, [p.cover, ...gimgs(p)].filter((s, k, a) => a.indexOf(s) === k).slice(0, 30))).join('\n')}
</urlset>
`);

// ---------- llms.txt ----------
writeFileSync(root + 'llms.txt', `# وثب استوديو (WASB Studio)

> استوديو تصميم وهوية بصرية في الرياض، المملكة العربية السعودية، وهو الذراع الإبداعي لـ Blue Network. يعمل مع الشركات الناشئة والمتوسطة في جميع القطاعات داخل السعودية.
> WASB Studio is the design and brand identity studio of Blue Network, based in Riyadh, Saudi Arabia, working with startups and SMEs across all sectors in Saudi Arabia.

- العربية: ${SITE}
- English: ${SITE}en/

## الخدمات / Services

${SV.map(s => `- [${s.name.ar} / ${s.name.en}](${SITE}services/${s.id}/): ${s.about.ar} ${s.about.en} (English: ${SITE}en/services/${s.id}/)`).join('\n')}

## أسئلة شائعة / FAQ

${svcFaq(SV[0], 'ar').slice(-2).map((f, k) => { const e = svcFaq(SV[0], 'en').slice(-2)[k]; return `- ${f.q} ${f.a}\n  ${e.q} ${e.a}`; }).join('\n')}

## أعمال مختارة / Selected work

${P.map(p => `- [${p.name.ar} / ${p.name.en}](${SITE}work/${p.id}/): ${p.line.ar}. ${p.line.en}. (${tags(p, 'ar')} / ${tags(p, 'en')})${p.year ? ' ' + p.year : ''}`).join('\n')}

## مواقع أطلقناها / Websites we launched

${S.map(s => `- [${s.label}](${s.url})`).join('\n')}

## التواصل / Contact

${C.whatsapp ? `- واتساب / WhatsApp: https://wa.me/${C.whatsapp}\n` : ''}${(C.phones || []).length ? `- هاتف / Phone: ${C.phones.map(intl).join('، ')}\n` : ''}${C.email ? `- البريد / Email: ${C.email}\n` : ''}- العنوان / Address: حي الفلاح، الرياض، المملكة العربية السعودية (Al Falah, Riyadh, Saudi Arabia)
- الموقع / Website: ${SITE}
- Blue Network: https://blue-network.sa/
`);
console.log(`build: ok · ${P.length} works · ${S.length} sites (${S.filter(x => x.featured !== false).length} on the home page) · ${P.length * 2} project pages`);
