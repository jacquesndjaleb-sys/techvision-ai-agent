"use strict";

const fs = require("node:fs");
const path = require("node:path");

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite";
const FACEBOOK_API_VERSION = "v27.0";

const REQUEST_TIMEOUT_MS = 20000;
const GEMINI_TIMEOUT_MS = 60000;
const IMAGE_TIMEOUT_MS = 25000;

const MAX_NEWS_PER_SOURCE = 6;
const MAX_NEWS_TOTAL = 120;
const MAX_ARTICLE_AGE_HOURS = Number(process.env.MAX_ARTICLE_AGE_HOURS) || 72;
const MAX_DESCRIPTION_CHARS = 350;

const MIN_IMAGE_BYTES = 5 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const HISTORY_FILE = path.join("data", "history.json");
const HISTORY_LIMIT = 200;
const DUPLICATE_PROTECTION_DAYS = 30;
const PUBLICATION_FILE = "publication.md";

const USER_AGENT =
  "Mozilla/5.0 (compatible; TechVisionAIAgent/2.0; +https://github.com/jacquesndjaleb-sys/techvision-ai-agent)";

// Une source inaccessible est simplement ignorée : n'hésitez pas à en ajouter.
const SOURCES = [
  { name: "BBC Technology", url: "https://feeds.bbci.co.uk/news/technology/rss.xml" },
  { name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index" },
  { name: "Wired", url: "https://www.wired.com/feed/rss" },
  { name: "Engadget", url: "https://www.engadget.com/rss.xml" },
  { name: "MIT Technology Review", url: "https://www.technologyreview.com/feed/" },
  { name: "Neuralink & interfaces cerveau-machine", url: "https://news.google.com/rss/search?q=Neuralink+OR+%22brain-computer+interface%22+OR+%22brain+chip%22&hl=fr&gl=FR&ceid=FR:fr" },
  { name: "NASA Science", url: "https://science.nasa.gov/feed/" },
  { name: "Space.com", url: "https://www.space.com/feeds.xml" },
  { name: "European Southern Observatory", url: "https://www.eso.org/public/blog/feed/" },
  { name: "SARAO – Observatoire sud-africain de radioastronomie", url: "https://www.sarao.ac.za/media-releases/feed/" },
  { name: "IEEE Spectrum – Robotique", url: "https://spectrum.ieee.org/feeds/topic/robotics.rss" },
  { name: "The Robot Report", url: "https://www.therobotreport.com/feed/" },
  { name: "Tech Xplore – Robotique", url: "https://techxplore.com/rss-feed/robotics-news/" },
  { name: "SETI Institute – Recherche de vie extraterrestre", url: "https://www.seti.org/rss.xml" },
  { name: "Futura Sciences – Actualités scientifiques et technologiques", url: "https://www.futura-sciences.com/rss/actualites.xml" },
  { name: "GEIPAN – Enquêtes officielles sur les PAN (CNES)", url: "https://www.geipan.fr/rss.xml" },
  { name: "The Black Vault – Archives documentaires OVNI/PAN", url: "https://www.theblackvault.com/documentarchive/feed/" },
  { name: "OpenMinds – Actualités et enquêtes ufologiques", url: "https://openminds.tv/feed/" },
  { name: "Liberation Times – Journalisme sur les PAN", url: "https://www.liberationtimes.com/?format=rss" }
];

// Sources conservées dans le code mais suspendues : seules les sources ci-dessous
// sont interrogées. Les autres pourront être réactivées ultérieurement.
const ACTIVE_SOURCE_NAMES = new Set([
  "Neuralink & interfaces cerveau-machine",
  "NASA Science",
  "Space.com",
  "European Southern Observatory",
  "SARAO – Observatoire sud-africain de radioastronomie",
  "SETI Institute – Recherche de vie extraterrestre",
  "Futura Sciences – Actualités scientifiques et technologiques",
  "GEIPAN – Enquêtes officielles sur les PAN (CNES)",
  "The Black Vault – Archives documentaires OVNI/PAN",
  "OpenMinds – Actualités et enquêtes ufologiques",
  "Liberation Times – Journalisme sur les PAN"
]);
const ACTIVE_CATEGORIES = new Set(["sciences", "ufologie", "astronomie_espace"]);

// ---------------------------------------------------------------------------
// Utilitaires de texte et de XML
// ---------------------------------------------------------------------------

// Décode les entités HTML courantes. &amp; est traité en dernier pour éviter les doubles décodages.
function decodeEntities(value) {
  return String(value)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

function unwrapCdata(value) {
  return String(value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function stripTags(value) {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ");
}

// Nettoie le HTML et les CDATA sans conserver les balises (y compris le HTML encodé en entités).
function cleanText(value = "") {
  let text = decodeEntities(stripTags(unwrapCdata(value)));
  if (/<\/?[a-z][^>]*>/i.test(text)) text = stripTags(text);
  return text.replace(/\s+/g, " ").trim();
}

function tagRegExp(tagName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}\\s*>`, "i");
}

// Contenu texte d'une balise XML (sans HTML).
function extractTag(xml, tagName) {
  const match = xml.match(tagRegExp(tagName));
  return match ? cleanText(match[1]) : "";
}

// Contenu brut d'une balise, avec son HTML décodé (utile pour retrouver les <img>).
function extractRaw(xml, tagName) {
  const match = xml.match(tagRegExp(tagName));
  return match ? decodeEntities(unwrapCdata(match[1])) : "";
}

// Valeur d'un attribut dans une balise ouvrante.
function getAttr(tag, name) {
  const match = tag.match(new RegExp(`(?:^|[\\s<])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return match ? decodeEntities(match[1] ?? match[2] ?? "").trim() : "";
}

function truncate(text, max) {
  if (text.length <= max) return text;
  return `${text.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

// ---------------------------------------------------------------------------
// Lecture des flux RSS / Atom
// ---------------------------------------------------------------------------

function extractLink(block) {
  // Atom : <link rel="alternate" href="..."/>
  for (const [, attrs] of block.matchAll(/<link\b([^>]*?)\/?>/gi)) {
    const href = getAttr(attrs, "href");
    const rel = getAttr(attrs, "rel");
    if (href && (!rel || rel === "alternate")) return href;
  }
  // RSS : <link>https://...</link>
  const link = extractTag(block, "link");
  if (/^https?:\/\//i.test(link)) return link;
  const guid = extractTag(block, "guid");
  return /^https?:\/\//i.test(guid) ? guid : "";
}

function isUsableImageUrl(url) {
  return (
    /^https?:\/\//i.test(url) &&
    !/(?:pixel|1x1|spacer|feedburner|doubleclick|\.svg(?:\?|$))/i.test(url)
  );
}

// Cherche une image dans un élément de flux (media:content, thumbnail, enclosure, <img>).
function extractFeedImage(block) {
  const candidates = [];

  for (const [tag] of block.matchAll(/<media:content\b[^>]*>/gi)) {
    const type = getAttr(tag, "type");
    const medium = getAttr(tag, "medium");
    const url = getAttr(tag, "url");
    if (url && (medium === "image" || type.startsWith("image/") || (!type && !medium))) {
      candidates.push(url);
    }
  }
  for (const [tag] of block.matchAll(/<media:thumbnail\b[^>]*>/gi)) {
    candidates.push(getAttr(tag, "url"));
  }
  for (const [tag] of block.matchAll(/<enclosure\b[^>]*>/gi)) {
    if (getAttr(tag, "type").startsWith("image/")) candidates.push(getAttr(tag, "url"));
  }

  const html = ["content:encoded", "description", "content", "summary"]
    .map(tag => extractRaw(block, tag))
    .join("\n");
  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    candidates.push(getAttr(tag, "src"));
  }

  return candidates.find(isUsableImageUrl) || "";
}

function parseFeed(xml, source) {
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(match => match[2]);

  return blocks
    .map(block => {
      const description =
        extractTag(block, "description") ||
        extractTag(block, "summary") ||
        extractTag(block, "content:encoded") ||
        extractTag(block, "content");
      const date =
        extractTag(block, "pubDate") ||
        extractTag(block, "published") ||
        extractTag(block, "updated") ||
        extractTag(block, "dc:date");

      return {
        source: source.name,
        title: extractTag(block, "title"),
        link: extractLink(block),
        description: truncate(description, MAX_DESCRIPTION_CHARS),
        date,
        timestamp: Date.parse(date) || 0,
        feedImage: extractFeedImage(block)
      };
    })
    .filter(item => item.title && /^https?:\/\//i.test(item.link));
}

async function getNews(source) {
  try {
    console.log(`Lecture de la source : ${source.name}`);

    const response = await fetch(source.url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5"
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (!response.ok) throw new Error(`Erreur HTTP ${response.status}`);

    const news = parseFeed(await response.text(), source)
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, MAX_NEWS_PER_SOURCE);

    console.log(`  → ${news.length} actualités (${news.filter(n => n.feedImage).length} avec image).`);
    return news;
  } catch (error) {
    console.error(`  → Source inaccessible (${source.name}) : ${error.message}`);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Historique (évite de republier la même actualité)
// ---------------------------------------------------------------------------

function loadHistory() {
  try {
    const data = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveHistory(history) {
  fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
  fs.writeFileSync(HISTORY_FILE, `${JSON.stringify(history.slice(-HISTORY_LIMIT), null, 2)}\n`, "utf8");
}

function normalizeTitle(title) {
  return title
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Classe les sujets pour suivre la diversité éditoriale dans l'historique.
function classifyCategory(article) {
  const text = normalizeTitle(String(article.title || "") + " " + String(article.description || ""));
  if (/ovni|ufo|uap|pan\b|phenomene aerospatial|phenomene aerien non identifie|geipan|mufon|observation inexpliqu|objet volant non identifi/.test(text)) return "ufologie";
  if (/galaxie|etoile|exoplanete|asteroide|comete|trou noir|nebuleuse|voie lactee|supernova|cosmologie|univers observable|nasa|esa |mission spatiale|sonde spatiale|fusee|lune|mars|satellite|orbite|exploration spatiale|station spatiale|astronaut|telescop|observatoire/.test(text)) return "astronomie_espace";
  if (/neuralink|interface cerveau|cerveau.machine|brain.computer|implant cerebral|neurotechnolog|neurone|neuroscien|decodage neural|decouverte scientifique|physique|biologie|genetique|cellule|fossile|climat|ocean|medecine|recherche scientifique|scientifique|evolution|paleontolog|archeolog|anthropolog|chimie|mathematique/.test(text)) return "sciences";
  const source = String(article.source || "");
  if (/GEIPAN|Black Vault|OpenMinds|Liberation Times/i.test(source)) return "ufologie";
  if (/NASA Science|Space\.com|European Southern Observatory|SARAO/i.test(source)) return "astronomie_espace";
  if (/Neuralink|SETI Institute|Futura Sciences/i.test(source)) return "sciences";
  return "hors_perimetre";
}

// Domaines institutionnels utilisés comme sources scientifiques primaires.
function isPrimaryScientificSource(url) {
  const host = String(url || "").toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
  return /(^|\.)((science\.)?nasa\.gov|nasa\.gov|esa\.int|eso\.org|noaa\.gov|usgs\.gov|cern\.ch|sarao\.ac\.za|geipan\.fr|cnes-geipan\.fr)$/.test(host);
}

// ---------------------------------------------------------------------------
// Visuel éditorial : photo recadrée + titre intégré
// ---------------------------------------------------------------------------

function escapeSvg(value) {
  return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function wrapHeadline(text, maxChars = 34, maxLines = 3) {
  const words = String(text || "").trim().split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    const next = line ? line + " " + word : word;
    if (next.length > maxChars && line) { lines.push(line); line = word; }
    else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = truncate(lines[maxLines - 1], maxChars - 1) + "…";
  }
  return lines;
}

function makeVisualHeadline(headline) {
  let text = String(headline || "")
    .replace(/[“”«»"'']/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[—–:;,.!?\s]+|[—–:;,.!?\s]+$/g, "")
    .trim();

  // Filet de sécurité : conserver une accroche courte sans couper au milieu d'un mot.
  const words = text.split(" ").filter(Boolean);
  while ((words.length > 6 || words.join(" ").length > 42) && words.length > 3) {
    words.pop();
  }
  return words.join(" ");
}

function getVisualTheme(category) {
  const themes = {
    technologie: { accent: "#26c6ff", soft: "#a8eaff", label: "TECHNOLOGIE" },
    ufologie: { accent: "#91b7ff", soft: "#d5e3ff", label: "UFOLOGIE" },
    sciences: { accent: "#ffc45c", soft: "#ffe3a6", label: "SCIENCES" },
    astronomie_espace: { accent: "#4de0d0", soft: "#b6fff5", label: "ASTRONOMIE & ESPACE" }
  };
  return themes[category] || themes.technologie;
}

async function addEditorialText(image, headline, source, visualHeadline = "") {
  if (!image) return null;
  try {
    const sharp = require("sharp");
    const width = 788, height = 1050;
    const visualTitle = makeVisualHeadline(visualHeadline || headline);
    const lines = wrapHeadline(visualTitle.toUpperCase(), 19, 3);
    const fontSize = lines.length > 2 ? 48 : lines.length > 1 ? 54 : 62;
    const lineGap = Math.round(fontSize * 1.12);
    const titleStartY = 805 - (lines.length - 1) * lineGap;
    const headlineSvg = lines.map((line, i) =>
      `<text x="54" y="${titleStartY + i * lineGap}" font-family="DejaVu Sans" font-size="${fontSize}" font-weight="900" fill="#ffffff" letter-spacing="-1.2" stroke="#07111d" stroke-opacity=".22" stroke-width="1.5" paint-order="stroke">${escapeSvg(line)}</text>`
    ).join("");

    const category = classifyCategory({ title: headline, description: "" });
    const theme = getVisualTheme(category);
    const safeSource = truncate(String(source || "TechVision").toUpperCase(), 30);
    const overlay = Buffer.from(`<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="leftShade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#030812" stop-opacity=".28"/>
          <stop offset=".52" stop-color="#030812" stop-opacity=".18"/>
          <stop offset="1" stop-color="#030812" stop-opacity=".82"/>
        </linearGradient>
        <linearGradient id="bottomShade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#030812" stop-opacity="0"/>
          <stop offset="1" stop-color="#030812" stop-opacity=".88"/>
        </linearGradient>
        <linearGradient id="accentLine" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="${theme.accent}"/>
          <stop offset="1" stop-color="${theme.accent}" stop-opacity="0"/>
        </linearGradient>
        <radialGradient id="photoGlow" cx=".85" cy=".12" r=".9">
          <stop offset="0" stop-color="${theme.accent}" stop-opacity=".20"/>
          <stop offset="1" stop-color="${theme.accent}" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="${width}" height="${height}" fill="url(#photoGlow)"/>
      <rect width="${width}" height="${height}" fill="url(#leftShade)"/>
      <rect y="570" width="${width}" height="480" fill="url(#bottomShade)"/>
      <rect x="0" y="0" width="${width}" height="5" fill="url(#accentLine)"/>

      <rect x="54" y="58" width="4" height="38" rx="2" fill="${theme.accent}"/>
      <text x="74" y="86" font-family="Arial, Helvetica, sans-serif" font-size="25" font-weight="800" letter-spacing="3.2" fill="#ffffff">TECHVISION</text>
      <rect x="54" y="600" width="230" height="38" rx="19" fill="#07111d" fill-opacity=".72" stroke="${theme.accent}" stroke-opacity=".8"/>
      <circle cx="74" cy="619" r="5" fill="${theme.accent}"/>
      <text x="90" y="625" font-family="Arial, Helvetica, sans-serif" font-size="14" font-weight="700" letter-spacing="1.2" fill="${theme.soft}">${escapeSvg(theme.label)}</text>

      ${headlineSvg}

      <rect x="54" y="948" width="680" height="1" fill="#ffffff" fill-opacity=".30"/>
      <text x="54" y="990" font-family="Arial, Helvetica, sans-serif" font-size="17" font-weight="600" letter-spacing="1.1" fill="#f1f5fa">${escapeSvg(safeSource)}</text>
      <text x="734" y="990" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" font-weight="700" letter-spacing="1.5" fill="${theme.soft}">L'ESSENTIEL</text>
    </svg>`);

    // Fond flou pour remplir le format vertical sans sacrifier les bords de la photo.
    const background = await sharp(image.buffer)
      .rotate()
      .resize(width, height, { fit: "cover", position: "attention" })
      .blur(28)
      .modulate({ saturation: 0.82, brightness: 0.58 })
      .png()
      .toBuffer();

    // Photo principale entière : aucune partie n'est coupée ni déformée.
    const foreground = await sharp(image.buffer)
      .rotate()
      .resize(width, height, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .png()
      .toBuffer();

    const buffer = await sharp(background)
      .composite([{ input: foreground, gravity: "centre" }, { input: overlay }])
      .modulate({ saturation: 1.12, brightness: 1.025 })
      .linear(1.045, -5)
      .sharpen({ sigma: 0.8, m1: 0.6, m2: 1.2 })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();

    console.log(`Visuel éditorial TechVision portrait ${width}x${height} créé : accroche, thème ${category}, photo mise en valeur.`);
    return { ...image, buffer, type: "image/jpeg", extension: "jpg" };
  } catch (error) {
    console.error(`Création du visuel éditorial impossible : ${error.message}`);
    return image;
  }
}
async function resolveImage(article) {
  const candidates = [];
  if (article?.feedImage) candidates.push(article.feedImage);

  // Chercher les images éditoriales de la page article (Open Graph, Twitter, HTML).
  try {
    const pageResponse = await fetch(article.link, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (pageResponse.ok) {
      const html = await pageResponse.text();
      for (const pattern of [
        /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
        /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i,
        /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i,
        /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/i
      ]) {
        const match = html.match(pattern);
        if (match?.[1]) candidates.unshift(match[1]);
      }
      for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
        const tag = match[0];
        const src = getAttr(tag, "src") || getAttr(tag, "data-src") || getAttr(tag, "data-lazy-src");
        if (src) candidates.push(src);
      }
    }
  } catch (error) {
    console.warn(`Impossible de lire la page de l'article pour extraire les images : ${error.message}`);
  }

  const unique = [...new Set(candidates
    .map(url => { try { return new URL(url, article.link).href; } catch { return ""; } })
    .filter(isUsableImageUrl))];

  const sharp = require("sharp");
  for (const url of unique) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (!response.ok) continue;
      const buffer = Buffer.from(await response.arrayBuffer());
      const metadata = await sharp(buffer).metadata();
      if ((metadata.width || 0) < 900 || (metadata.height || 0) < 450 || (metadata.width || 0) / (metadata.height || 1) < 1.2) {
        console.log(`Image ignorée (résolution ou format insuffisant) : ${metadata.width}x${metadata.height}`);
        continue;
      }
      console.log(`Image utilisable trouvée : ${metadata.width}x${metadata.height}`);
      return { buffer, type: "image/jpeg", extension: "jpg", url };
    } catch (error) {
      console.warn(`Image candidate ignorée : ${error.message}`);
    }
  }
  return null;
}

function isRetryable(error) {
  return (
    error.retryable === true ||
    [408, 429, 500, 502, 503, 504].includes(error.status) ||
    ["TimeoutError", "AbortError", "TypeError"].includes(error.name)
  );
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    blocked: { type: "BOOLEAN" },
    reason: { type: "STRING" },
    article_id: { type: "INTEGER" },
    title: { type: "STRING" },
    body: { type: "STRING" },
    question: { type: "STRING" },
    hashtags: { type: "ARRAY", items: { type: "STRING" } },
    visual_headline: { type: "STRING" }
  },
  required: ["blocked", "reason", "article_id", "title", "body", "question", "hashtags", "visual_headline"]
};

function buildPrompt(articles, recentSources, recentCategories, publishedHistory = []) {
  // Évite strictement les deux dernières sources si des alternatives fiables existent.
  const sourcesToAvoid = new Set(recentSources.slice(-2));
  const hasAlternativeSources = articles.some(article => !sourcesToAvoid.has(article.source));
  const list = articles.map((article, id) => ({
    id,
    source: article.source,
    source_prioritaire: !hasAlternativeSources || !sourcesToAvoid.has(article.source),
    title: article.title,
    description: article.description,
    date: article.date,
    categorie: classifyCategory(article),
    source_scientifique_officielle: isPrimaryScientificSource(article.link),
    image_disponible: Boolean(article.feedImage)
  }));

  const publicationHistory = publishedHistory.map(entry => ({
    title: entry.title,
    source: entry.source || "",
    date: entry.date || "",
    category: classifyCategory({ title: entry.title || "", source: entry.source || "" })
  }));

  return `Tu es le rédacteur en chef d'une page Facebook francophone consacrée à la technologie, l'informatique, l'intelligence artificielle, les sciences et les grandes découvertes sur le monde et l'Univers. Couvre exclusivement deux grands domaines : (1) sciences et ufologie ; (2) astronomie et exploration spatiale. Les autres domaines éditoriaux sont suspendus.

HISTORIQUE DES PUBLICATIONS FACEBOOK DES 30 DERNIERS JOURS (JSON) :
${JSON.stringify(publicationHistory, null, 2)}

ACTUALITÉS DISPONIBLES (JSON) :
${JSON.stringify(list, null, 2)}

SOURCES UTILISÉES POUR LES DERNIÈRES PUBLICATIONS (à varier si l'intérêt est comparable) :
${recentSources.length ? recentSources.join(", ") : "aucune"}

CATÉGORIES DES DERNIÈRES PUBLICATIONS :
${recentCategories.length ? recentCategories.join(", ") : "aucune"}

RÈGLES ANTI-DOUBLON OBLIGATOIRES :
1. Compare chaque actualité disponible à l'historique des publications Facebook des 30 derniers jours.
2. Identifie le sujet réel et l'événement central, pas seulement les mots du titre. Deux articles sont des doublons s'ils décrivent le même événement, la même annonce, la même découverte, la même mission ou le même résultat, même si les titres, les formulations, les médias et les URLs diffèrent.
3. Ne sélectionne JAMAIS un article qui reprend substantiellement une actualité déjà publiée sur TechVision pendant cette période. Une simple mise à jour mineure ou un nouvel article sur le même événement ne suffit pas à justifier une nouvelle publication.
4. Une nouvelle étape réellement distincte d'une mission ou une nouvelle découverte indépendante peut être traitée, à condition que les faits centraux soient nouveaux et clairement distincts de l'historique.
5. Si certaines actualités sont des doublons, ignore-les et choisis une autre actualité non publiée. Si toutes les actualités disponibles sont des doublons ou si aucune ne se distingue clairement, réponds avec blocked = true et explique brièvement que les sujets disponibles ont déjà été publiés récemment sur TechVision.

RÈGLES DE FIABILITÉ ET DE VÉRIFICATION :
1. Utilise exclusivement les faits explicitement présents dans le titre et la description de l'article choisi. Les autres articles ne servent qu'à vérifier si le même fait est rapporté indépendamment.
2. Pour une actualité scientifique, astronomique ou spatiale, privilégie une source scientifique officielle (NASA, ESA, ESO, NOAA, USGS, CERN ou organisme de recherche reconnu).
3. Si la source est un média secondaire, ne présente pas une découverte ou un résultat scientifique comme confirmé à moins qu'un autre article provenant d'une source indépendante dans la liste ne rapporte le même fait. Si aucun recoupement clair n'est disponible, bloque la publication et explique que la confirmation manque.
4. Un article qui reprend manifestement la même dépêche ou le même communiqué ne constitue pas un recoupement indépendant.
5. N'utilise aucune connaissance extérieure, aucune supposition et aucune déduction présentée comme un fait.
6. N'invente jamais de date, chiffre, statistique, citation, nom, fonction, événement, conséquence, cause, accusation ou réaction.
7. Respecte le degré de certitude de la source : une possibilité reste une possibilité, une annonce reste une annonce, une accusation n'est jamais un fait établi.
8. Si le sujet est confus, contradictoire ou trop mince pour rédiger sans extrapoler, réponds avec blocked = true et explique brièvement pourquoi dans reason. Dans ce cas, renseigne aussi article_id avec 0, title, body et question avec des chaînes vides, et hashtags avec un tableau vide. Si tu rédiges une publication, réponds avec blocked = false et renseigne tous les autres champs.
9. Choisis un seul article et ne fusionne jamais plusieurs actualités.
10. N'affirme pas avoir lu l'article complet : tu ne disposes que du titre et de la description.

RÈGLES ÉDITORIALES :
1. Écris en français naturel et clair, même si l'article est en anglais. Conserve les noms propres et les noms de produits.
2. Ton journalistique neutre, précis et accessible. Pas d'exagération ni de mots comme "incroyable", "choc", "révolution" ou "scandale" sauf si la source les justifie.
3. DIVERSITÉ DES SOURCES OBLIGATOIRE : sélectionne uniquement les articles avec source_prioritaire=true. Les articles source_prioritaire=false proviennent des deux dernières sources utilisées : ne les sélectionne PAS lorsqu'une source alternative existe. Ne privilégie donc pas automatiquement NASA. Les seules sources actives sont Neuralink, Futura Sciences et SETI Institute pour les sciences ; GEIPAN, The Black Vault, OpenMinds et Liberation Times pour l'ufologie ; NASA Science, Space.com, ESO et SARAO pour l'astronomie et l'exploration spatiale. Toutes les autres sources sont en quarantaine et ne doivent pas être utilisées. Pour l'ufologie, distingue toujours les enquêtes officielles, les archives, les témoignages et les analyses journalistiques. Un PAN/OVNI non identifié ne constitue pas une preuve d'origine extraterrestre. Attribue clairement les affirmations à leur source et ne transforme jamais une hypothèse, un témoignage ou une déclaration en fait établi. Un document déclassifié prouve l'existence du document, pas automatiquement l'interprétation qui en est faite. Préfère un article avec image si cela ne réduit pas la fiabilité. Évite la même catégorie que les deux dernières publications si une autre actualité comparable existe. Limite strictement chaque publication aux deux domaines actifs : sciences et ufologie, ou astronomie et exploration spatiale. Alterne entre ces deux domaines lorsque des actualités fiables sont disponibles. Ne sélectionne jamais un sujet technologique généraliste, de cybersécurité ou de robotique.
4. title : une phrase accrocheuse mais fidèle, 100 caractères maximum, sans émoji.
5. body : 2 à 4 phrases courtes (environ 250 à 600 caractères) qui commencent par l'information essentielle. N'invente aucun impact. N'inclus ni hashtag, ni lien, ni nom de source.
6. question : une question simple pour les lecteurs, sans présupposer de fait non confirmé.
7. hashtags : 3 à 5 hashtags précis, sans espace, sans sensationnalisme.
8. article_id : l'identifiant exact de l'article choisi.

RÈGLES SPÉCIALES POUR L'IMAGE :
1. visual_headline : crée une accroche éditoriale indépendante du titre du post, de 3 à 6 mots, idéalement 18 à 36 caractères, maximum 42 caractères.
2. L'accroche doit être concrète, visuelle et immédiatement compréhensible en un regard. Privilégie un sujet + une action : "CYGNUS XL REJOINT L'ISS", "UNE NOUVELLE EXOPLANÈTE DÉTECTÉE", "UNE FAILLE DANS LE SYSTÈME".
3. Ne copie pas le titre RSS et ne le tronque pas mécaniquement. Reformule sans ajouter de fait, de chiffre, de promesse ni de détail absent de la source.
4. Évite les phrases longues, les points de suspension, les formulations vagues et le sensationnalisme. Le rendu graphique transformera le texte en capitales.
5. Pour une publication bloquée, visual_headline doit être une chaîne vide.

Réponds uniquement avec l'objet JSON demandé.`;
}

function parseModelJson(text) {
  const cleaned = text.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  try {
    return JSON.parse(cleaned);
  } catch {
    const error = new Error("Gemini a retourné un JSON illisible.");
    error.retryable = true;
    throw error;
  }
}

async function askGemini(prompt, articleCount) {
  const models = [...new Set([MODEL, FALLBACK_MODEL])];
  const attemptsPerModel = 2;
  let lastError;

  for (const model of models) {
    for (let attempt = 1; attempt <= attemptsPerModel; attempt++) {
      try {
        console.log(`Tentative Gemini ${attempt}/${attemptsPerModel} avec le modèle ${model}...`);

        const retryInstruction = attempt > 1
          ? `

CORRECTION OBLIGATOIRE : ta réponse précédente était incomplète.
Retourne maintenant un objet JSON complet avec EXACTEMENT ces clés :
blocked, reason, article_id, title, body, question, hashtags, visual_headline.
Pour une publication normale, blocked doit être false, body doit contenir le texte complet (2 à 4 phrases) et visual_headline une accroche courte de 3 à 6 mots.
Pour une publication bloquée, visual_headline doit être une chaîne vide.
Ne laisse aucun champ absent, null ou vide, sauf reason qui peut être une chaîne vide.
Exemple de structure :
{"blocked":false,"reason":"","article_id":0,"title":"Titre fidèle","body":"Texte complet de la publication.","question":"Qu'en pensez-vous ?","hashtags":["#Tech","#IA","#Innovation"],"visual_headline":"UNE NOUVELLE AVANCÉE SCIENTIFIQUE"}
Ne retourne aucun commentaire ni bloc Markdown.`
          : "";

        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: prompt + retryInstruction }] }],
              generationConfig: {
                temperature: 0.35,
                maxOutputTokens: 2048,
                responseMimeType: "application/json",
                responseSchema: RESPONSE_SCHEMA
              }
            }),
            signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS)
          }
        );

        const responseText = await response.text();
        let data;
        try {
          data = JSON.parse(responseText);
        } catch {
          const error = new Error(`Réponse Gemini illisible (HTTP ${response.status}).`);
          error.status = response.status;
          throw error;
        }

        if (!response.ok) {
          const error = new Error(data.error?.message || `Erreur HTTP ${response.status}`);
          error.status = response.status;
          throw error;
        }

        const text = data.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
        if (!text) {
          const reason = data.candidates?.[0]?.finishReason;
          const error = new Error(`Gemini n'a retourné aucun texte${reason ? ` (raison : ${reason})` : ""}.`);
          error.retryable = true;
          throw error;
        }

        const result = parseModelJson(text);
        validateResult(result, articleCount);

        console.log(`Réponse valide reçue de ${model}.`);
        return result;
      } catch (error) {
        lastError = error;
        console.error(`Échec avec ${model}, tentative ${attempt} : ${error.message}`);

        if (!isRetryable(error)) throw error;

        if (attempt < attemptsPerModel) {
          const delay = attempt * 5000;
          console.log(`Nouvelle tentative dans ${delay / 1000} secondes...`);
          await sleep(delay);
        } else if (model !== models[models.length - 1]) {
          console.log(`Le modèle ${model} reste indisponible. Bascule vers le modèle de secours.`);
        }
      }
    }
  }

  throw new Error(
    `Tous les modèles Gemini sont temporairement indisponibles. Dernière erreur : ${lastError?.message || "inconnue"}`
  );
}

function validateResult(result, articleCount) {
  const fail = message => {
    const error = new Error(`Réponse Gemini invalide : ${message}`);
    error.retryable = true;
    throw error;
  };

  if (!result || typeof result !== "object") fail("objet attendu.");
  if (result.blocked === true) return;

  if (!Number.isInteger(result.article_id) || result.article_id < 0 || result.article_id >= articleCount) {
    fail("article_id hors limites.");
  }
  for (const field of ["title", "body", "question"]) {
    if (typeof result[field] !== "string" || !result[field].trim()) {
      const receivedKeys = Object.keys(result).join(", ") || "aucune";
      fail(`champ "${field}" manquant (champs reçus : ${receivedKeys}).`);
    }
  }
  if (!Array.isArray(result.hashtags)) fail("hashtags doit être un tableau.");
  if (typeof result.visual_headline !== "string" || !result.visual_headline.trim()) {
    fail("visual_headline doit être une accroche courte pour l'image.");
  }
  if (result.visual_headline.trim().split(/\s+/).length > 7 || result.visual_headline.trim().length > 48) {
    fail("visual_headline est trop longue pour le visuel.");
  }
}

function formatHashtags(hashtags = []) {
  const tags = hashtags
    .map(tag => String(tag).replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, ""))
    .filter(Boolean)
    .map(tag => `#${tag}`);
  return [...new Set(tags)].slice(0, 5).join(" ");
}

// Supprime les URL et les liens Markdown du texte destiné à Facebook.
function removeLinks(value = "") {
  return String(value)
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/www\.\S+/gi, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Le nom de la source reste indiqué, mais aucun lien de site n'apparaît dans le post.
function buildPost(result, article) {
  // Le nom et le lien de la source ne figurent pas dans le texte Facebook.
  // Le nom de la source reste affiché uniquement sur l'image d'illustration.
  return [
    removeLinks(result.title),
    removeLinks(result.body),
    removeLinks(result.question),
    formatHashtags(result.hashtags)
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ---------------------------------------------------------------------------
// Facebook
// ---------------------------------------------------------------------------

async function facebookRequest(endpoint, body) {
  const response = await fetch(
    `https://graph.facebook.com/${FACEBOOK_API_VERSION}/${endpoint}`,
    { method: "POST", body, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2) }
  );

  const responseText = await response.text();
  let data;
  try {
    data = JSON.parse(responseText);
  } catch {
    throw new Error(`Réponse Facebook illisible (HTTP ${response.status}).`);
  }

  if (!response.ok || data.error) {
    throw new Error(data.error?.message || `Erreur Facebook HTTP ${response.status}.`);
  }
  return data;
}

async function publishToFacebook(post, article, image) {
  if (process.env.FACEBOOK_AUTO_PUBLISH !== "true") {
    console.log("Publication Facebook désactivée : le contenu reste enregistré en brouillon.");
    return null;
  }

  const pageId = process.env.FB_PAGE_ID;
  const token = process.env.FB_PAGE_ACCESS_TOKEN;
  if (!pageId || !token) {
    throw new Error(
      "Configuration Facebook incomplète : ajoute FB_PAGE_ID et FB_PAGE_ACCESS_TOKEN dans les secrets GitHub."
    );
  }

  if (image) {
    try {
      const form = new FormData();
      form.append("message", post);
      form.append("access_token", token);
      form.append("source", new Blob([image.buffer], { type: image.type }), `techvision.${image.extension}`);

      const data = await facebookRequest(`${encodeURIComponent(pageId)}/photos`, form);
      const id = data.post_id || data.id;
      if (!id) throw new Error("Facebook n'a pas confirmé la création de la photo.");

      console.log(`Publication avec image envoyée sur Facebook. Identifiant : ${id}`);
      return id;
    } catch (error) {
      console.error(`Envoi de l'image impossible (${error.message}). Publication sans image, avec aperçu du lien.`);
    }
  }

  const body = new URLSearchParams({ message: post, access_token: token });
  const data = await facebookRequest(`${encodeURIComponent(pageId)}/feed`, body);
  if (!data.id) throw new Error("Facebook n'a pas confirmé la création de la publication.");

  console.log(`Publication sans image et sans lien envoyée sur Facebook. Identifiant : ${data.id}`);
  return data.id;
}

// ---------------------------------------------------------------------------
// Sorties (fichiers et résumé GitHub Actions)
// ---------------------------------------------------------------------------

function cleanOldOutputs() {
  for (const file of fs.readdirSync(".")) {
    if (/^publication-image\./.test(file)) fs.rmSync(file, { force: true });
  }
}

function saveOutputs(post, article, image) {
  cleanOldOutputs();

  const lines = [post, "", "---"];
  if (article) lines.push(`Article : ${article.link}`);
  if (image) lines.push(`Image : ${image.url}`);
  fs.writeFileSync(PUBLICATION_FILE, `${lines.join("\n")}\n`, "utf8");

  if (image) fs.writeFileSync(`publication-image.${image.extension}`, image.buffer);
}

function writeStepSummary(post, image, facebookId) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;

  const status = facebookId
    ? `Publié sur Facebook (id ${facebookId})`
    : "Brouillon (non publié sur Facebook)";
  const summary = [
    "## TechVision AI Agent",
    "",
    `**Statut :** ${status}`,
    image ? `**Image :** ${image.url}` : "**Image :** aucune",
    "",
    "```",
    post,
    "```",
    ""
  ].join("\n");

  try {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  } catch {
    // Le résumé est facultatif.
  }
}

// ---------------------------------------------------------------------------
// Programme principal
// ---------------------------------------------------------------------------

async function main() {
  console.log("======================================");
  console.log("TECHVISION AI AGENT");
  console.log("Démarrage du système...");
  console.log("======================================");

  if (!API_KEY) {
    throw new Error("La clé GEMINI_API_KEY est absente. Vérifie les variables d'environnement.");
  }

  const activeSources = SOURCES.filter(source => ACTIVE_SOURCE_NAMES.has(source.name));
  console.log(`\nÉtape 1 : Lecture de ${activeSources.length} sources actives sur ${SOURCES.length} configurées...`);
  const suspendedCount = SOURCES.length - activeSources.length;
  console.log(`Sources en quarantaine : ${suspendedCount} (conservées dans le code, non interrogées).`);
  const results = await Promise.all(activeSources.map(getNews));
  const allNews = results.flat();
  const respondingSources = results.filter(list => list.length > 0).length;

  if (allNews.length === 0) {
    throw new Error("Aucune actualité n'a pu être récupérée. Vérifie les flux RSS et la connexion réseau.");
  }
  console.log(`\nTotal : ${allNews.length} actualités issues de ${activeSources} sources.`);

  const history = loadHistory();
  const duplicateCutoff = Date.now() - DUPLICATE_PROTECTION_DAYS * 24 * 60 * 60 * 1000;
  const publishedHistory = history.filter(entry =>
    entry.published === true &&
    Date.parse(entry.date || "") >= duplicateCutoff &&
    ACTIVE_CATEGORIES.has(classifyCategory({ title: entry.title || "", source: entry.source || "" }))
  );
  const seenLinks = new Set(publishedHistory.map(entry => entry.link).filter(Boolean));
  const seenTitles = new Set(publishedHistory.map(entry => normalizeTitle(entry.title || "")));
  const oldestAllowed = Date.now() - MAX_ARTICLE_AGE_HOURS * 3600 * 1000;

  const unique = new Map();
  for (const item of allNews) {
    const key = normalizeTitle(item.title);
    const tooOld = item.timestamp && item.timestamp < oldestAllowed;
    const category = classifyCategory(item);
    if (!ACTIVE_CATEGORIES.has(category)) continue;
    if (tooOld || seenLinks.has(item.link) || seenTitles.has(key)) continue;
    if (!unique.has(item.link)) unique.set(item.link, item);
  }

  // Mélange équitable des sources : on alterne au lieu de laisser une source dominer la liste.
  const bySource = new Map();
  for (const item of unique.values()) {
    if (!bySource.has(item.source)) bySource.set(item.source, []);
    bySource.get(item.source).push(item);
  }
  const articles = [];
  for (let round = 0; articles.length < MAX_NEWS_TOTAL; round++) {
    let added = false;
    for (const list of bySource.values()) {
      if (list[round] && articles.length < MAX_NEWS_TOTAL) {
        articles.push(list[round]);
        added = true;
      }
    }
    if (!added) break;
  }

  // Filtrage déterministe : écarte les deux dernières sources publiées si d'autres sources sont disponibles.
  const lastSources = history.slice(-2).map(entry => entry.source).filter(Boolean);
  const diversifiedArticles = articles.filter(article => !lastSources.includes(article.source));
  if (diversifiedArticles.length > 0) {
    console.log(`Diversité des sources : ${articles.length - diversifiedArticles.length} article(s) récent(s) écarté(s) pour éviter de répéter les sources.`);
    articles.splice(0, articles.length, ...diversifiedArticles);
  }

  if (articles.length === 0) {
    console.log("\nAucune nouvelle actualité à publier (tout a déjà été traité récemment). Fin sans erreur.");
    return;
  }
  console.log(`${articles.length} actualités nouvelles envoyées à Gemini.`);

  console.log("\nÉtape 2 : Choix et rédaction par Gemini...");
  const recentEntries = history.slice(-5);
  const recentSources = recentEntries.map(entry => entry.source).filter(Boolean);
  const recentCategories = recentEntries.map(entry => entry.category || classifyCategory({ title: entry.title || "" }));
  const result = await askGemini(buildPrompt(articles, recentSources, recentCategories, publishedHistory), articles.length);

  if (result.blocked) {
    const message = `PUBLICATION BLOQUÉE : informations insuffisantes ou à vérifier auprès de la source.${
      result.reason ? ` (${result.reason})` : ""
    }`;
    saveOutputs(message, null, null);
    console.log(`\n${message}`);
    console.log("Publication Facebook annulée : rien n'a été envoyé.");
    return;
  }

  const article = articles[result.article_id];
  console.log(`\nArticle choisi : [${article.source}] ${article.title}`);

  console.log("\nÉtape 3 : Recherche d'une image haute résolution...");
  const image = await resolveImage(article);

  if (!image) {
    const message = "PUBLICATION BLOQUÉE : aucune image suffisamment nette et adaptée au format Facebook n'a été trouvée.";
    saveOutputs(message, article, null);
    console.log(message);
    console.log("Aucune publication Facebook envoyée : une image de qualité est obligatoire.");
    return;
  }

  const post = buildPost(result, article);
  console.log("\nÉtape 3b : Création du visuel éditorial...");
  const editorialImage = await addEditorialText(image, result.title, article.source, result.visual_headline);
  saveOutputs(post, article, editorialImage);

  console.log("\nÉtape 4 : Publication Facebook...");
  const facebookId = await publishToFacebook(post, article, editorialImage);

  history.push({
    link: article.link,
    title: article.title,
    source: article.source,
    category: classifyCategory(article),
    date: new Date().toISOString(),
    published: Boolean(facebookId)
  });
  saveHistory(history);
  writeStepSummary(post, editorialImage, facebookId);

  console.log("\n======================================");
  console.log("PUBLICATION PRÉPARÉE");
  console.log("======================================\n");
  console.log(post);
  console.log("\n======================================");
  console.log(`SUCCÈS ! Publication enregistrée dans ${PUBLICATION_FILE}`);
  console.log("======================================");
}

module.exports = { main, parseFeed, extractFeedImage, buildPost, formatHashtags, decodeEntities, validateResult };

if (require.main === module) {
  main().catch(error => {
    console.error("\n======================================");
    console.error("ÉCHEC DE TECHVISION AI AGENT");
    console.error("======================================");
    console.error(error.message);
    process.exitCode = 1;
  });
}
