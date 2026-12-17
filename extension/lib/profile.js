(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFProfile) return;

  const ALLOWED_DOC_KEYS = ["resume_primary", "resume_secondary", "cover_letter", "transcript"];
  const DOC_DEFAULT_LABELS = {
    resume_primary: "Primary Resume / CV",
    resume_secondary: "Secondary Resume / CV",
    cover_letter: "Cover / Motivation Letter",
    transcript: "Transcript"
  };

  const SENSITIVE_FIELD_RE = /\b(password|passwd|passcode|pin|otp|one[- ]?time|verification\s+code|2fa|mfa|security\s+code|captcha|cvv|cvc|csc|card\s+number|credit\s+card|debit\s+card|expir(?:y|ation)\s+date|iban|swift|routing\s+number|account\s+number|ifsc|upi|atm\s+pin|ssn|social\s+security|sin\b|tin\b|tax\s+id|pan\s+number|pan\s+card|aadhaa?r|passport|national\s+id|government\s+id|driver'?s?\s+licen[cs]e|mynumber|rrn)\b/i;

  const CONSENT_FIELD_RE = /\b(i\s+agree|i\s+accept|i\s+consent|i\s+confirm|i\s+certify|i\s+declare|terms\s+(?:and|&)\s+conditions|privacy\s+policy|gdpr|data\s+processing|declaration|acknowledge|signature|sign\s+here)\b/i;

  const DEMOGRAPHIC_RE = /\b(gender|sex|race|ethnic|ethnicity|veteran|disability|disabled|religion|caste|sexual\s+orientation|marital\s+status|pronouns?)\b/i;

  const SCHOOL_LEVEL_RE = /\b(10th|12th|tenth|twelfth|ssc|hsc|secondary|senior\s+secondary|higher\s+secondary|high\s+school|matriculation|matric|class\s+x|class\s+xii|class\s+10|class\s+12|diploma|intermediate)\b/i;

  const PROTECTED_LEARN_RE = /\b(first\s+name|last\s+name|full\s+name|given\s+name|family\s+name|surname|your\s+name|applicant\s+name|^name$|e-?mail|phone|mobile|telephone|whatsapp|contact\s+number|date\s+of\s+birth|dob|birth\s*date|address|street|city|postal|zip|zipcode|zip\s*code|pincode|pin\s*code|country|nationality|citizenship|linkedin|github|university|institution|college|school|employer|company|salary|compensation)\b/i;

  const OTHER_PERSON_SECTION_RE = /\b(referee|referees|reference|references|recommender|recommenders|recommendation|emergency\s+contact|next\s+of\s+kin|guardian|parent|father|mother|spouse|co[- ]?applicant|nominator)\b/i;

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
      DEMOGRAPHIC_RE.test(norm) ||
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
      if (!val || val.length > 4000 || SENSITIVE_FIELD_RE.test(val)) continue;
      cleaned[norm] = val;
    }
    return cleaned;
  }

  function parseBoolOrNull(v) {
    if (typeof v === "boolean") return v;
    const norm = normalizeText(String(v ?? ""));
    if (["true", "yes", "y"].includes(norm)) return true;
    if (["false", "no", "n"].includes(norm)) return false;
    return null;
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

    const work_authorization = {
      authorized_to_work: parseBoolOrNull(
        workAuthRaw.authorized_to_work !== undefined ? workAuthRaw.authorized_to_work : stdRaw.authorized_to_work
      ),
      requires_sponsorship: parseBoolOrNull(
        workAuthRaw.requires_sponsorship !== undefined ? workAuthRaw.requires_sponsorship : stdRaw.requires_sponsorship
      ),
      work_authorization: cleanStr(workAuthRaw.work_authorization || stdRaw.work_authorization),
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
      resume_primary: cleanStr(labelsRaw.resume_primary) || DOC_DEFAULT_LABELS.resume_primary,
      resume_secondary: cleanStr(labelsRaw.resume_secondary || labelsRaw.resume_alt) || DOC_DEFAULT_LABELS.resume_secondary,
      cover_letter: cleanStr(labelsRaw.cover_letter) || DOC_DEFAULT_LABELS.cover_letter,
      transcript: cleanStr(labelsRaw.transcript) || DOC_DEFAULT_LABELS.transcript
    };

    const profile = {
      personal,
      education,
      experience,
      test_scores: testScores,
      skills,
      work_authorization,
      preferences,
      demographics,
      document_labels,
      custom_qa_cache: sanitizeQaCache(raw.custom_qa_cache)
    };

    return { profile, warnings };
  }

  const api = {
    ALLOWED_DOC_KEYS,
    DOC_DEFAULT_LABELS,
    SENSITIVE_FIELD_RE,
    CONSENT_FIELD_RE,
    DEMOGRAPHIC_RE,
    SCHOOL_LEVEL_RE,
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
