(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFMatcher) return;

  const ProfileLib = typeof require === "function" ? require("./profile.js") : root.IAFProfile;
  const {
    LEGACY_QA_SCOPE,
    normalizeText,
    toIsoCountryCode,
    isSensitiveFieldText,
    isProtectedQaKey,
    computeScopeKey,
    isScopeKeyAutoFillSafe,
    sanitizeQaCache,
    CONSENT_FIELD_RE,
    DEMOGRAPHIC_RE,
    SCHOOL_LEVEL_RE,
    OTHER_PERSON_SECTION_RE
  } = ProfileLib;

  const EXCLUDED_INPUT_TYPES = new Set([
    "hidden", "submit", "button", "reset", "image", "password", "search", "color", "range"
  ]);
  const EXCLUDED_AUTOCOMPLETE_RE = /\b(current-password|new-password|one-time-code|cc-name|cc-given-name|cc-additional-name|cc-family-name|cc-number|cc-exp|cc-exp-month|cc-exp-year|cc-csc|cc-type|billing)\b/i;
  const QUESTION_HINT_RE = /(\?|\bwhy\b|\bdescribe\b|\bexplain\b|\btell us\b|\bmotivation\b|\bstatement\b|\bsummary\b|\bcover letter\b|\babout yourself\b|\bhow did you\b|\bwhat makes\b|\bplease (?:state|mention|list)\b|\bstate why\b)/i;
  const PROSE_QUESTION_RE = /(\bwhy\b|\bdescribe\b|\bexplain\b|\btell us\b|\bmotivation\b|\bstatement\b|\bsummary\b|\bcover letter\b|\babout yourself\b|\bhow did you\b|\bwhat makes\b|\bplease (?:state|mention|list)\b|\bstate why\b)/i;
  const TARGET_RE = /\b(applying|apply|desired|preferred|interested|target|host|receiving|join|which team|team|position)\b/;
  const JOB_LOC_RE = /\b(job|work|office|preferred|desired|relocat\w*|interview|host|receiving|target|employer|company|university)\b/;
  const EMPLOYER_RELATION_RE = /\b(previously|ever\s+worked|worked\s+(?:here|for|at|with)|employed\s+(?:here|by|at)|former\s+employee|current\s+employee|know\s+anyone|relative|family\s+member|referred\s+by|referral)\b/i;

  // Routine consent checkbox classification (fail-closed): whole-label anchored templates only.
  // Every clause must fit (a) privacy/terms, (b) personal data processing for this application,
  // or (c) truth/accuracy of provided info. Any leftover word, negation, truncation, or hidden helper clause stays manual.
  const CONSENT_OWNER_SLOT = "(?:the |our |(?:[a-z0-9][a-z0-9.&-]*(?: (?!and |or |not |no |my |your |with |for |under |by )[a-z0-9.&-]+){0,2}'s ))?";
  const CONSENT_DOC_OBJ = `${CONSENT_OWNER_SLOT}(?:privacy (?:policy|notice|statement)|data (?:processing|privacy|protection) (?:policy|notice|statement)|terms(?: and conditions| of use| of service)?|terms and privacy(?: policy| notice)?)`;
  const CONSENT_CLAUSE_A_RE = new RegExp(
    `^(?:i (?:have read|have read and (?:agree to|accept|understand|acknowledge)|read and agree to|acknowledge|accept|agree to|consent to) )?${CONSENT_DOC_OBJ}(?: and ${CONSENT_DOC_OBJ})?(?: \\(gdpr\\)| gdpr)?$`
  );
  const CONSENT_CLAUSE_B_RE = new RegExp(
    `^(?:i (?:acknowledge|agree to|consent to) )?(?:the )?(?:processing|collection and processing|storage and processing|use) of my personal data(?: (?:in accordance with|as described in|under|pursuant to) ${CONSENT_OWNER_SLOT}privacy (?:policy|notice|statement))?(?: (?:for|in connection with) (?:this|my) (?:job )?application(?: process)?)?(?: \\(gdpr\\)| gdpr)?$`
  );
  const CONSENT_CLAUSE_C_RE =
    /^(?:i (?:certify|confirm|declare|attest|acknowledge) (?:that )?)?(?:the |all )?(?:information|details|answers|statements|application) (?:i (?:have )?provided |submitted |above )?(?:is|are) (?:true|accurate|complete|correct)(?:(?:,| and) (?:true|accurate|complete|correct))*(?: to the best of my knowledge(?: and belief)?)?$/;
  const CONSENT_NEGATION_RE = /\b(?:do not|don'?t|cannot|can'?t|refuse|decline|withdraw|opt out|disagree|never|not agree|not consent|not accept|not true|not accurate)\b/i;

  // Defense-in-depth blocklist kept as a second guard on top of the anchored templates.
  const BLOCKED_CONSENT_RE = new RegExp(
    [
      "\\b(?:marketing|newsletter|newsletters|promotional|promotions|talent\\s+community|talent\\s+network|talent\\s+pool|future\\s+opportunit(?:y|ies)|job\\s+alerts?|sms\\s+alerts?|text\\s+messages?|updates?\\s+(?:by|via)\\s+(?:email|sms|phone)|keep\\s+me\\s+(?:informed|updated)|send\\s+me\\s+(?:updates|emails|alerts)|contact\\s+me\\s+(?:about|for)\\s+(?:future|other)|opt[- ]?in|subscribe)\\b",
      "\\b(?:background\\s+(?:check|investigation)|credit\\s+check|consumer\\s+report|reference\\s+check|drug\\s+(?:test|screen(?:ing)?)|medical\\s+exam|driving\\s+record|biometric)\\b",
      "\\b(?:arbitrat(?:ion|e)|waiv(?:er|e)|jury\\s+trial|class\\s+action|indemnif(?:y|ication)|hold\\s+harmless|release\\s+(?:of\\s+)?liability|non[- ]?disclosure|nda|confidentiality\\s+agreement|ip\\s+assignment|service\\s+bond)\\b",
      "\\b(?:criminal|conviction|convicted|felony|misdemeanor|offen[cs]e|arrest|non[- ]?compete|non[- ]?solicit(?:ation)?|restrictive\\s+covenant|relatives?|family\\s+members?|spouse|partner\\s+works|know\\s+anyone|prior\\s+employ(?:ment|ee)|previous(?:ly)?\\s+employ(?:ed|ment)|ever\\s+worked|previously\\s+worked|former\\s+employee|current\\s+employee|work\\s+authori[sz]ation|authori[sz]ed\\s+to\\s+work|eligible\\s+to\\s+work|right\\s+to\\s+work|visa|sponsorship|citizen(?:ship)?|permanent\\s+resident|green\\s+card|export\\s+control|sanctions?|debarred|conflict\\s+of\\s+interest|ai[- ]assisted|partner\\s+companies|retained\\s+for)\\b",
      "\\b(?:gender|sex|race|ethnic(?:ity)?|veteran|disabilit(?:y|ies)|disabled|religion|caste|sexual\\s+orientation|marital\\s+status|pronouns?|indigenous|hispanic|latino|eeo|equal\\s+opportunity)\\b"
    ].join("|"),
    "i"
  );

  function normalizeConsentClause(raw) {
    return String(raw || "")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\*+\s*/, "")
      .replace(/\s*\(?\s*required\s*\)?\s*\*?\s*$/i, "")
      .replace(/\s*[.*!]+$/, "")
      .trim()
      .toLowerCase();
  }

  function isRoutineConsentLabel(text) {
    const raw = String(text || "").replace(/\s+/g, " ").trim();
    if (!raw || raw.length < 5 || raw.length > 260) return false;
    if (/(?:\.\.\.|\u2026)\s*\*?\s*$/.test(raw)) return false;
    if (CONSENT_NEGATION_RE.test(raw)) return false;
    if (BLOCKED_CONSENT_RE.test(raw)) return false;

    const norm = normalizeConsentClause(raw);
    if (!norm) return false;

    const matchesTemplate = (c) =>
      CONSENT_CLAUSE_A_RE.test(c) ||
      CONSENT_CLAUSE_B_RE.test(c) ||
      CONSENT_CLAUSE_C_RE.test(c);

    if (matchesTemplate(norm)) return true;

    const clauses = norm
      .split(/\s*;\s*|\.\s+/)
      .map((c) => c.replace(/[.;]+$/, "").trim())
      .filter(Boolean);
    return clauses.length >= 2 && clauses.every(matchesTemplate);
  }

  function isBenignHelperText(helper) {
    const h = normalizeConsentClause(helper);
    return !h || h === "required" || h === "optional" || h === "please check this box";
  }

  function shouldAutoTickConsentCheckbox(field) {
    const primary = String(field.label || field.ariaLabel || "").trim();
    if (!primary || !isRoutineConsentLabel(primary)) return false;
    if (field.ariaLabel && normalizeConsentClause(field.ariaLabel) !== normalizeConsentClause(primary)) {
      if (!isRoutineConsentLabel(field.ariaLabel)) return false;
    }
    if (field.helper && !isBenignHelperText(field.helper)) {
      if (!isRoutineConsentLabel(field.helper)) return false;
    }
    return true;
  }

  const MONTHS = {
    jan: "01", january: "01", feb: "02", february: "02", mar: "03", march: "03",
    apr: "04", april: "04", may: "05", jun: "06", june: "06", jul: "07", july: "07",
    aug: "08", august: "08", sep: "09", sept: "09", september: "09",
    oct: "10", october: "10", nov: "11", november: "11", dec: "12", december: "12"
  };

  const COUNTRY_ALIASES = {
    india: ["in", "ind", "republic of india", "bharat"],
    "united states": ["us", "usa", "united states of america", "america"],
    "united kingdom": ["uk", "gb", "gbr", "great britain", "england"],
    germany: ["de", "deu", "deutschland"],
    switzerland: ["ch", "che"],
    canada: ["ca", "can"],
    australia: ["au", "aus"],
    singapore: ["sg", "sgp"],
    france: ["fr", "fra"],
    netherlands: ["nl", "nld", "holland"],
    japan: ["jp", "jpn"]
  };

  // Multi-word and unambiguous country names (case-insensitive) + uppercase ISO-2 codes (case-sensitive)
  const NAMED_COUNTRY_PATTERNS = [
    [/\b(?:united states of america|united states|u\.s\.a\.|u\.s\.|usa)\b/i, "US"],
    [/\b(?:united kingdom|great britain|england|scotland|wales)\b/i, "GB"],
    [/\b(?:republic of india|india|bharat)\b/i, "IN"],
    [/\b(?:germany|deutschland)\b/i, "DE"],
    [/\b(?:switzerland|schweiz|suisse)\b/i, "CH"],
    [/\bcanada\b/i, "CA"],
    [/\baustralia\b/i, "AU"],
    [/\bsingapore\b/i, "SG"],
    [/\bfrance\b/i, "FR"],
    [/\b(?:the netherlands|netherlands|holland)\b/i, "NL"],
    [/\bjapan\b/i, "JP"],
    [/\bireland\b/i, "IE"],
    [/\bsweden\b/i, "SE"],
    [/\bnorway\b/i, "NO"],
    [/\bdenmark\b/i, "DK"],
    [/\bfinland\b/i, "FI"],
    [/\bitaly\b/i, "IT"],
    [/\bspain\b/i, "ES"],
    [/\baustria\b/i, "AT"],
    [/\bbelgium\b/i, "BE"],
    [/\bportugal\b/i, "PT"],
    [/\bpoland\b/i, "PL"],
    [/\b(?:czech republic|czechia)\b/i, "CZ"],
    [/\bnew zealand\b/i, "NZ"],
    [/\b(?:south korea|republic of korea)\b/i, "KR"],
    [/\b(?:united arab emirates|uae)\b/i, "AE"],
    [/\bisrael\b/i, "IL"],
    [/\bbrazil\b/i, "BR"],
    [/\bmexico\b/i, "MX"],
    [/\bchina\b/i, "CN"]
  ];

  const UPPERCASE_ISO_CODES = new Set([
    "IN", "US", "UK", "GB", "DE", "CH", "CA", "AU", "SG", "FR", "NL", "JP",
    "IE", "SE", "NO", "DK", "FI", "IT", "ES", "AT", "BE", "PT", "PL", "CZ",
    "NZ", "KR", "AE", "IL", "BR", "MX", "CN"
  ]);

  const SYNONYM_GROUPS = [
    ["yes", "y", "true", "i am", "i do", "authorized", "authorised"],
    ["no", "n", "false", "i am not", "i do not"],
    ["india", "in", "ind", "republic of india", "bharat"],
    ["united states", "united states of america", "us", "usa", "america"],
    ["united kingdom", "uk", "gb", "gbr", "great britain", "england"],
    ["germany", "de", "deu", "deutschland"],
    ["switzerland", "ch", "che"],
    ["canada", "ca", "can"],
    ["australia", "au", "aus"],
    ["singapore", "sg", "sgp"],
    ["france", "fr", "fra"],
    ["netherlands", "nl", "nld", "holland"],
    ["japan", "jp", "jpn"],
    ["masters", "master", "master s", "ms", "m s", "msc", "m sc", "mtech", "m tech", "m e", "m a", "m phil", "mba", "mca", "graduate", "postgraduate", "post graduate", "pg"],
    ["bachelors", "bachelor", "bachelor s", "bs", "b s", "bsc", "b sc", "btech", "b tech", "be", "b e", "b a", "bca", "b com", "bcom", "undergraduate", "ug"],
    ["phd", "ph d", "doctorate", "doctoral", "dphil"],
    ["associate", "associate s", "aa", "as"]
  ];

  const DEMO_KEYS = [
    [/\b(gender|sex|pronouns?)\b/, "gender"],
    [/\b(race|ethnic|ethnicity)\b/, "ethnicity"],
    [/\bveteran\b/, "veteran_status"],
    [/\b(disability|disabled)\b/, "disability_status"],
    [/\breligion\b/, "religion"],
    [/\bcaste\b/, "caste"],
    [/\bsexual orientation\b/, "sexual_orientation"],
    [/\bmarital status\b/, "marital_status"]
  ];

  function escapeRe(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function hasKeyword(text, keywords) {
    if (!text) return false;
    return keywords.some((kw) => new RegExp(`\\b${escapeRe(kw)}\\b`, "i").test(text));
  }

  function validStr(val) {
    if (val === null || val === undefined) return null;
    const s = String(val).trim();
    return s && s.toUpperCase() !== "TODO" ? s : null;
  }

  function toYesNo(v) {
    if (v === true) return "Yes";
    if (v === false) return "No";
    const n = normalizeText(String(v ?? ""));
    if (["yes", "true", "y"].includes(n)) return "Yes";
    if (["no", "false", "n"].includes(n)) return "No";
    return null;
  }

  function countryCanon(s) {
    const n = normalizeText(s);
    if (!n) return null;
    for (const [k, list] of Object.entries(COUNTRY_ALIASES)) {
      if (n === k || list.includes(n)) return k;
    }
    return null;
  }

  function extractCountryCodes(rawText) {
    const text = String(rawText || "");
    if (!text.trim()) return [];
    const found = new Set();

    for (const [re, code] of NAMED_COUNTRY_PATTERNS) {
      if (re.test(text)) found.add(code);
    }

    // Match standalone uppercase ISO-2 codes (e.g. "US", "IN", "UK", "DE") so lowercase "in" or "us" never triggers.
    const isoMatches = text.match(/\b[A-Z]{2}\b/g) || [];
    for (const tok of isoMatches) {
      if (UPPERCASE_ISO_CODES.has(tok)) {
        found.add(toIsoCountryCode(tok));
      }
    }

    return Array.from(found).filter(Boolean);
  }

  function inspectWorkAuthContext(field, ctx = {}) {
    const fieldText = [field.label, field.ariaLabel, field.helper].filter(Boolean).join(" ");
    const ctxText = [ctx.sectionHeading || field.sectionHeading, ctx.formCountry].filter(Boolean).join(" ");

    const labelCountries = extractCountryCodes(fieldText);
    const ctxCountries = extractCountryCodes(ctxText);

    if (labelCountries.length > 1) return { status: "ambiguous" };

    if (labelCountries.length === 1) {
      const target = labelCountries[0];
      if (ctxCountries.length >= 1 && !ctxCountries.includes(target)) {
        return { status: "ambiguous" };
      }
      return { status: "country", countryCode: target };
    }

    if (ctxCountries.length > 1) return { status: "ambiguous" };
    if (ctxCountries.length === 1) return { status: "country", countryCode: ctxCountries[0] };
    return { status: "unspecified" };
  }

  function detectWorkAuthJurisdiction(field, ctx = {}) {
    const info = inspectWorkAuthContext(field, ctx);
    return info.status === "country" ? info.countryCode : null;
  }

  function resolveWorkAuthAnswer(entry, isSponsorshipQ, isWorkAuthQ, yesNoQ) {
    if (!entry || typeof entry !== "object") return null;
    if (isSponsorshipQ) {
      const yn = toYesNo(entry.requires_sponsorship);
      if (yn) return { value: yn, key: "requires_sponsorship" };
    }
    if (isWorkAuthQ) {
      const yn = toYesNo(entry.authorized_to_work);
      if (yesNoQ && yn) return { value: yn, key: "authorized_to_work" };
      const val = validStr(entry.work_authorization) || yn;
      if (val) return { value: val, key: "authorized_to_work" };
    }
    return null;
  }

  function degreeLevel(s) {
    const n = normalizeText(s);
    if (!n) return null;
    if (/\b(ph d|phd|doctorate|doctoral|dphil)\b/.test(n)) return "doctorate";
    if (/\b(m tech|mtech|m e|m s|ms|m sc|msc|m a|m phil|master|masters|master s|postgraduate|post graduate|pg|mba|mca)\b/.test(n)) return "master";
    if (/\b(b tech|btech|b e|b s|bs|b sc|bsc|b a|bachelor|bachelors|bachelor s|undergraduate|ug|bca|b com|bcom)\b/.test(n)) return "bachelor";
    if (/\b(associate|associate s|aa|as)\b/.test(n)) return "associate";
    return null;
  }

  function formatDateForInput(rawDate, inputType) {
    const raw = (rawDate || "").toString().trim();
    if (!raw || raw.toUpperCase() === "TODO") return "";

    let year;
    let month;
    let day = "01";
    let m;

    if ((m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/))) {
      [, year, month, day] = m;
    } else if ((m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/))) {
      [, day, month, year] = m;
    } else if ((m = raw.match(/^(\d{2})\/(\d{4})$/))) {
      [, month, year] = m;
    } else if ((m = raw.match(/^(\d{4})-(\d{2})$/))) {
      [, year, month] = m;
    } else if ((m = raw.match(/^([a-zA-Z]+)\s+(\d{4})$/))) {
      month = MONTHS[m[1].toLowerCase()] || "";
      year = m[2];
    } else if ((m = raw.match(/^(\d{4})$/))) {
      year = m[1];
      month = "01";
    } else {
      return inputType === "date" || inputType === "month" ? "" : raw;
    }

    const moNum = Number(month);
    const dayNum = Number(day);
    if (moNum < 1 || moNum > 12 || dayNum < 1 || dayNum > 31) return "";

    if (inputType === "date") return `${year}-${month}-${day}`;
    if (inputType === "month") return `${year}-${month}`;
    return raw;
  }

  function extractDateParts(rawDate) {
    const iso = formatDateForInput(rawDate, "date");
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) {
      const yOnly = String(rawDate || "").match(/\b(19\d{2}|20\d{2})\b/);
      return { year: yOnly ? yOnly[1] : "", month: "", monthName: "" };
    }
    const monthNames = [
      "", "January", "February", "March", "April", "May", "June",
      "July", "August", "September", "October", "November", "December"
    ];
    const moNum = Number(m[2]);
    return { year: m[1], month: m[2], monthName: monthNames[moNum] || "" };
  }

  function extractDialCode(phone) {
    const m = String(phone || "").trim().match(/^(\+\d{1,4})\b/);
    return m ? m[1] : "";
  }

  function stripDialCode(phone) {
    const raw = String(phone || "").trim();
    const m = raw.match(/^\+\d{1,4}[\s-]*(.+)$/);
    return m ? m[1].trim() : raw;
  }

  function isExcludedControl(field) {
    const type = (field.type || "text").toLowerCase();
    if (EXCLUDED_INPUT_TYPES.has(type)) return true;

    const ac = (field.autocomplete || "").toLowerCase();
    if (ac && EXCLUDED_AUTOCOMPLETE_RE.test(ac)) return true;

    if (field.role === "searchbox" || field.inSearchContainer) return true;

    const primaryText = [field.label, field.ariaLabel, field.placeholder, field.name, field.id].join(" ");
    if (isSensitiveFieldText(primaryText, { type, autocomplete: ac })) return true;

    const labelOrPlaceholder = [field.label, field.ariaLabel, field.placeholder].join(" ");
    if (/\bsearch\b/i.test(labelOrPlaceholder) && !/\bresearch\b/i.test(labelOrPlaceholder)) {
      return true;
    }
    return false;
  }

  function parseAutocompleteToken(rawAc) {
    if (!rawAc) return "";
    const tokens = rawAc.toLowerCase().trim().split(/\s+/);
    for (let i = tokens.length - 1; i >= 0; i -= 1) {
      const t = tokens[i];
      if (!t || t === "on" || t === "off" || t === "shipping" || t === "billing" || t.startsWith("section-")) continue;
      return t;
    }
    return "";
  }

  function pickEducation(profile, primaryText, sectionNorm, blockIndex) {
    const edus = Array.isArray(profile.education) ? profile.education : [];
    if (!edus.length) return {};
    if (edus.length > 1) {
      const fieldLevel = degreeLevel(primaryText);
      if (fieldLevel) {
        const byFieldLevel = edus.find((e) => degreeLevel(e.degree_level || e.degree) === fieldLevel);
        if (byFieldLevel) return byFieldLevel;
      }
      if (/\b(current|ongoing|in progress|pursuing)\b/i.test(primaryText)) {
        const currentEdu = edus.find((e) => /\b(in progress|current|pursuing)\b/i.test(e.status || ""));
        if (currentEdu) return currentEdu;
      }
      if (/\b(completed|previous|prior|undergrad|undergraduate)\b/i.test(primaryText)) {
        const prevEdu = edus.find((e) => /completed/i.test(e.status || ""));
        if (prevEdu) return prevEdu;
      }
      if (typeof blockIndex === "number" && blockIndex > 0 && edus[blockIndex]) {
        return edus[blockIndex];
      }
      const sectionLevel = degreeLevel(sectionNorm);
      if (sectionLevel) {
        const bySectionLevel = edus.find((e) => degreeLevel(e.degree_level || e.degree) === sectionLevel);
        if (bySectionLevel) return bySectionLevel;
      }
      if (/\b(completed|previous|prior|undergrad|undergraduate)\b/i.test(sectionNorm)) {
        return edus.find((e) => /completed/i.test(e.status || "")) || edus[1];
      }
    }
    return edus[0];
  }

  function pickExperience(profile, blockIndex) {
    const exps = Array.isArray(profile.experience) ? profile.experience : [];
    if (!exps.length) return {};
    return exps[blockIndex] || exps[0];
  }

  function gradeValue(edu, field, text) {
    if (/\b(percentage|percent|marks)\b/.test(text)) {
      return validStr(edu.percentage);
    }
    const gpaNum = validStr(edu.gpa);
    const rawCgpa = validStr(edu.cgpa_or_score);
    const numericOnly =
      field.type === "number" ||
      ["decimal", "numeric"].includes(field.inputMode) ||
      (field.maxLength > 0 && field.maxLength <= 5) ||
      /^\d+(\.\d+)?$/.test((field.placeholder || "").trim()) ||
      /\bout of\b/.test(text);

    if (numericOnly) {
      if (gpaNum) return gpaNum;
      const m = (rawCgpa || "").match(/(\d+(?:\.\d+)?)/);
      return m ? m[1] : null;
    }
    return rawCgpa || gpaNum;
  }

  function gradeScaleMax(profile, edu) {
    if (validStr(edu.gpa_scale)) return validStr(edu.gpa_scale);
    for (const e of profile.education || []) {
      if (validStr(e.gpa_scale)) return validStr(e.gpa_scale);
    }
    return null;
  }

  function matchByAutocomplete(field, profile, sectionNorm) {
    const token = parseAutocompleteToken(field.autocomplete);
    if (!token) return null;

    const p = profile.personal || {};
    const edu = pickEducation(profile, "", sectionNorm, field.blockIndex || 0);
    const exp = pickExperience(profile, field.blockIndex || 0);
    const inEducation = /\b(education|academic|university|degree|school)\b/.test(sectionNorm);

    switch (token) {
      case "given-name": return { value: validStr(p.first_name), source: "autocomplete:given-name" };
      case "family-name": return { value: validStr(p.last_name), source: "autocomplete:family-name" };
      case "name": return { value: validStr(p.full_name), source: "autocomplete:name" };
      case "email": return { value: validStr(p.email), source: "autocomplete:email" };
      case "tel-country-code": {
        const dial = extractDialCode(p.phone);
        return { value: validStr(dial || p.country_code || p.country), source: "autocomplete:tel-country-code" };
      }
      case "tel-national":
        return { value: validStr(stripDialCode(p.phone)), source: "autocomplete:tel-national" };
      case "tel": return { value: validStr(field.hasDialCodeSibling ? stripDialCode(p.phone) : p.phone), source: "autocomplete:tel" };
      case "street-address":
      case "address-line1": return { value: validStr(p.address_line1), source: "autocomplete:address-line1" };
      case "address-line2": return { value: validStr(p.address_line2), source: "autocomplete:address-line2" };
      case "address-level2": return { value: validStr(p.city), source: "autocomplete:city" };
      case "address-level1": return { value: validStr(p.state), source: "autocomplete:state" };
      case "postal-code": return { value: validStr(p.postal_code), source: "autocomplete:postal-code" };
      case "country": return { value: validStr(p.country_code || p.country), source: "autocomplete:country" };
      case "country-name": return { value: validStr(p.country), source: "autocomplete:country-name" };
      case "bday": return { value: validStr(formatDateForInput(p.date_of_birth, field.type)), source: "autocomplete:bday" };
      case "organization":
        return inEducation
          ? { value: validStr(edu.institution), source: "autocomplete:education.institution" }
          : { value: validStr(exp.company), source: "autocomplete:experience.company" };
      case "organization-title": return { value: validStr(exp.role), source: "autocomplete:experience.role" };
      case "url": return { value: validStr(p.portfolio_url || p.linkedin_url), source: "autocomplete:url" };
      default: return null;
    }
  }

  function acceptsPdf(acceptAttr) {
    const accept = (acceptAttr || "").trim().toLowerCase();
    if (!accept) return true;
    return accept.includes("pdf") || accept.includes("application/*") || accept.includes("*/*");
  }

  function matchFileField(field, resumeChoice, ctx = {}) {
    if (!acceptsPdf(field.accept)) return null;
    const labelText = normalizeText([field.label, field.ariaLabel, field.name, field.id, field.placeholder, field.helper].join(" "));
    const sectionText = normalizeText(ctx.sectionHeading || field.sectionHeading || "");
    const hintsText = normalizeText(ctx.ancestorHints || field.ancestorHints || "");
    if (OTHER_PERSON_SECTION_RE.test(`${sectionText} ${hintsText} ${labelText}`)) return null;
    if (hasKeyword(labelText, ["transcript", "grade sheet", "marksheet", "academic record"])) return "transcript";
    if (hasKeyword(labelText, ["motivation", "cover letter", "statement of purpose", "sop", "letter of intent"])) return "cover_letter";
    if (hasKeyword(labelText, ["cv", "resume", "curriculum vitae"])) {
      return resumeChoice === "secondary" || resumeChoice === "alt" ? "resume_secondary" : "resume_primary";
    }
    return null;
  }

  function matchStructured(field, profile, ctx = {}) {
    if (isExcludedControl(field)) {
      return { action: "skip", value: null, source: "excluded" };
    }

    const rawLabel = field.label || field.ariaLabel || field.placeholder || "";
    const primary = normalizeText([field.label, field.ariaLabel, field.placeholder].filter(Boolean).join(" "));
    const attrs = normalizeText([field.name, field.id, field.atsHints].filter(Boolean).join(" ").replace(/([a-z])([A-Z])/g, "$1 $2"));
    const wordCount = primary ? primary.split(" ").length : 0;
    const isTextarea = field.tag === "textarea" || field.kind === "richtext";
    const isQuestion = PROSE_QUESTION_RE.test(rawLabel) || wordCount > 10;
    const matchText = isQuestion ? primary : (primary ? `${primary} ${attrs}`.trim() : attrs);
    const sectionNorm = normalizeText(ctx.sectionHeading || field.sectionHeading || "");
    const hintsNorm = normalizeText(ctx.ancestorHints || field.ancestorHints || "");

    // Guard 1: Checkboxes — fail-closed routine privacy/terms/accuracy templates only when toggle is enabled.
    // Any unknown/bundled clause, negation, truncation, or extra helper/ariaLabel clause stays manual.
    if (field.kind === "checkbox" || (field.type || "").toLowerCase() === "checkbox") {
      if (ctx.tickConsents === true && shouldAutoTickConsentCheckbox(field)) {
        return { action: "fill", value: true, source: "routine_consent" };
      }
      const combined = [rawLabel, field.ariaLabel, field.helper].filter(Boolean).join(" ");
      const isConsent = CONSENT_FIELD_RE.test(combined);
      return { action: "skip", value: null, source: isConsent ? "consent_guard" : "checkbox_guard" };
    }

    // Guard 2: Never fill another person's section (referees, recommenders, emergency contacts)
    if (OTHER_PERSON_SECTION_RE.test(`${sectionNorm} ${hintsNorm} ${primary}`)) {
      return { action: "skip", value: null, source: "other_person_guard" };
    }

    // Guard 3: Demographic fields only filled if explicitly configured in profile.demographics
    if (DEMOGRAPHIC_RE.test(primary)) {
      const demo = profile.demographics || {};
      for (const [re, key] of DEMO_KEYS) {
        if (re.test(primary)) {
          const val = validStr(demo[key]);
          if (val) return { action: "fill", value: val, source: `demographics.${key}` };
          return { action: "skip", value: null, source: "demographic_guard" };
        }
      }
      return { action: "skip", value: null, source: "demographic_guard" };
    }

    // Guard 4: Never fill 10th/12th/secondary school fields with university education
    if (SCHOOL_LEVEL_RE.test(`${primary} ${sectionNorm}`)) {
      return { action: "none", value: null, source: "school_guard" };
    }

    // Tier 1: HTML autocomplete tokens
    const acMatch = matchByAutocomplete(field, profile, sectionNorm);
    if (acMatch && acMatch.value !== null) {
      return { action: "fill", value: acMatch.value, source: acMatch.source };
    }

    const p = profile.personal || {};
    const eduIdx = typeof ctx.eduIdx === "number" ? ctx.eduIdx : (field.blockIndex || 0);
    const expIdx = typeof ctx.expIdx === "number" ? ctx.expIdx : (field.blockIndex || 0);
    const edu = pickEducation(profile, primary, sectionNorm, eduIdx);
    const exp = pickExperience(profile, expIdx);
    const wa = profile.work_authorization || {};
    const pref = profile.preferences || {};
    const inputType = (field.type || "text").toLowerCase();

    const yesNoQ = /\?|^(are|do|did|will|have|has|can|is|were) (?:you|your)\b/i.test(rawLabel.trim()) ||
      /^(are|do|did|will|have|has|can|is|were) (?:you|your)\b/i.test(primary);
    const isBooleanPrompt = /^(are|do|did|will|have|has|can|is|were)\b/i.test(primary) ||
      (field.kind === "radio_group" && Array.isArray(field.options) && field.options.length === 2 &&
        field.options.every((o) => /^(yes|no|y|n)$/i.test(normalizeText(o.label))));
    const openQuestion = PROSE_QUESTION_RE.test(rawLabel) && !/^(are|do|will|have|can|is) you\b/i.test(primary);
    const inEdu = /\b(education|academic|qualification|degree|university|study|studies|schooling)\b/.test(`${sectionNorm} ${primary} ${attrs}`);
    const inExp = /\b(experience|employment|work history|employer|company|job)\b/.test(`${sectionNorm} ${primary} ${attrs}`);
    const targeting = TARGET_RE.test(primary);
    const employerRelationQ = EMPLOYER_RELATION_RE.test(rawLabel);

    if (!isTextarea && !openQuestion) {
      // Personal identity (block Yes/No boolean prompts)
      if (!isBooleanPrompt) {
        if (hasKeyword(matchText, ["first name", "given name", "forename", "fname"])) {
          return { action: "fill", value: validStr(p.first_name), source: "personal.first_name" };
        }
        if (hasKeyword(matchText, ["last name", "surname", "family name", "lname"])) {
          return { action: "fill", value: validStr(p.last_name), source: "personal.last_name" };
        }
        if (hasKeyword(matchText, ["full name", "applicant name", "your name", "legal name"]) || primary === "name" || matchText === "name") {
          return { action: "fill", value: validStr(p.full_name), source: "personal.full_name" };
        }
        if (inputType === "email" || hasKeyword(matchText, ["email", "e mail"])) {
          return { action: "fill", value: validStr(p.email), source: "personal.email" };
        }
        if (hasKeyword(matchText, ["phone country code", "country code", "dial code", "calling code"])) {
          const dial = extractDialCode(p.phone);
          if (field.kind === "select" || field.kind === "aria_combobox") {
            return { action: "fill", value: validStr(p.country || dial), source: "personal.country_dial" };
          }
          return { action: "fill", value: validStr(dial), source: "personal.dial_code" };
        }
        if (inputType === "tel" || hasKeyword(matchText, ["phone", "mobile", "telephone", "contact number", "whatsapp"])) {
          const phoneVal = field.hasDialCodeSibling ? stripDialCode(p.phone) : p.phone;
          return { action: "fill", value: validStr(phoneVal), source: "personal.phone" };
        }
        if (hasKeyword(matchText, ["date of birth", "birth date", "birthdate", "dob", "birthday"])) {
          return { action: "fill", value: validStr(formatDateForInput(p.date_of_birth, inputType)), source: "personal.date_of_birth" };
        }
        if (hasKeyword(matchText, ["linkedin"])) {
          return { action: "fill", value: validStr(p.linkedin_url), source: "personal.linkedin_url" };
        }
        if (hasKeyword(matchText, ["github"])) {
          return { action: "fill", value: validStr(p.github_url), source: "personal.github_url" };
        }
        if (hasKeyword(matchText, ["portfolio", "website", "homepage", "personal url", "orcid", "google scholar"])) {
          return { action: "fill", value: validStr(p.portfolio_url), source: "personal.portfolio_url" };
        }
        if (hasKeyword(matchText, ["nationality", "citizenship"]) && !hasKeyword(matchText, ["authorized", "authorised", "eligible"])) {
          return { action: "fill", value: validStr(p.nationality), source: "personal.nationality" };
        }
      }

      // Address / Residence (exclude job/office/birth/host locations and Yes/No checks)
      const isNonResidentialPlace =
        /\b(birth|passport|host|receiving|job|work|office|preferred|desired|relocat\w*|target|employer|company|university|interview)\b/.test(primary) ||
        /\b(job location|work location|preferred location|office location)\b/.test(sectionNorm);
      if (!isNonResidentialPlace && !isBooleanPrompt) {
        if (hasKeyword(matchText, ["address line 2", "address 2", "apartment", "suite", "unit"])) {
          return { action: "fill", value: validStr(p.address_line2), source: "personal.address_line2" };
        }
        if (
          hasKeyword(matchText, ["address line 1", "address line one", "address 1", "street address", "mailing address", "current address", "permanent address", "home address", "residential address"]) ||
          primary === "address"
        ) {
          return { action: "fill", value: validStr(p.address_line1), source: "personal.address_line1" };
        }
        if (
          hasKeyword(matchText, ["place of residence", "current residence", "city and country", "current location", "where are you based", "current city"]) ||
          (hasKeyword(matchText, ["location"]) && !JOB_LOC_RE.test(primary))
        ) {
          const val = [validStr(p.city), validStr(p.country)].filter(Boolean).join(", ");
          return { action: "fill", value: val || null, source: "personal.city+country" };
        }
        if (hasKeyword(matchText, ["country", "country of residence", "nation"]) && !hasKeyword(matchText, ["code", "dial"])) {
          return { action: "fill", value: validStr(p.country), source: "personal.country" };
        }
        if (hasKeyword(matchText, ["city", "town"])) {
          return { action: "fill", value: validStr(p.city), source: "personal.city" };
        }
        if (hasKeyword(matchText, ["state", "province", "state province", "region"])) {
          return { action: "fill", value: validStr(p.state), source: "personal.state" };
        }
        if (hasKeyword(matchText, ["postal", "postal code", "postal pin", "zip", "zip code", "zipcode", "pin code", "pincode"])) {
          return { action: "fill", value: validStr(p.postal_code), source: "personal.postal_code" };
        }
      }

      // Education (exclude target/applying fields and Yes/No enrollment questions)
      if (!targeting && !isBooleanPrompt) {
        if (hasKeyword(matchText, ["university", "institution", "college", "school", "institute"])) {
          return { action: "fill", value: validStr(edu.institution), source: "education.institution" };
        }
        if (hasKeyword(matchText, ["major", "field of study", "specialization", "specialisation", "discipline", "concentration", "branch"]) || (inEdu && hasKeyword(matchText, ["department"]))) {
          return { action: "fill", value: validStr(edu.major), source: "education.major" };
        }
        if (hasKeyword(matchText, ["degree level", "highest degree", "education level"])) {
          return { action: "fill", value: validStr(edu.degree_level || edu.degree), source: "education.degree_level" };
        }
        if (hasKeyword(matchText, ["degree", "qualification", "degree name"]) || (inEdu && hasKeyword(matchText, ["programme", "program"]))) {
          return { action: "fill", value: validStr(edu.degree), source: "education.degree" };
        }
        if (hasKeyword(matchText, ["best possible grade", "maximum grade", "highest possible grade", "max grade", "grading scale", "grade scale", "gpa scale", "maximum cgpa", "cgpa scale"])) {
          return { action: "fill", value: gradeScaleMax(profile, edu), source: "education.gpa_scale" };
        }
        if (hasKeyword(matchText, ["worst possible grade", "lowest possible grade", "minimum passing grade"])) {
          return { action: "none", value: null, source: "grade_min" };
        }
        if (
          (hasKeyword(matchText, ["cgpa", "gpa", "cpi", "grade point average", "cumulative grade", "average grade", "current grade"]) ||
            (inEdu && hasKeyword(matchText, ["grade", "percentage"]))) &&
          !hasKeyword(matchText, ["gate"])
        ) {
          return { action: "fill", value: gradeValue(edu, field, matchText), source: "education.gpa" };
        }
        if (hasKeyword(matchText, ["graduation year", "year of graduation", "passing year", "year of passing"])) {
          return { action: "fill", value: validStr(edu.graduation_year), source: "education.graduation_year" };
        }
      }

      // Scoped dates & split Month/Year pickers (Education vs Experience — ambiguous combined contexts do not guess)
      const isMonthPart = hasKeyword(matchText, ["month", "start month", "end month", "from month", "to month", "graduation month"]);
      const isYearPart = !isMonthPart && hasKeyword(matchText, ["year", "start year", "end year", "from year", "to year"]);
      const formatSplitDate = (rawDate) => {
        if (!isMonthPart && !isYearPart) return formatDateForInput(rawDate, inputType);
        const parts = extractDateParts(rawDate);
        if (isYearPart) return parts.year;
        return field.kind === "select" || field.kind === "aria_combobox" ? (parts.monthName || parts.month) : parts.month;
      };

      if (hasKeyword(matchText, ["expected graduation", "graduation date", "graduation month"]) || (inEdu && !inExp && hasKeyword(matchText, ["end date", "completion date", "end month", "end year", "to month", "to year"]))) {
        return { action: "fill", value: validStr(formatSplitDate(edu.end_date)), source: "education.end_date" };
      }
      if (inEdu && !inExp && hasKeyword(matchText, ["start date", "from date", "start month", "start year", "from month", "from year"])) {
        return { action: "fill", value: validStr(formatSplitDate(edu.start_date)), source: "education.start_date" };
      }
      if (inExp && !inEdu && hasKeyword(matchText, ["start date", "from date", "start month", "start year", "from month", "from year"])) {
        return { action: "fill", value: validStr(formatSplitDate(exp.start_date)), source: "experience.start_date" };
      }
      if (inExp && !inEdu && hasKeyword(matchText, ["end date", "to date", "end month", "end year", "to month", "to year"])) {
        return { action: "fill", value: validStr(formatSplitDate(exp.end_date)), source: "experience.end_date" };
      }

      // Standardized test scores
      if (hasKeyword(matchText, ["gate", "gre", "gmat", "toefl", "ielts", "standardized test", "standardised test", "standardized exam", "standardised exam", "exam rank", "test score", "exam score", "entrance exam"])) {
        const s0 = (profile.test_scores || [])[0];
        if (s0) {
          const parts = [s0.exam, s0.score ? `Score ${s0.score}` : "", s0.rank ? `Rank ${s0.rank}` : ""].filter(Boolean);
          return { action: "fill", value: parts.join(" — ") || null, source: "test_scores[0]" };
        }
      }

      // Experience & Skills (single-line only; block employer-relation/previous-employee questions)
      if (!targeting && !employerRelationQ && !yesNoQ) {
        if (hasKeyword(matchText, ["current employer", "current company", "company name", "employer", "organization", "organisation"])) {
          return { action: "fill", value: validStr(exp.company), source: "experience.company" };
        }
        if (hasKeyword(matchText, ["job title", "current title", "current role", "current position"])) {
          return { action: "fill", value: validStr(exp.role), source: "experience.role" };
        }
      }
      if (wordCount <= 6 && (hasKeyword(matchText, ["technical skills", "programming languages", "tech stack"]) || matchText === "skills")) {
        const list = Array.isArray(profile.skills) ? profile.skills : [];
        return { action: "fill", value: list.length ? list.join(", ") : null, source: "skills" };
      }
      if (wordCount <= 8 && hasKeyword(matchText, ["years of experience", "total experience"])) {
        return { action: "fill", value: validStr(pref.years_of_experience), source: "preferences.years_of_experience" };
      }
    }

    // Structured Preferences
    if (hasKeyword(matchText, ["research interest", "research interests", "research area", "research areas", "area of interest", "areas of interest", "topics of interest"])) {
      const val = validStr(pref.research_interests);
      if (val) return { action: isTextarea ? "suggest" : "fill", value: val, source: "preferences.research_interests" };
    }
    if (hasKeyword(matchText, ["supervisor", "advisor", "mentor", "faculty"])) {
      const val = validStr(pref.supervisor_or_advisor);
      if (val) return { action: isTextarea ? "suggest" : "fill", value: val, source: "preferences.supervisor_or_advisor" };
    }
    if (hasKeyword(matchText, ["availability", "preferred start", "available from", "internship dates", "earliest start"])) {
      return { action: "fill", value: validStr(pref.availability_window), source: "preferences.availability_window" };
    }
    if (hasKeyword(matchText, ["notice period", "days notice"])) {
      return { action: "fill", value: validStr(wa.notice_period), source: "work_authorization.notice_period" };
    }
    if (hasKeyword(matchText, ["salary expectation", "expected salary", "expected ctc", "desired salary", "expected compensation", "expected stipend"])) {
      const val = validStr(wa.salary_expectation);
      return val
        ? { action: "suggest", value: val, source: "work_authorization.salary_expectation" }
        : { action: "none", value: null, source: "" };
    }

    // Jurisdiction-aware Work Authorization & Visa Sponsorship
    // 1) Named country with mapping -> fill; 2) Named unmapped or ambiguous -> manual; 3) Unspecified country -> suggest home/default if present
    const isSponsorshipQ = hasKeyword(matchText, ["sponsorship", "visa sponsorship", "require sponsorship", "need sponsorship", "sponsor"]);
    const isWorkAuthQ = hasKeyword(matchText, ["work authorization", "work authorisation", "authorized to work", "authorised to work", "eligible to work", "legally authorized", "legally authorised", "right to work"]);
    if (isSponsorshipQ || isWorkAuthQ) {
      const jurisdiction = inspectWorkAuthContext(field, ctx);
      if (jurisdiction.status === "ambiguous") {
        return { action: "none", value: null, source: "work_auth_manual" };
      }
      if (jurisdiction.status === "country") {
        const countryCode = jurisdiction.countryCode;
        const countryEntry = wa.by_country && wa.by_country[countryCode];
        const resolved = resolveWorkAuthAnswer(countryEntry, isSponsorshipQ, isWorkAuthQ, yesNoQ);
        if (resolved) {
          return { action: "fill", value: resolved.value, source: `work_authorization.by_country.${countryCode}.${resolved.key}` };
        }
        return { action: "none", value: null, source: "work_auth_manual" };
      }

      // Unspecified country -> suggest using home-country by_country entry or explicit default/legacy fields (never auto-fill)
      const homeIso = toIsoCountryCode(p.country) || toIsoCountryCode(p.country_code);
      const homeEntry = homeIso && wa.by_country ? wa.by_country[homeIso] : null;
      const homeResolved = resolveWorkAuthAnswer(homeEntry, isSponsorshipQ, isWorkAuthQ, yesNoQ);
      if (homeResolved) {
        return {
          action: "suggest",
          value: homeResolved.value,
          source: `work_authorization.suggest.${homeIso}.${homeResolved.key}`,
          reason: `Based on profile country: ${homeIso}`
        };
      }
      const defaultResolved = resolveWorkAuthAnswer(wa, isSponsorshipQ, isWorkAuthQ, yesNoQ);
      if (defaultResolved) {
        return {
          action: "suggest",
          value: defaultResolved.value,
          source: `work_authorization.suggest.default.${defaultResolved.key}`,
          reason: "Based on default profile work authorization (no country named)"
        };
      }
      return { action: "none", value: null, source: "work_auth_manual" };
    }

    return { action: "none", value: null, source: "" };
  }

  function matchField(field, profile, ctx = {}) {
    const decision = matchStructured(field, profile, ctx);
    if (decision.action === "skip" || (decision.action !== "none" && decision.value !== null)) {
      return decision;
    }
    if (
      decision.source === "school_guard" ||
      decision.source === "grade_min" ||
      decision.source === "work_auth_manual"
    ) {
      return { action: "none", value: null, source: "" };
    }

    // Tier 2: Host+path scoped Q&A cache
    // Same-scope short single-line input (<= 120 chars) may auto-fill; cross-scope, legacy, textarea, richtext, or long answers only suggest.
    const qaLabel = field.label || field.ariaLabel || field.placeholder || "";
    const normLabel = normalizeText(qaLabel);
    const rawCache = profile.custom_qa_cache;
    if (normLabel && field.kind !== "checkbox" && !isProtectedQaKey(normLabel) && rawCache && typeof rawCache === "object") {
      const qaCache = sanitizeQaCache(rawCache);
      const currentScope = ctx.pageScope || (ctx.pageUrl ? computeScopeKey(ctx.pageUrl) : "");
      const autoFillSafe = Boolean(currentScope) && isScopeKeyAutoFillSafe(currentScope);

      if (autoFillSafe && Object.prototype.hasOwnProperty.call(qaCache, currentScope)) {
        const sameBucket = qaCache[currentScope];
        if (sameBucket && Object.prototype.hasOwnProperty.call(sameBucket, normLabel)) {
          const cachedVal = validStr(sameBucket[normLabel]?.answer);
          if (cachedVal) {
            if (field.tag !== "textarea" && field.kind !== "richtext" && cachedVal.length <= 120) {
              return { action: "fill", value: cachedVal, source: "custom_qa_cache" };
            }
            return { action: "suggest", value: cachedVal, source: "custom_qa_cache" };
          }
        }
      }

      // Ambiguous same-scope entry (when auto-fill is unsafe) must only suggest, never fill
      if (!autoFillSafe && currentScope && Object.prototype.hasOwnProperty.call(qaCache, currentScope)) {
        const ambigVal = validStr(qaCache[currentScope]?.[normLabel]?.answer);
        if (ambigVal) {
          return { action: "suggest", value: ambigVal, source: "custom_qa_cache:ambiguous_scope" };
        }
      }

      // Cross-scope or reserved __legacy__ hits are ALWAYS suggestion-only
      let bestOther = null;
      let bestIsLegacy = true;
      let bestTs = -1;
      for (const [scopeKey, bucket] of Object.entries(qaCache)) {
        if (scopeKey === currentScope || !bucket || !Object.prototype.hasOwnProperty.call(bucket, normLabel)) continue;
        const entry = bucket[normLabel];
        const ans = validStr(entry?.answer);
        if (!ans) continue;
        const isLeg = scopeKey === LEGACY_QA_SCOPE;
        const ts = Number(entry?.savedAt) || 0;
        if (!bestOther || (bestIsLegacy && !isLeg) || (bestIsLegacy === isLeg && ts > bestTs)) {
          bestOther = ans;
          bestIsLegacy = isLeg;
          bestTs = ts;
        }
      }
      if (bestOther) {
        return {
          action: "suggest",
          value: bestOther,
          source: bestIsLegacy ? "custom_qa_cache:legacy" : "custom_qa_cache:cross_scope"
        };
      }
    }

    return { action: "none", value: null, source: "" };
  }

  function expandSynonyms(target) {
    const out = new Set([target]);
    for (const group of SYNONYM_GROUPS) {
      if (group.includes(target)) {
        group.forEach((item) => out.add(item));
      }
    }
    return Array.from(out);
  }

  function chooseBestOption(options, desired) {
    const target = normalizeText(desired);
    if (!target || !Array.isArray(options) || !options.length) return null;

    const candidates = expandSynonyms(target);
    const dLevel = degreeLevel(target);
    const dCountry = countryCanon(target);
    const targetTokens = new Set(target.split(" ").filter(Boolean));
    let best = null;
    let bestScore = 0;

    for (const opt of options) {
      const lbl = normalizeText(opt.label);
      const val = normalizeText(opt.value);
      if (!lbl && !val) continue;
      if (["select", "choose", "please select", "select an option", "select one", "none"].includes(lbl)) continue;

      if (candidates.includes(lbl) || (val && candidates.includes(val))) {
        return opt;
      }

      let score = 0;
      if (dLevel && (degreeLevel(lbl) === dLevel || degreeLevel(val) === dLevel)) {
        score = Math.max(score, 88);
      }
      if (dCountry && (countryCanon(lbl) === dCountry || countryCanon(val) === dCountry)) {
        score = Math.max(score, 92);
      }

      for (const cand of candidates) {
        if (cand === "no" || cand === "yes") {
          if (new RegExp(`^${cand}\\b`).test(lbl) && !/^no (preference|answer|response)/.test(lbl)) {
            score = Math.max(score, 95);
          }
          continue;
        }
        if (cand.length < 3) continue;
        const candRe = new RegExp(`\\b${escapeRe(cand)}\\b`);
        if (candRe.test(lbl)) {
          score = Math.max(score, 85 + Math.min(cand.length, 15));
        } else if (lbl.length >= 3 && new RegExp(`\\b${escapeRe(lbl)}\\b`).test(cand)) {
          score = Math.max(score, 80 + Math.min(lbl.length, 15));
        }
      }

      if (score === 0 && targetTokens.size > 0) {
        const lblTokens = lbl.split(" ").filter(Boolean);
        const lblSet = new Set(lblTokens);
        let overlap = 0;
        targetTokens.forEach((t) => { if (lblSet.has(t)) overlap += 1; });
        const union = new Set([...targetTokens, ...lblSet]).size;
        const jaccard = union > 0 ? overlap / union : 0;
        if (jaccard >= 0.4) {
          score = Math.round(jaccard * 75);
        }
      }

      if (score > bestScore) {
        bestScore = score;
        best = opt;
      }
    }

    return bestScore >= 30 ? best : null;
  }

  const api = {
    QUESTION_HINT_RE,
    PROSE_QUESTION_RE,
    isExcludedControl,
    formatDateForInput,
    extractDateParts,
    extractDialCode,
    stripDialCode,
    degreeLevel,
    countryCanon,
    extractCountryCodes,
    detectWorkAuthJurisdiction,
    matchFileField,
    matchField,
    chooseBestOption,
    isRoutineConsentLabel
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFMatcher = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
