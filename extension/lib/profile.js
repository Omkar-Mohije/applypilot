(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFProfile) return;

  const ALLOWED_DOC_KEYS = ["resume_primary", "resume_secondary", "cover_letter", "transcript"];

  const SENSITIVE_FIELD_RE = /\b(password|passcode|pin|otp|one[- ]?time|verification\s+code|2fa|mfa|security\s+code|cvv|cvc|csc|card\s+number|credit\s+card|debit\s+card|expir(?:y|ation)\s+date|iban|swift|routing\s+number|account\s+number|ifsc|upi|ssn|social\s+security|sin\b|tin\b|tax\s+id|pan\s+number|pan\s+card|aadhaa?r|passport|national\s+id|driver'?s?\s+licen[cs]e|mynumber|rrn)\b/i;

  const CONSENT_FIELD_RE = /\b(i\s+agree|i\s+accept|i\s+consent|i\s+confirm|i\s+certify|i\s+declare|terms\s+(?:and|&)\s+conditions|privacy\s+policy|gdpr|data\s+processing|declaration|acknowledge|signature|sign\s+here)\b/i;

  const PROTECTED_LEARN_RE = /\b(first\s+name|last\s+name|full\s+name|given\s+name|family\s+name|surname|your\s+name|applicant\s+name|^name$|e-?mail|phone|mobile|telephone|date\s+of\s+birth|dob|birth\s*date|address|street|city|postal|zip|country|nationality|citizenship|university|institution|college|school|employer|company|salary|compensation)\b/i;

  const OTHER_PERSON_SECTION_RE = /\b(referee|referees|reference|references|recommender|recommenders|recommendation|emergency\s+contact|next\s+of\s+kin|guardian|parent|spouse|co[- ]?applicant|nominator)\b/i;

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

  function isSensitiveFieldText(text) {
    const t = String(text || "");
    return SENSITIVE_FIELD_RE.test(t) || CONSENT_FIELD_RE.test(t);
  }

  function isProtectedQaKey(key) {
    const norm = normalizeText(key);
    if (!norm || norm.length < 3 || norm.length > 160) return true;
    return (
      SENSITIVE_FIELD_RE.test(norm) ||
      CONSENT_FIELD_RE.test(norm) ||
      PROTECTED_LEARN_RE.test(norm) ||
      OTHER_PERSON_SECTION_RE.test(norm)
    );
  }

  function sanitizeQaCache(cache) {
    const cleaned = {};
    if (!isPlainObject(cache)) return cleaned;
    for (const [k, v] of Object.entries(cache)) {
      const norm = normalizeText(k);
      if (isProtectedQaKey(norm)) continue;
      const val = cleanStr(v);
      if (!val || SENSITIVE_FIELD_RE.test(val)) continue;
      cleaned[norm] = val;
    }
    return cleaned;
  }

  function validateAndNormalizeProfile(raw) {
    const warnings = [];
    if (!isPlainObject(raw)) {
      throw new Error("Profile JSON must be an object.");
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
      address_line1: cleanStr(personalRaw.address_line1),
      address_line2: cleanStr(personalRaw.address_line2),
      city: cleanStr(personalRaw.city),
      state: cleanStr(personalRaw.state),
      postal_code: cleanStr(personalRaw.postal_code),
      country: cleanStr(personalRaw.country),
      country_code: cleanStr(personalRaw.country_code),
      nationality: cleanStr(personalRaw.nationality),
      linkedin_url: cleanStr(personalRaw.linkedin_url),
      github_url: cleanStr(personalRaw.github_url),
      portfolio_url: cleanStr(personalRaw.portfolio_url || personalRaw.website_url)
    };

    const education = [];
    if (Array.isArray(raw.education)) {
      raw.education.forEach((e) => {
        if (!isPlainObject(e)) return;
        let gpa = cleanStr(e.gpa);
        let gpaScale = cleanStr(e.gpa_scale);
        if (!gpa && e.cgpa_or_score) {
          const scoreStr = cleanStr(e.cgpa_or_score);
          const m = scoreStr.match(/^(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?/);
          if (m) {
            gpa = m[1];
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
          gpa_scale: gpaScale
        });
      });
    } else if (raw.education !== undefined) {
      warnings.push("education must be an array; ignored invalid value");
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

    const workAuthRaw = isPlainObject(raw.work_authorization) ? raw.work_authorization : {};
    const work_authorization = {
      authorized_to_work: typeof workAuthRaw.authorized_to_work === "boolean" ? workAuthRaw.authorized_to_work : null,
      requires_sponsorship: typeof workAuthRaw.requires_sponsorship === "boolean" ? workAuthRaw.requires_sponsorship : null,
      notice_period: cleanStr(workAuthRaw.notice_period),
      salary_expectation: cleanStr(workAuthRaw.salary_expectation)
    };

    const prefRaw = isPlainObject(raw.preferences)
      ? raw.preferences
      : isPlainObject(raw.standard_answers)
        ? raw.standard_answers
        : {};

    const preferences = {
      availability_window: cleanStr(prefRaw.availability_window),
      research_interests: cleanStr(prefRaw.research_interests),
      supervisor_or_advisor: cleanStr(prefRaw.supervisor_or_advisor)
    };

    const profile = {
      personal,
      education,
      experience,
      test_scores: testScores,
      skills,
      work_authorization,
      preferences,
      custom_qa_cache: sanitizeQaCache(raw.custom_qa_cache)
    };

    return { profile, warnings };
  }

  const api = {
    ALLOWED_DOC_KEYS,
    SENSITIVE_FIELD_RE,
    CONSENT_FIELD_RE,
    PROTECTED_LEARN_RE,
    OTHER_PERSON_SECTION_RE,
    normalizeText,
    isSensitiveFieldText,
    isProtectedQaKey,
    sanitizeQaCache,
    validateAndNormalizeProfile
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFProfile = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
