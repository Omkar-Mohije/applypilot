(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFProfile) return;

  const ALLOWED_DOC_KEYS = ["resume_primary", "resume_secondary", "cover_letter", "transcript"];
  const CURRENT_SCHEMA_VERSION = 2;
  const DOC_DEFAULT_LABELS = {
    resume_primary: "Primary Resume / CV",
    resume_secondary: "Secondary Resume / CV",
    cover_letter: "Cover / Motivation Letter",
    transcript: "Transcript"
  };

  const MAX_PDF_BYTES = 8 * 1024 * 1024;

  // Postal PIN patterns (Indian postal PIN codes, ZIP/postal codes) — must NOT be classified as auth PIN credentials.
  const POSTAL_PIN_RE = /\b(pin\s*code|pincode|postal\s*pin|zip\s*\/?\s*pin|postal\s*code|zip\s*code|zipcode)\b/i;

  // Authentication / financial PIN patterns (always sensitive).
  const AUTH_PIN_RE = /\b(?:upi|atm|bank|card|debit|credit|security|login|auth(?:entication)?|account|one[- ]?time|verification|secret|app|wallet|sim|puk|transaction|mpin|tpin)\s*pin\b|\b(?:enter|confirm|verify|your|4[- ]?digit|6[- ]?digit)\s+pin\b/i;

  // Sensitive credential, OTP, financial, and government ID patterns.
  // Standalone "pin" is handled contextually in isSensitiveFieldText so Indian "PIN Code" / "Postal PIN" / "Pincode" work.
  const SENSITIVE_FIELD_RE = /\b(password|passwd|passcode|otp|one[- ]?time(?:\s+(?:password|passcode|code|pin))?|verification\s+code|2fa|mfa|security\s+code|captcha|recaptcha|g[- ]?recaptcha(?:\s+response)?|h[- ]?captcha|turnstile|cf[- ]?turnstile|cvv|cvc|csc|card\s+number|credit\s+card|debit\s+card|expir(?:y|ation)\s+date|iban|swift|routing\s+number|account\s+number|ifsc|upi(?:\s*pin)?|atm\s*pin|mpin|tpin|ssn|social\s+security|sin\b|tin\b|tax\s+id|pan\s+number|pan\s+card|aadhaa?r|passport|national\s+id|government\s+id|driver'?s?\s+licen[cs]e|voter\s+id|visa\s+number|national\s+insurance|mynumber|rrn)\b/i;

  const CONSENT_FIELD_RE = /\b(i\s+agree|i\s+accept|i\s+consent|i\s+confirm|i\s+certify|i\s+declare|hereby|attest|terms\s+(?:and|&)\s+conditions|privacy\s+policy|gdpr|data\s+processing|declaration|acknowledge|signature|sign\s+here|truthful|accurate|code\s+of\s+conduct|background\s+check|drug\s+test|non[- ]?disclosure|nda|non[- ]?compete|arbitration|opt[- ]?in|marketing)\b/i;

  const LEGAL_WORK_AUTH_RE = /\b(work\s+authori[sz]ation|authori[sz]ed\s+to\s+work|eligible\s+to\s+work|right\s+to\s+work|legally\s+authori[sz]ed|work\s+permit|visa\s+sponsorship|require\s+sponsorship|need\s+sponsorship|sponsorship|immigration|residency\s+status|permanent\s+resident|green\s+card|criminal|conviction|felony|misdemeanor|export\s+control|sanctions?|debarred|conflict\s+of\s+interest)\b/i;

  const DEMOGRAPHIC_RE = /\b(gender|sex|race|ethnic|ethnicity|veteran|disability|disabled|religion|caste|sexual\s+orientation|marital\s+status|pronouns?|indigenous|hispanic|latino)\b/i;

  const SCHOOL_LEVEL_RE = /\b(10th|12th|tenth|twelfth|ssc|hsc|secondary|senior\s+secondary|higher\s+secondary|high\s+school|matriculation|matric|class\s+x|class\s+xii|class\s+10|class\s+12|diploma|intermediate)\b/i;

  const PROTECTED_LEARN_RE = /\b(first\s+name|middle\s+name|last\s+name|full\s+name|given\s+name|family\s+name|surname|preferred\s+name|nickname|your\s+name|applicant\s+name|^name$|e-?mail|phone|mobile|telephone|whatsapp|fax|skype|telegram|contact\s+number|date\s+of\s+birth|dob|birth\s*date|birthday|address|street|city|state|province|postal|zip|zipcode|zip\s*code|pincode|pin\s*code|postal\s*pin|country|nationality|citizenship|linkedin|github|portfolio|website|homepage|orcid|google\s+scholar|university|institution|college|school|employer|company|salary|ctc|stipend|compensation|bank)\b/i;

  const OTHER_PERSON_SECTION_RE = /\b(referee|referees|reference|references|recommender|recommenders|recommendation|emergency\s+contact|next\s+of\s+kin|guardian|parent|father|mother|spouse|co[- ]?applicant|nominator)\b/i;

  const COUNTRY_CODE_MAP = {
    in: "IN", india: "IN", "republic of india": "IN", bharat: "IN", ind: "IN",
    us: "US", usa: "US", "united states": "US", "united states of america": "US", america: "US", "u s": "US", "u s a": "US",
    gb: "GB", uk: "GB", gbr: "GB", "united kingdom": "GB", "great britain": "GB", england: "GB", scotland: "GB", wales: "GB",
    de: "DE", deu: "DE", germany: "DE", deutschland: "DE",
    ch: "CH", che: "CH", switzerland: "CH", schweiz: "CH", suisse: "CH",
    ca: "CA", can: "CA", canada: "CA",
    au: "AU", aus: "AU", australia: "AU",
    sg: "SG", sgp: "SG", singapore: "SG",
    fr: "FR", fra: "FR", france: "FR",
    nl: "NL", nld: "NL", netherlands: "NL", "the netherlands": "NL", holland: "NL",
    jp: "JP", jpn: "JP", japan: "JP",
    ie: "IE", irl: "IE", ireland: "IE",
    se: "SE", swe: "SE", sweden: "SE",
    no: "NO", nor: "NO", norway: "NO",
    dk: "DK", dnk: "DK", denmark: "DK",
    fi: "FI", fin: "FI", finland: "FI",
    it: "IT", ita: "IT", italy: "IT",
    es: "ES", esp: "ES", spain: "ES",
    at: "AT", aut: "AT", austria: "AT",
    be: "BE", bel: "BE", belgium: "BE",
    pt: "PT", prt: "PT", portugal: "PT",
    pl: "PL", pol: "PL", poland: "PL",
    cz: "CZ", cze: "CZ", czechia: "CZ", "czech republic": "CZ",
    nz: "NZ", nzl: "NZ", "new zealand": "NZ",
    kr: "KR", kor: "KR", "south korea": "KR", "republic of korea": "KR",
    ae: "AE", are: "AE", uae: "AE", "united arab emirates": "AE",
    il: "IL", isr: "IL", israel: "IL",
    br: "BR", bra: "BR", brazil: "BR",
    mx: "MX", mex: "MX", mexico: "MX",
    cn: "CN", chn: "CN", china: "CN"
  };

  function normalizeText(text) {
    return (text || "").toLowerCase().replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function isPlainObject(v) {
    return Boolean(v) && typeof v === "object" && !Array.isArray(v);
  }

  function cleanStr(v) {
    if (v === null || v === undefined) return "";
    const s = String(v).trim();
    return s.toUpperCase() === "TODO" ? "" : s;
  }

  function toIsoCountryCode(raw) {
    const norm = normalizeText(raw);
    if (!norm) return "";
    if (COUNTRY_CODE_MAP[norm]) return COUNTRY_CODE_MAP[norm];
    if (/^[a-z]{2}$/.test(norm)) return norm.toUpperCase();
    return "";
  }

  function isSensitiveFieldText(text, meta = {}) {
    const t = String(text || "").replace(/[_-]+/g, " ");
    const fieldType = String(meta.type || "").toLowerCase();
    const ac = String(meta.autocomplete || "").toLowerCase();

    if (fieldType === "password" || /\b(current-password|new-password|one-time-code|cc-[a-z-]+)\b/.test(ac)) {
      return true;
    }
    if (SENSITIVE_FIELD_RE.test(t) || AUTH_PIN_RE.test(t)) {
      return true;
    }
    // Standalone "pin" is sensitive unless it is unmistakably a postal PIN code
    if (/\bpin\b/i.test(t) && !POSTAL_PIN_RE.test(t)) {
      return true;
    }
    return false;
  }

  function isProtectedQaKey(key) {
    const norm = normalizeText(key);
    if (!norm || norm.length < 3 || norm.length > 160) return true;
    return (
      isSensitiveFieldText(norm) ||
      CONSENT_FIELD_RE.test(norm) ||
      LEGAL_WORK_AUTH_RE.test(norm) ||
      DEMOGRAPHIC_RE.test(norm) ||
      PROTECTED_LEARN_RE.test(norm) ||
      OTHER_PERSON_SECTION_RE.test(norm)
    );
  }

  const LEGACY_QA_SCOPE = "__legacy__";
  const DISALLOWED_OBJ_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const SAFE_SCOPE_TOKEN_RE = /^[a-z0-9._~%-]+$/i;

  // All ATS base domains mirrored from permissions.js (verified 1:1 by unit test).
  // Any ATS host not matching a CONFIRMED single-employer rule below is fail-safe suggest-only.
  const KNOWN_ATS_DOMAINS = [
    "greenhouse.io", "lever.co", "ashbyhq.com", "workable.com",
    "myworkdayjobs.com", "myworkdaysite.com", "smartrecruiters.com",
    "icims.com", "bamboohr.com", "jobvite.com", "taleo.net",
    "successfactors.com", "successfactors.eu", "recruitee.com",
    "breezy.hr", "teamtailor.com", "applytojob.com", "dayforcehcm.com",
    "ultipro.com", "eightfold.ai", "phenompeople.com", "paylocity.com",
    "comeet.com", "personio.de", "personio.com", "join.com", "pinpointhq.com"
  ];
  const KNOWN_ATS_HOST_RE = new RegExp(
    `(^|\\.)(${KNOWN_ATS_DOMAINS.map((d) => d.replace(/\./g, "\\.")).join("|")})$`,
    "i"
  );

  // Generic path segments that never uniquely identify an employer on their own.
  const GENERIC_TENANT_SEGMENTS = new Set([
    "", "embed", "jobs", "job", "api", "assets", "v1", "v2", "careers", "career",
    "recruiting", "companies", "candidateportal", "apply", "en", "en-us", "global"
  ]);

  // Query-param tenant rules for generic entry points. Never include job IDs or tokens.
  const EMBED_SCOPE_PATTERNS = [
    { hostRe: /(^|\.)greenhouse\.io$/i, firstSegment: "embed", queryKey: "for" },
    { hostRe: /(^|\.)greenhouse\.io$/i, firstSegment: "jobs", queryKey: "for" },
    { hostRe: /(^|\.)ashbyhq\.com$/i, firstSegment: "embed", queryKey: "organization" },
    { hostRe: /(^|\.)lever\.co$/i, firstSegment: "embed", queryKey: "company" },
    { hostRe: /(^|\.)successfactors\.(?:com|eu)$/i, firstSegment: "career", queryKey: "company" }
  ];

  // Multi-segment path rules where a later segment uniquely identifies the employer.
  const PATH_TENANT_PATTERNS = [
    { hostRe: /(^|\.)myworkdaysite\.com$/i, firstSegment: "recruiting", tenantIndex: 1 },
    { hostRe: /(^|\.)join\.com$/i, firstSegment: "companies", tenantIndex: 1 },
    { hostRe: /(^|\.)dayforcehcm\.com$/i, firstSegment: "candidateportal", tenantIndex: 2 }
  ];

  // Taleo Business Edition uses shared hosts (tbe.taleo.net, <pod>.tbe.taleo.net) with org= identifying the employer.
  const TALEO_TBE_HOST_RE = /(?:^|\.)tbe\.taleo\.net$/i;

  // Confirmed single-employer ATS subdomain host patterns (exclude shared product, portal, login, CDN, and TBE pod hosts).
  const TENANT_SUBDOMAIN_HOST_RES = [
    /^(?!www\.|app\.|login\.)[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/i,
    /^(?!www\.|jobs\.|careers\.|portal\.|connect\.|app\.|login\.)[a-z0-9-]+\.icims\.com$/i,
    /^(?!www\.|app\.|apply\.|jobs\.|careers\.|login\.|api\.)[a-z0-9-]+\.bamboohr\.com$/i,
    /^(?!www\.|tbe\.|login\.|dispatcher\.|careers\.|jobs\.|apply\.|app\.|portal\.|connect\.)[a-z0-9-]+\.taleo\.net$/i,
    /^(?!www\.|app\.|apply\.|jobs\.|careers\.|cdn\.|login\.|api\.)[a-z0-9-]+\.recruitee\.com$/i,
    /^(?!www\.|app\.|apply\.|jobs\.|careers\.|login\.|api\.)[a-z0-9-]+\.breezy\.hr$/i,
    /^(?!www\.|app\.|apply\.|jobs\.|careers\.|login\.|api\.)[a-z0-9-]+\.teamtailor\.com$/i,
    /^(?!www\.|app\.|apply\.|jobs\.|careers\.|login\.|api\.)[a-z0-9-]+\.applytojob\.com$/i,
    /^(?!www\.|app\.|apply\.|jobs\.|careers\.|login\.|api\.)[a-z0-9-]+\.eightfold\.ai$/i,
    /^(?!www\.|app\.|apply\.|jobs\.|careers\.|login\.|api\.)[a-z0-9-]+\.personio\.(?:de|com)$/i,
    /^(?!www\.|app\.|apply\.|jobs\.|careers\.|login\.|api\.)[a-z0-9-]+\.pinpointhq\.com$/i,
    /^(?!www\.|apply\.|jobs\.|careers\.|app\.|login\.|api\.)[a-z0-9-]+\.workable\.com$/i
  ];

  // Confirmed ATS hosts where first path segment (when non-generic) identifies the employer.
  const FIRST_SEGMENT_TENANT_HOST_RES = [
    /^(?:boards|job-boards)\.greenhouse\.io$/i,
    /^jobs\.lever\.co$/i,
    /^jobs\.ashbyhq\.com$/i,
    /^apply\.workable\.com$/i,
    /^(?:careers|jobs)\.smartrecruiters\.com$/i,
    /^jobs\.jobvite\.com$/i,
    /^recruiting\.ultipro\.com$/i
  ];

  function computeScopeKey(rawUrl) {
    if (!rawUrl) return "";
    try {
      const u = new URL(String(rawUrl));
      if (!["http:", "https:"].includes(u.protocol) || !u.hostname) return "";
      const host = u.hostname.toLowerCase();
      const parts = u.pathname.split("/").filter(Boolean);
      const seg = (parts[0] || "").toLowerCase();

      // Taleo Business Edition: scope strictly by org= (never zone, cws, or rid).
      if (TALEO_TBE_HOST_RE.test(host)) {
        const org = (u.searchParams.get("org") || "").trim().toLowerCase();
        if (org && SAFE_SCOPE_TOKEN_RE.test(org)) {
          return `${host}|org:${org}`;
        }
        return `${host}|${seg}`;
      }

      const queryRule = EMBED_SCOPE_PATTERNS.find((r) => r.firstSegment === seg && r.hostRe.test(host));
      if (queryRule) {
        const tenant = (u.searchParams.get(queryRule.queryKey) || "").trim().toLowerCase();
        if (tenant && SAFE_SCOPE_TOKEN_RE.test(tenant)) {
          return `${host}|${seg}:${tenant}`;
        }
      }

      const pathRule = PATH_TENANT_PATTERNS.find((r) => r.firstSegment === seg && r.hostRe.test(host));
      if (pathRule) {
        const tenant = (parts[pathRule.tenantIndex] || "").trim().toLowerCase();
        if (tenant && SAFE_SCOPE_TOKEN_RE.test(tenant)) {
          return `${host}|${seg}:${tenant}`;
        }
      }

      return `${host}|${seg}`;
    } catch (_e) {
      return "";
    }
  }

  function isScopeKeyAutoFillSafe(scopeKey) {
    if (!isValidScopeKey(scopeKey) || scopeKey === LEGACY_QA_SCOPE) return false;
    const pipeIdx = scopeKey.indexOf("|");
    if (pipeIdx <= 0) return false;
    const host = scopeKey.slice(0, pipeIdx).toLowerCase();
    const rest = scopeKey.slice(pipeIdx + 1).toLowerCase();

    // Non-ATS hosts keep standard host|firstSegment auto-fill behavior.
    if (!KNOWN_ATS_HOST_RE.test(host)) return true;

    const colonIdx = rest.indexOf(":");
    const seg = colonIdx >= 0 ? rest.slice(0, colonIdx) : rest;
    const tenant = colonIdx >= 0 ? rest.slice(colonIdx + 1) : "";

    // Taleo Business Edition: allow auto-fill ONLY when scoped by org:<tenant>
    if (TALEO_TBE_HOST_RE.test(host)) {
      return seg === "org" && Boolean(tenant) && SAFE_SCOPE_TOKEN_RE.test(tenant);
    }

    // Confirmed tenant-bearing query/multi-segment patterns (seg:tenant)
    if (tenant && SAFE_SCOPE_TOKEN_RE.test(tenant)) {
      if (EMBED_SCOPE_PATTERNS.some((r) => r.firstSegment === seg && r.hostRe.test(host))) return true;
      if (PATH_TENANT_PATTERNS.some((r) => r.firstSegment === seg && r.hostRe.test(host))) return true;
      return false;
    }

    // Confirmed dedicated tenant subdomain (e.g. acme.wd5.myworkdayjobs.com, acme.bamboohr.com)
    if (TENANT_SUBDOMAIN_HOST_RES.some((re) => re.test(host))) return true;

    // Confirmed path-segment-1 tenant (e.g. boards.greenhouse.io/acme, jobs.lever.co/openai)
    if (
      FIRST_SEGMENT_TENANT_HOST_RES.some((re) => re.test(host)) &&
      seg &&
      !GENERIC_TENANT_SEGMENTS.has(seg)
    ) {
      return true;
    }

    // Unknown, shared-path, or identifier-missing ATS scope -> fail safe (suggest-only)
    return false;
  }

  function isValidScopeKey(key) {
    if (typeof key !== "string" || DISALLOWED_OBJ_KEYS.has(key)) return false;
    if (key === LEGACY_QA_SCOPE) return true;
    return /^[a-z0-9.-]+\|[a-z0-9._~%-]*(?::[a-z0-9._~%-]+)?$/i.test(key);
  }

  function validateQaAnswerValue(rawVal) {
    const val = cleanStr(rawVal);
    if (!val || val.length > 4000 || isSensitiveFieldText(val) || CONSENT_FIELD_RE.test(val)) return "";
    return val;
  }

  function sanitizeQaCache(cache) {
    const cleaned = {};
    if (!isPlainObject(cache)) return cleaned;

    const putScoped = (scopeKey, normQ, answer, savedAt) => {
      if (!cleaned[scopeKey]) cleaned[scopeKey] = {};
      cleaned[scopeKey][normQ] = { answer, savedAt };
    };

    // Pass 1: preserve already-scoped objects { [scopeKey]: { [normQ]: { answer, savedAt } } }
    for (const [rawScope, rawBucket] of Object.entries(cache)) {
      if (!isPlainObject(rawBucket)) continue;
      const scopeKey = rawScope === LEGACY_QA_SCOPE ? LEGACY_QA_SCOPE : rawScope.toLowerCase().trim();
      if (!isValidScopeKey(scopeKey)) continue;
      for (const [qKey, entry] of Object.entries(rawBucket)) {
        if (DISALLOWED_OBJ_KEYS.has(qKey)) continue;
        const norm = normalizeText(qKey);
        if (isProtectedQaKey(norm)) continue;
        const answer = validateQaAnswerValue(isPlainObject(entry) ? entry.answer : entry);
        if (!answer) continue;
        const rawTs = isPlainObject(entry) ? Number(entry.savedAt) : NaN;
        const savedAt = Number.isFinite(rawTs) && rawTs >= 0 ? rawTs : 0;
        putScoped(scopeKey, norm, answer, savedAt);
      }
    }

    // Pass 2: idempotently migrate legacy flat string entries to __legacy__ without overwriting existing entries
    for (const [k, v] of Object.entries(cache)) {
      if (isPlainObject(v) || DISALLOWED_OBJ_KEYS.has(k)) continue;
      const norm = normalizeText(k);
      if (isProtectedQaKey(norm)) continue;
      const answer = validateQaAnswerValue(v);
      if (!answer) continue;
      if (!cleaned[LEGACY_QA_SCOPE] || !Object.prototype.hasOwnProperty.call(cleaned[LEGACY_QA_SCOPE], norm)) {
        putScoped(LEGACY_QA_SCOPE, norm, answer, 0);
      }
    }

    return cleaned;
  }

  function countQaEntries(cache) {
    if (!isPlainObject(cache)) return 0;
    let total = 0;
    for (const val of Object.values(cache)) {
      if (isPlainObject(val)) {
        total += Object.keys(val).length;
      } else if (typeof val === "string") {
        total += 1;
      }
    }
    return total;
  }

  function mergeQaCaches(baseCache, overrideCache) {
    const base = sanitizeQaCache(baseCache);
    const over = sanitizeQaCache(overrideCache);
    for (const [scopeKey, bucket] of Object.entries(over)) {
      if (!base[scopeKey]) base[scopeKey] = {};
      for (const [normQ, entry] of Object.entries(bucket)) {
        const cur = base[scopeKey][normQ];
        if (!cur || (entry.savedAt || 0) >= (cur.savedAt || 0)) {
          base[scopeKey][normQ] = entry;
        }
      }
    }
    return base;
  }

  function parseBoolOrNull(v) {
    if (typeof v === "boolean") return v;
    const norm = normalizeText(String(v ?? ""));
    if (["true", "yes", "y"].includes(norm)) return true;
    if (["false", "no", "n"].includes(norm)) return false;
    return null;
  }

  function toUint8Array(bytes) {
    if (!bytes) return null;
    if (bytes instanceof Uint8Array) return bytes;
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (ArrayBuffer.isView(bytes)) {
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    return null;
  }

  function isValidPdfBytes(bytes) {
    const view = toUint8Array(bytes);
    if (!view || view.byteLength < 12 || view.byteLength > MAX_PDF_BYTES) return false;
    if (
      view[0] !== 0x25 ||
      view[1] !== 0x50 ||
      view[2] !== 0x44 ||
      view[3] !== 0x46 ||
      view[4] !== 0x2d
    ) {
      return false;
    }
    // Check PDF structural completeness: if the document defines PDF objects/xref, it must end with %%EOF
    const headLen = Math.min(view.byteLength, 2048);
    let headAscii = "";
    for (let i = 0; i < headLen; i += 1) headAscii += String.fromCharCode(view[i]);
    if (/\b\d+\s+\d+\s+obj\b/.test(headAscii) || /\bxref\b/.test(headAscii)) {
      const tailStart = Math.max(0, view.byteLength - 1024);
      let tailAscii = "";
      for (let i = tailStart; i < view.byteLength; i += 1) tailAscii += String.fromCharCode(view[i]);
      if (!tailAscii.includes("%%EOF")) return false;
    }
    return true;
  }

  const KNOWN_TOP_KEYS = new Set([
    "schema_version",
    "personal",
    "education",
    "experience",
    "test_scores",
    "skills",
    "work_authorization",
    "preferences",
    "standard_answers",
    "demographics",
    "document_labels",
    "custom_qa_cache"
  ]);

  function validateAndNormalizeProfile(raw) {
    const warnings = [];
    if (!isPlainObject(raw)) {
      throw new Error("Profile JSON must be an object.");
    }

    let schemaVersion;
    if (raw.schema_version === undefined || raw.schema_version === null) {
      schemaVersion = CURRENT_SCHEMA_VERSION;
    } else if (!Number.isInteger(raw.schema_version) || raw.schema_version < 1) {
      warnings.push(`Invalid schema_version (${String(raw.schema_version)}) treated as legacy and stamped as v${CURRENT_SCHEMA_VERSION}`);
      schemaVersion = CURRENT_SCHEMA_VERSION;
    } else if (raw.schema_version < CURRENT_SCHEMA_VERSION) {
      warnings.push(`Migrated profile schema_version ${raw.schema_version} to v${CURRENT_SCHEMA_VERSION}`);
      schemaVersion = CURRENT_SCHEMA_VERSION;
    } else if (raw.schema_version > CURRENT_SCHEMA_VERSION) {
      warnings.push(`Profile schema_version ${raw.schema_version} is newer than supported v${CURRENT_SCHEMA_VERSION}; preserved without downgrade.`);
      schemaVersion = raw.schema_version;
    } else {
      schemaVersion = CURRENT_SCHEMA_VERSION;
    }

    const extraTopKeys = Object.keys(raw).filter((k) => !KNOWN_TOP_KEYS.has(k));
    if (extraTopKeys.length) {
      warnings.push(`Unrecognized top-level keys ignored: ${extraTopKeys.join(", ")}`);
    }

    const personalRaw = isPlainObject(raw.personal) ? raw.personal : {};
    if (raw.personal !== undefined && !isPlainObject(raw.personal)) {
      warnings.push("personal was invalid and reset to {}");
    }

    const firstName = cleanStr(personalRaw.first_name);
    const lastName = cleanStr(personalRaw.last_name);
    const fullName = cleanStr(personalRaw.full_name) || [firstName, lastName].filter(Boolean).join(" ");

    const personal = {
      first_name: firstName,
      last_name: lastName,
      full_name: fullName,
      email: cleanStr(personalRaw.email),
      phone: cleanStr(personalRaw.phone),
      date_of_birth: cleanStr(personalRaw.date_of_birth),
      address_line1: cleanStr(personalRaw.address_line1 || personalRaw.address_line_1),
      address_line2: cleanStr(personalRaw.address_line2 || personalRaw.address_line_2),
      city: cleanStr(personalRaw.city),
      state: cleanStr(personalRaw.state),
      postal_code: cleanStr(personalRaw.postal_code),
      country: cleanStr(personalRaw.country),
      country_code: cleanStr(personalRaw.country_code),
      nationality: cleanStr(personalRaw.nationality),
      linkedin_url: cleanStr(personalRaw.linkedin_url),
      github_url: cleanStr(personalRaw.github_url),
      portfolio_url: cleanStr(personalRaw.portfolio_url || personalRaw.portfolio_or_zenodo_url || personalRaw.website_url)
    };

    if (!personal.email && !personal.full_name) {
      warnings.push("personal.email and personal.full_name are missing");
    }

    const countryIso = toIsoCountryCode(personal.country);
    const countryCodeIso = toIsoCountryCode(personal.country_code);
    if (countryIso && countryCodeIso && countryIso !== countryCodeIso) {
      warnings.push(
        `personal.country ("${personal.country}" -> ${countryIso}) disagrees with personal.country_code ("${personal.country_code}" -> ${countryCodeIso})`
      );
    }

    const education = [];
    if (Array.isArray(raw.education)) {
      raw.education.forEach((e) => {
        if (!isPlainObject(e)) return;
        const cgpaRaw = cleanStr(e.cgpa_or_score);
        let gpa = cleanStr(e.gpa);
        let gpaScale = cleanStr(e.gpa_scale);
        if ((!gpa || !gpaScale) && cgpaRaw) {
          const m = cgpaRaw.match(/(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?/);
          if (m) {
            if (!gpa) gpa = m[1];
            if (!gpaScale && m[2]) gpaScale = m[2];
          }
        }
        const endDate = cleanStr(e.end_date);
        let gradYear = cleanStr(e.graduation_year);
        if (!gradYear && endDate) {
          const ym = endDate.match(/\b(19\d{2}|20\d{2})\b/);
          if (ym) gradYear = ym[1];
        }
        education.push({
          institution: cleanStr(e.institution),
          degree: cleanStr(e.degree),
          degree_level: cleanStr(e.degree_level),
          major: cleanStr(e.major),
          status: cleanStr(e.status),
          start_date: cleanStr(e.start_date),
          end_date: endDate,
          graduation_year: gradYear,
          gpa,
          gpa_scale: gpaScale,
          cgpa_or_score: cgpaRaw,
          percentage: cleanStr(e.percentage)
        });
      });
    } else if (raw.education !== undefined) {
      warnings.push("education must be an array; ignored invalid value");
    }

    if (!education.length) {
      warnings.push("education is empty");
    } else if (education.length > 1) {
      warnings.push("education[0] is treated as the most recent degree");
    }

    const experience = [];
    if (Array.isArray(raw.experience)) {
      raw.experience.forEach((ex) => {
        if (!isPlainObject(ex)) return;
        experience.push({
          company: cleanStr(ex.company),
          role: cleanStr(ex.role),
          location: cleanStr(ex.location),
          start_date: cleanStr(ex.start_date),
          end_date: cleanStr(ex.end_date),
          current: Boolean(ex.current)
        });
      });
    } else if (raw.experience !== undefined) {
      warnings.push("experience must be an array; ignored invalid value");
    }

    const testScores = [];
    if (Array.isArray(raw.test_scores)) {
      raw.test_scores.forEach((t) => {
        if (!isPlainObject(t)) return;
        testScores.push({
          exam: cleanStr(t.exam),
          score: cleanStr(t.score),
          rank: cleanStr(t.rank),
          percentile: cleanStr(t.percentile)
        });
      });
    }

    let skills = [];
    if (Array.isArray(raw.skills)) {
      skills = raw.skills.map(cleanStr).filter(Boolean);
    } else if (isPlainObject(raw.skills)) {
      skills = Object.values(raw.skills).flat().map(cleanStr).filter(Boolean);
    }

    const stdRaw = isPlainObject(raw.standard_answers) ? raw.standard_answers : {};
    const workAuthRaw = isPlainObject(raw.work_authorization) ? raw.work_authorization : {};
    const prefRaw = isPlainObject(raw.preferences) ? raw.preferences : {};

    const byCountry = {};
    if (isPlainObject(workAuthRaw.by_country)) {
      for (const [rawCode, entry] of Object.entries(workAuthRaw.by_country)) {
        const code = toIsoCountryCode(rawCode);
        if (!code || !isPlainObject(entry)) {
          warnings.push(`Ignored invalid work_authorization.by_country entry: ${rawCode}`);
          continue;
        }
        byCountry[code] = {
          authorized_to_work: parseBoolOrNull(entry.authorized_to_work),
          requires_sponsorship: parseBoolOrNull(entry.requires_sponsorship),
          work_authorization: cleanStr(entry.work_authorization)
        };
      }
    }

    const legacyAuth = parseBoolOrNull(
      workAuthRaw.authorized_to_work !== undefined ? workAuthRaw.authorized_to_work : stdRaw.authorized_to_work
    );
    const legacySponsor = parseBoolOrNull(
      workAuthRaw.requires_sponsorship !== undefined ? workAuthRaw.requires_sponsorship : stdRaw.requires_sponsorship
    );
    const legacyStatus = cleanStr(workAuthRaw.work_authorization || stdRaw.work_authorization);

    if (
      (legacyAuth !== null || legacySponsor !== null || legacyStatus) &&
      Object.keys(byCountry).length === 0
    ) {
      warnings.push(
        "Legacy unscoped work_authorization preserved; configure work_authorization.by_country (e.g. {\"IN\": ...}) for auto-fill."
      );
    }

    const work_authorization = {
      by_country: byCountry,
      authorized_to_work: legacyAuth,
      requires_sponsorship: legacySponsor,
      work_authorization: legacyStatus,
      notice_period: cleanStr(workAuthRaw.notice_period || stdRaw.notice_period),
      salary_expectation: cleanStr(workAuthRaw.salary_expectation || stdRaw.expected_salary)
    };

    const preferences = {
      availability_window: cleanStr(prefRaw.availability_window || stdRaw.availability_window),
      research_interests: cleanStr(prefRaw.research_interests || stdRaw.research_interests),
      supervisor_or_advisor: cleanStr(prefRaw.supervisor_or_advisor || stdRaw.supervisor_or_advisor),
      years_of_experience: cleanStr(prefRaw.years_of_experience || stdRaw.years_of_experience)
    };

    const demoRaw = isPlainObject(raw.demographics) ? raw.demographics : {};
    const demographics = {
      gender: cleanStr(demoRaw.gender),
      ethnicity: cleanStr(demoRaw.ethnicity),
      veteran_status: cleanStr(demoRaw.veteran_status),
      disability_status: cleanStr(demoRaw.disability_status),
      religion: cleanStr(demoRaw.religion),
      caste: cleanStr(demoRaw.caste),
      sexual_orientation: cleanStr(demoRaw.sexual_orientation),
      marital_status: cleanStr(demoRaw.marital_status)
    };

    const labelsRaw = isPlainObject(raw.document_labels) ? raw.document_labels : {};
    const document_labels = {
      resume_primary: cleanStr(labelsRaw.resume_primary || labelsRaw.primary) || DOC_DEFAULT_LABELS.resume_primary,
      resume_secondary: cleanStr(labelsRaw.resume_secondary || labelsRaw.resume_alt || labelsRaw.secondary || labelsRaw.alt) || DOC_DEFAULT_LABELS.resume_secondary,
      cover_letter: cleanStr(labelsRaw.cover_letter) || DOC_DEFAULT_LABELS.cover_letter,
      transcript: cleanStr(labelsRaw.transcript) || DOC_DEFAULT_LABELS.transcript
    };

    const rawCache = raw.custom_qa_cache;
    const custom_qa_cache = sanitizeQaCache(rawCache);
    if (isPlainObject(rawCache) && countQaEntries(rawCache) > countQaEntries(custom_qa_cache)) {
      warnings.push("Sensitive or protected entries were removed from custom_qa_cache");
    }

    const profile = {
      schema_version: schemaVersion,
      personal,
      education,
      experience,
      test_scores: testScores,
      skills,
      work_authorization,
      preferences,
      demographics,
      document_labels,
      custom_qa_cache
    };

    return { profile, warnings };
  }

  const api = {
    ALLOWED_DOC_KEYS,
    CURRENT_SCHEMA_VERSION,
    DOC_DEFAULT_LABELS,
    MAX_PDF_BYTES,
    POSTAL_PIN_RE,
    AUTH_PIN_RE,
    SENSITIVE_FIELD_RE,
    CONSENT_FIELD_RE,
    LEGAL_WORK_AUTH_RE,
    DEMOGRAPHIC_RE,
    SCHOOL_LEVEL_RE,
    PROTECTED_LEARN_RE,
    OTHER_PERSON_SECTION_RE,
    COUNTRY_CODE_MAP,
    LEGACY_QA_SCOPE,
    KNOWN_ATS_DOMAINS,
    normalizeText,
    toIsoCountryCode,
    isSensitiveFieldText,
    isProtectedQaKey,
    isValidPdfBytes,
    computeScopeKey,
    isScopeKeyAutoFillSafe,
    isValidScopeKey,
    sanitizeQaCache,
    countQaEntries,
    mergeQaCaches,
    validateAndNormalizeProfile
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFProfile = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
