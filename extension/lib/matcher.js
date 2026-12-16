(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFMatcher) return;

  const ProfileLib = typeof require === "function" ? require("./profile.js") : root.IAFProfile;
  const { normalizeText, SENSITIVE_FIELD_RE, CONSENT_FIELD_RE, OTHER_PERSON_SECTION_RE } = ProfileLib;

  const EXCLUDED_INPUT_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "password", "search"]);
  const EXCLUDED_AUTOCOMPLETE_RE = /\b(current-password|new-password|one-time-code|cc-name|cc-given-name|cc-additional-name|cc-family-name|cc-number|cc-exp|cc-exp-month|cc-exp-year|cc-csc|cc-type|billing)\b/i;
  const PROSE_QUESTION_RE = /\b(why|describe|explain|tell us|motivation|statement|summary|cover|about yourself|how did you|what makes)\b/i;

  const MONTHS = {
    jan: "01", january: "01", feb: "02", february: "02", mar: "03", march: "03",
    apr: "04", april: "04", may: "05", jun: "06", june: "06", jul: "07", july: "07",
    aug: "08", august: "08", sep: "09", sept: "09", september: "09",
    oct: "10", october: "10", nov: "11", november: "11", dec: "12", december: "12"
  };

  const SYNONYM_GROUPS = [
    ["yes", "y", "true", "i am", "i do", "authorized", "authorised"],
    ["no", "n", "false", "i am not", "i do not"],
    ["india", "in", "ind"],
    ["united states", "united states of america", "us", "usa"],
    ["united kingdom", "uk", "gb", "gbr", "great britain"],
    ["germany", "de", "deu", "deutschland"],
    ["switzerland", "ch", "che"],
    ["canada", "ca", "can"],
    ["australia", "au", "aus"],
    ["singapore", "sg", "sgp"],
    ["france", "fr", "fra"],
    ["netherlands", "nl", "nld", "holland"],
    ["japan", "jp", "jpn"],
    ["masters", "master", "master s", "ms", "m s", "msc", "m sc", "mtech", "m tech", "graduate", "postgraduate"],
    ["bachelors", "bachelor", "bachelor s", "bs", "b s", "bsc", "b sc", "btech", "b tech", "be", "b e", "undergraduate"],
    ["phd", "ph d", "doctorate", "doctoral", "dphil"],
    ["associate", "associate s", "aa", "as"]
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

  function formatDateForInput(rawDate, inputType) {
    const raw = (rawDate || "").trim();
    if (!raw || raw.toUpperCase() === "TODO") return "";

    let year = "";
    let month = "";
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

  function isExcludedControl(field) {
    const type = (field.type || "text").toLowerCase();
    if (EXCLUDED_INPUT_TYPES.has(type)) return true;

    const ac = (field.autocomplete || "").toLowerCase();
    if (ac && EXCLUDED_AUTOCOMPLETE_RE.test(ac)) return true;

    if (field.role === "searchbox" || field.inSearchContainer) return true;

    const primaryText = [field.label, field.placeholder, field.name, field.id].join(" ");
    if (SENSITIVE_FIELD_RE.test(primaryText)) return true;

    const labelOrPlaceholder = [field.label, field.placeholder].join(" ");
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

  function pickEducation(profile, labelText, blockIndex) {
    const edus = Array.isArray(profile.education) ? profile.education : [];
    if (!edus.length) return {};
    if (edus.length > 1) {
      if (/\b(completed|previous|bachelor|undergrad|undergraduate)\b/i.test(labelText)) {
        return edus.find((e) => /completed/i.test(e.status || "")) || edus[1];
      }
      if (typeof blockIndex === "number" && blockIndex > 0 && edus[blockIndex]) {
        return edus[blockIndex];
      }
    }
    return edus[0];
  }

  function pickExperience(profile, blockIndex) {
    const exps = Array.isArray(profile.experience) ? profile.experience : [];
    if (!exps.length) return {};
    return exps[blockIndex] || exps[0];
  }

  function matchByAutocomplete(field, profile, sectionNorm) {
    const token = parseAutocompleteToken(field.autocomplete);
    if (!token) return null;

    const p = profile.personal || {};
    const edu = pickEducation(profile, "", field.blockIndex || 0);
    const exp = pickExperience(profile, field.blockIndex || 0);
    const inEducation = /\b(education|academic|university|degree|school)\b/.test(sectionNorm);

    switch (token) {
      case "given-name": return { value: validStr(p.first_name), source: "autocomplete:given-name" };
      case "family-name": return { value: validStr(p.last_name), source: "autocomplete:family-name" };
      case "name": return { value: validStr(p.full_name), source: "autocomplete:name" };
      case "email": return { value: validStr(p.email), source: "autocomplete:email" };
      case "tel":
      case "tel-national": return { value: validStr(p.phone), source: "autocomplete:tel" };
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

  function matchFileField(field, resumeChoice) {
    if (!acceptsPdf(field.accept)) return null;
    const labelText = normalizeText(field.label || [field.name, field.id, field.placeholder].join(" "));
    if (hasKeyword(labelText, ["transcript", "grade sheet", "marksheet", "academic record"])) return "transcript";
    if (hasKeyword(labelText, ["motivation", "cover letter", "statement of purpose", "sop"])) return "cover_letter";
    if (hasKeyword(labelText, ["cv", "resume", "curriculum vitae"])) {
      return resumeChoice === "secondary" ? "resume_secondary" : "resume_primary";
    }
    return null;
  }

  function matchField(field, profile) {
    if (isExcludedControl(field)) {
      return { action: "skip", value: null, source: "excluded" };
    }

    const rawLabel = field.label || "";
    const normLabel = normalizeText(rawLabel);
    const fallbackLabel = normalizeText([field.placeholder, field.name, field.id].join(" "));
    const matchText = normLabel || fallbackLabel;
    const sectionNorm = normalizeText(field.sectionHeading || "");

    // Guard 1: Never auto-fill consent/terms checkboxes
    if (field.kind === "checkbox" && CONSENT_FIELD_RE.test(`${rawLabel} ${field.helper || ""}`)) {
      return { action: "skip", value: null, source: "consent_guard" };
    }

    // Guard 2: Never fill another person's section (referees, recommenders, emergency contacts)
    if (OTHER_PERSON_SECTION_RE.test(`${sectionNorm} ${matchText}`)) {
      return { action: "skip", value: null, source: "other_person_guard" };
    }

    // Tier 1: HTML autocomplete tokens
    const acMatch = matchByAutocomplete(field, profile, sectionNorm);
    if (acMatch && acMatch.value !== null) {
      return { action: "fill", value: acMatch.value, source: acMatch.source };
    }

    // Tier 2: Custom Q&A cache (never auto-fills textareas, checkboxes, or long answers)
    const qaCache = profile.custom_qa_cache || {};
    if (normLabel && field.kind !== "checkbox") {
      const cachedVal = validStr(qaCache[normLabel]);
      if (cachedVal) {
        if (field.tag === "textarea" || cachedVal.length > 120) {
          return { action: "suggest", value: cachedVal, source: "custom_qa_cache" };
        }
        return { action: "fill", value: cachedVal, source: "custom_qa_cache" };
      }
    }

    // Do not run single-line heuristics on textareas or prose prompts
    const isTextarea = field.tag === "textarea";
    const isProsePrompt = PROSE_QUESTION_RE.test(rawLabel);
    if (isTextarea || (isProsePrompt && field.kind === "text")) {
      const pref = profile.preferences || {};
      if (hasKeyword(matchText, ["research interest", "research interests", "research area", "research areas", "area of interest", "areas of interest"]) && validStr(pref.research_interests)) {
        return { action: isTextarea ? "suggest" : "fill", value: validStr(pref.research_interests), source: "preferences.research_interests" };
      }
      return { action: "none", value: null, source: "" };
    }

    const p = profile.personal || {};
    const edu = pickEducation(profile, matchText, field.blockIndex || 0);
    const exp = pickExperience(profile, field.blockIndex || 0);
    const wa = profile.work_authorization || {};
    const pref = profile.preferences || {};
    const inputType = (field.type || "text").toLowerCase();

    // Personal identity
    if (hasKeyword(matchText, ["first name", "given name", "forename", "fname"])) return { action: "fill", value: validStr(p.first_name), source: "personal.first_name" };
    if (hasKeyword(matchText, ["last name", "surname", "family name", "lname"])) return { action: "fill", value: validStr(p.last_name), source: "personal.last_name" };
    if (hasKeyword(matchText, ["full name", "applicant name", "your name", "legal name"]) || matchText === "name") {
      return { action: "fill", value: validStr(p.full_name), source: "personal.full_name" };
    }
    if (inputType === "email" || hasKeyword(matchText, ["email", "e mail"])) return { action: "fill", value: validStr(p.email), source: "personal.email" };
    if (inputType === "tel" || hasKeyword(matchText, ["phone", "mobile", "telephone", "contact number"])) return { action: "fill", value: validStr(p.phone), source: "personal.phone" };
    if (hasKeyword(matchText, ["date of birth", "birth date", "birthdate", "dob"])) {
      return { action: "fill", value: validStr(formatDateForInput(p.date_of_birth, inputType)), source: "personal.date_of_birth" };
    }
    if (hasKeyword(matchText, ["linkedin"])) return { action: "fill", value: validStr(p.linkedin_url), source: "personal.linkedin_url" };
    if (hasKeyword(matchText, ["github"])) return { action: "fill", value: validStr(p.github_url), source: "personal.github_url" };
    if (hasKeyword(matchText, ["portfolio", "website", "homepage", "personal url", "orcid", "google scholar"])) {
      return { action: "fill", value: validStr(p.portfolio_url), source: "personal.portfolio_url" };
    }
    if (hasKeyword(matchText, ["nationality", "citizenship"])) return { action: "fill", value: validStr(p.nationality), source: "personal.nationality" };

    // Address / Residence (exclude job/office/birth/host locations)
    const isNonResidentialPlace = /\b(birth|passport|host|receiving|job|work|office|preferred|desired|relocat|target|employer|company|university)\b/.test(matchText);
    if (!isNonResidentialPlace) {
      if (hasKeyword(matchText, ["address line 1", "street address", "mailing address", "residential address"])) {
        return { action: "fill", value: validStr(p.address_line1), source: "personal.address_line1" };
      }
      if (hasKeyword(matchText, ["address line 2", "apartment", "suite", "unit"])) {
        return { action: "fill", value: validStr(p.address_line2), source: "personal.address_line2" };
      }
      if (hasKeyword(matchText, ["place of residence", "current residence", "city and country", "current location"])) {
        const val = [validStr(p.city), validStr(p.country)].filter(Boolean).join(", ");
        return { action: "fill", value: val || null, source: "personal.city+country" };
      }
      if (hasKeyword(matchText, ["country", "country of residence"]) && !hasKeyword(matchText, ["code", "dial"])) {
        return { action: "fill", value: validStr(p.country), source: "personal.country" };
      }
      if (hasKeyword(matchText, ["city", "town"])) return { action: "fill", value: validStr(p.city), source: "personal.city" };
      if (hasKeyword(matchText, ["state", "province", "state province"])) return { action: "fill", value: validStr(p.state), source: "personal.state" };
      if (hasKeyword(matchText, ["postal", "postal code", "zip", "zip code", "zipcode", "pin code", "pincode"])) {
        return { action: "fill", value: validStr(p.postal_code), source: "personal.postal_code" };
      }
    }

    // Education (exclude target/applying/high-school fields)
    const isTargetProgram = /\b(host|receiving|target|applying|desired|preferred|position)\b/.test(matchText);
    const isHighSchool = /\b(high school|secondary|10th|12th|class x|class xii|ssc|hsc|matric)\b/.test(matchText);

    if (!isTargetProgram && !isHighSchool) {
      if (hasKeyword(matchText, ["university", "institution", "college", "school", "institute"])) {
        return { action: "fill", value: validStr(edu.institution), source: "education.institution" };
      }
      if (hasKeyword(matchText, ["major", "field of study", "specialization", "specialisation", "discipline", "concentration"])) {
        return { action: "fill", value: validStr(edu.major), source: "education.major" };
      }
      if (hasKeyword(matchText, ["degree level", "highest degree", "education level"])) {
        return { action: "fill", value: validStr(edu.degree_level || edu.degree), source: "education.degree_level" };
      }
      if (hasKeyword(matchText, ["degree", "qualification", "degree name"])) {
        return { action: "fill", value: validStr(edu.degree), source: "education.degree" };
      }
      if (hasKeyword(matchText, ["best possible grade", "maximum grade", "highest possible grade", "max grade", "grading scale", "gpa scale"])) {
        return { action: "fill", value: validStr(edu.gpa_scale), source: "education.gpa_scale" };
      }
      if (hasKeyword(matchText, ["worst possible grade", "lowest possible grade", "minimum passing grade"])) {
        return { action: "none", value: null, source: "" };
      }
      if (hasKeyword(matchText, ["cgpa", "gpa", "grade point average", "cumulative grade", "average grade", "current grade"])) {
        return { action: "fill", value: validStr(edu.gpa), source: "education.gpa" };
      }
      if (hasKeyword(matchText, ["graduation year", "year of graduation", "passing year"])) {
        return { action: "fill", value: validStr(edu.graduation_year), source: "education.graduation_year" };
      }
    }

    // Scoped dates (Education vs Experience)
    const inEducationCtx = /\b(education|academic|degree|university|study|studies)\b/.test(`${sectionNorm} ${matchText}`);
    const inExperienceCtx = /\b(experience|employment|work|employer|company|job)\b/.test(`${sectionNorm} ${matchText}`);

    if (hasKeyword(matchText, ["expected graduation", "graduation date"]) || (inEducationCtx && hasKeyword(matchText, ["end date", "completion date"]))) {
      return { action: "fill", value: validStr(formatDateForInput(edu.end_date, inputType)), source: "education.end_date" };
    }
    if (inEducationCtx && hasKeyword(matchText, ["start date", "from date"])) {
      return { action: "fill", value: validStr(formatDateForInput(edu.start_date, inputType)), source: "education.start_date" };
    }
    if (inExperienceCtx && hasKeyword(matchText, ["start date", "from date"])) {
      return { action: "fill", value: validStr(formatDateForInput(exp.start_date, inputType)), source: "experience.start_date" };
    }
    if (inExperienceCtx && hasKeyword(matchText, ["end date", "to date"])) {
      return { action: "fill", value: validStr(formatDateForInput(exp.end_date, inputType)), source: "experience.end_date" };
    }

    // Standardized test scores
    if (hasKeyword(matchText, ["standardized test", "standardised test", "standardized exam", "test score", "exam score"])) {
      const s0 = (profile.test_scores || [])[0];
      if (s0) {
        const parts = [s0.exam, s0.score ? `Score ${s0.score}` : "", s0.rank ? `Rank ${s0.rank}` : ""].filter(Boolean);
        return { action: "fill", value: parts.join(" — ") || null, source: "test_scores[0]" };
      }
    }

    // Experience & Skills (single-line only)
    if (hasKeyword(matchText, ["current employer", "current company", "company name", "employer", "organization", "organisation"])) {
      return { action: "fill", value: validStr(exp.company), source: "experience.company" };
    }
    if (hasKeyword(matchText, ["job title", "current title", "current role", "current position"])) {
      return { action: "fill", value: validStr(exp.role), source: "experience.role" };
    }
    if (hasKeyword(matchText, ["technical skills", "programming languages", "tech stack"]) || matchText === "skills") {
      const list = Array.isArray(profile.skills) ? profile.skills : [];
      return { action: "fill", value: list.length ? list.join(", ") : null, source: "skills" };
    }

    // Structured Work Authorization, Notice Period & Preferences
    if (hasKeyword(matchText, ["sponsorship", "visa sponsorship", "require sponsorship", "need sponsorship"])) {
      if (typeof wa.requires_sponsorship === "boolean") {
        return { action: "fill", value: wa.requires_sponsorship ? "Yes" : "No", source: "work_authorization.requires_sponsorship" };
      }
    }
    if (hasKeyword(matchText, ["work authorization", "work authorisation", "authorized to work", "authorised to work", "legally authorized", "right to work"])) {
      if (typeof wa.authorized_to_work === "boolean") {
        return { action: "fill", value: wa.authorized_to_work ? "Yes" : "No", source: "work_authorization.authorized_to_work" };
      }
    }
    if (hasKeyword(matchText, ["notice period", "days notice", "earliest start"])) {
      return { action: "fill", value: validStr(wa.notice_period), source: "work_authorization.notice_period" };
    }
    if (hasKeyword(matchText, ["salary expectation", "expected salary", "desired salary", "expected compensation"])) {
      return { action: "fill", value: validStr(wa.salary_expectation), source: "work_authorization.salary_expectation" };
    }
    if (hasKeyword(matchText, ["research interest", "research interests", "research area", "research areas", "area of interest", "areas of interest"])) {
      return { action: "fill", value: validStr(pref.research_interests), source: "preferences.research_interests" };
    }
    if (hasKeyword(matchText, ["availability", "preferred start", "available from", "internship dates"])) {
      return { action: "fill", value: validStr(pref.availability_window), source: "preferences.availability_window" };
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
      for (const cand of candidates) {
        if (cand === "no" || cand === "yes") {
          if (new RegExp(`^${cand}\\b`).test(lbl)) {
            score = Math.max(score, 90);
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
        if (jaccard >= 0.5) {
          score = Math.round(jaccard * 75);
        }
      }

      if (score > bestScore) {
        bestScore = score;
        best = opt;
      }
    }

    return bestScore >= 38 ? best : null;
  }

  const api = {
    isExcludedControl,
    formatDateForInput,
    matchFileField,
    matchField,
    chooseBestOption
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFMatcher = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
