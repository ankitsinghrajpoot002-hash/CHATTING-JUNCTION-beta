/* CHATTING JUNCTION - Multi-Layer Pre-Send & Pre-Render Security Guard */
window.ChatGuard = (() => {
  const MAX_LENGTH = 250;
  const MAX_NEWLINES = 3;

  // Banned explicit / suggestive emojis
  const BANNED_EMOJIS = [
    '🍆', '🍑', '💦', '🖕', '🍌', '🍒', '👅', '🥵', '🔞', '👙', '🩲', '🩳', '🫦', '🥒', '🥕'
  ];

  // Extensible Hinglish + English explicit & abusive root words (checked after normalization)
  const BLOCKED_WORDS = [
    'fuck', 'fck', 'fuk', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'cock', 'pussy',
    'cunt', 'whore', 'slut', 'nude', 'nudes', 'naked', 'porn', 'xxx', 'sex', 'sexy', 'horny',
    'boobs', 'boob', 'tits', 'nipple', 'penis', 'vagina', 'blowjob', 'handjob', 'cum', 'orgasm',
    'masturbate', 'rape', 'milf', 'bdsm', 'hentai', 'onlyfans', 'strip', 'seduce',
    'madarchod', 'mc', 'behenchod', 'bhenchod', 'bc', 'bhosdike', 'bhosdi', 'bsdk',
    'chutiya', 'chutia', 'chut', 'lund', 'lauda', 'loda', 'gaand', 'gand', 'gandu',
    'randi', 'harami', 'kamina', 'kutta', 'kutti', 'suar', 'jhatu', 'chodu', 'chod',
    'chudai', 'chudna', 'muth', 'muthal', 'chuchi', 'bubs', 'choot', 'bhadwa', 'bhadwe',
    'saala', 'sala', 'haramkhor', 'tatti', 'hijra', 'chakka'
  ];

  // Explicit ASCII / symbol patterns
  const EXPLICIT_PATTERNS = [
    /\(\s*[.o0*]\s*\)\s*\(\s*[.o0*]\s*\)/i,
    /8=+d/i,
    /3=+d/i,
    /c=+8/i,
    /\(\s*_\s*!\s*_\s*\)/i,
    /\{\s*\|\s*\}/i
  ];

  // Rate limiter state (in-memory only)
  const timestamps = [];
  let lastText = '';
  let repeatCount = 0;
  let cooldownUntil = 0;

  function stripInvisibleAndControl(str) {
    // Strip zero-width, soft hyphens, and RTL/LTR directional spoofing chars
    return str
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, '')
      .replace(/\r\n/g, '\n');
  }

  function stripZalgo(str) {
    // Limit consecutive combining diacritical marks to max 2
    return str.replace(/([\u0300-\u036F\u0483-\u0489\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]){3,}/g, '');
  }

  function hasBlockedUnicodeBlocks(str) {
    // Reject Box Drawing, Block Elements, Geometric Shapes art, Braille Patterns
    return /[\u2500-\u257F\u2580-\u259F\u2800-\u28FF]/.test(str);
  }

  function hasHighSymbolDensity(str) {
    if (str.length <= 15) return false;
    const nonSpace = str.replace(/\s/g, '');
    if (!nonSpace.length) return false;
    // Count alphanumeric (Latin + Devanagari)
    const normalChars = (nonSpace.match(/[a-zA-Z0-9\u0900-\u097F]/g) || []).length;
    const symbolRatio = 1 - normalChars / nonSpace.length;
    return symbolRatio > 0.45;
  }

  function hasExcessiveRepetition(str) {
    // Same character 7+ times (e.g., aaaaaaa) or repeated 2-4 char chunk 5+ times
    if (/(.)\1{6,}/i.test(str)) return true;
    if (/(.{2,4})\1{4,}/i.test(str)) return true;
    return false;
  }

  function hasBannedEmoji(str) {
    return BANNED_EMOJIS.some((emoji) => str.includes(emoji));
  }

  function hasPromoOrContact(str) {
    // URLs, domains, telegram/whatsapp links, @handles, 10-digit phone numbers
    const urlRegex = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|in|net|org|me|io|co|xyz|gg|ly)\b)/i;
    const handleRegex = /(^|\s)@[a-z0-9_.]{3,}/i;
    const phoneRegex = /(\+?\d[\d\s-]{8,}\d)/;
    return urlRegex.test(str) || handleRegex.test(str) || phoneRegex.test(str);
  }

  function normalizeForProfanity(str) {
    return str
      .toLowerCase()
      .replace(/[@4]/g, 'a')
      .replace(/[0]/g, 'o')
      .replace(/[1!|]/g, 'i')
      .replace(/[$5]/g, 's')
      .replace(/[3]/g, 'e')
      .replace(/[7]/g, 't')
      .replace(/[._\-*+~`'"/\\]/g, '')
      .replace(/(.)\1{2,}/g, '$1'); // collapse fuuuuck -> fuck
  }

  function hasProfanity(str) {
    // Check explicit ASCII patterns first
    if (EXPLICIT_PATTERNS.some((rx) => rx.test(str))) return true;

    const normalized = normalizeForProfanity(str);
    const squashed = normalized.replace(/\s+/g, '');

    // Token-based check (prevents false positives on short words like 'mc'/'bc')
    const tokens = normalized.split(/\s+/).filter(Boolean);
    for (const word of BLOCKED_WORDS) {
      if (word.length <= 3) {
        if (tokens.includes(word)) return true;
      } else {
        if (tokens.includes(word) || squashed.includes(word)) return true;
      }
    }
    return false;
  }

  function checkRateLimit(cleanText) {
    const now = Date.now();
    if (now < cooldownUntil) {
      return { ok: false, reason: 'Slow down a little!' };
    }

    // Keep timestamps within last 1000ms
    while (timestamps.length && now - timestamps[0] > 1000) {
      timestamps.shift();
    }
    if (timestamps.length >= 2) {
      return { ok: false, reason: 'Too fast! Max 2 messages/sec.' };
    }

    // Identical message spam check
    const lower = cleanText.toLowerCase();
    if (lower === lastText) {
      repeatCount++;
      if (repeatCount >= 2) {
        cooldownUntil = now + 5000;
        repeatCount = 0;
        return { ok: false, reason: 'Please avoid repeating messages (5s pause).' };
      }
    } else {
      lastText = lower;
      repeatCount = 0;
    }

    timestamps.push(now);
    return { ok: true };
  }

  function sanitizeIncoming(raw) {
    if (typeof raw !== 'string') return '';
    let text = stripInvisibleAndControl(raw);
    text = stripZalgo(text).trim();
    if (text.length > MAX_LENGTH) text = text.slice(0, MAX_LENGTH);
    return text;
  }

  function validateOutgoing(raw, skipRateLimit = false) {
    if (typeof raw !== 'string') return { ok: false, reason: 'Invalid message.' };

    let text = stripInvisibleAndControl(raw);
    text = stripZalgo(text).trim();

    if (!text) return { ok: false, reason: '' };

    if (text.length > MAX_LENGTH) {
      return { ok: false, reason: `Message too long (max ${MAX_LENGTH} chars).` };
    }

    const lineCount = text.split('\n').length - 1;
    if (lineCount > MAX_NEWLINES) {
      return { ok: false, reason: 'Too many line breaks.' };
    }

    if (hasBlockedUnicodeBlocks(text) || hasHighSymbolDensity(text)) {
      return { ok: false, reason: 'Symbol art & copy-paste patterns are not allowed.' };
    }

    if (hasExcessiveRepetition(text)) {
      return { ok: false, reason: 'Please avoid repetitive spam.' };
    }

    if (hasBannedEmoji(text)) {
      return { ok: false, reason: 'Restricted emoji is not allowed.' };
    }

    if (hasPromoOrContact(text)) {
      return { ok: false, reason: 'Links, @handles, and phone numbers are blocked.' };
    }

    if (hasProfanity(text)) {
      return { ok: false, reason: 'Explicit or abusive language is not allowed.' };
    }

    if (!skipRateLimit) {
      const rate = checkRateLimit(text);
      if (!rate.ok) return rate;
    }

    return { ok: true, text };
  }

  return { validateOutgoing, sanitizeIncoming };
})();
