import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const Profile = require("../extension/lib/profile.js");
const Permissions = require("../extension/lib/permissions.js");
const Matcher = require("../extension/lib/matcher.js");

const examplePath = fileURLToPath(new URL("../extension/bundled/profile.example.json", import.meta.url));
const exampleRaw = JSON.parse(fs.readFileSync(examplePath, "utf8"));

const { profile } = Profile.validateAndNormalizeProfile({
  ...exampleRaw,
  custom_qa_cache: {
    "why do you want this internship": "I admire Company X's compiler team.",
    "how did you hear about us": "University career portal",
    "email": "poisoned@evil.example",
    "mobile number": "555-000-0000",
    "passport number": "REDACTED-TEST-VALUE",
    "gender": "Prefer not to say",
    "i agree to terms": "yes",
    "are you legally authorized to work in the united states": "Yes",
    "will you require visa sponsorship": "No",
    "have you ever been convicted of a felony": "No",
    "referee email": "prof@example.edu"
  }
});

test("profile validation strips sensitive, identity, consent, demographic, legal, and work-auth keys", () => {
  const blockedKeys = [
    "email",
    "mobile number",
    "passport number",
    "gender",
    "i agree to terms",
    "are you legally authorized to work in the united states",
    "will you require visa sponsorship",
    "have you ever been convicted of a felony",
    "referee email"
  ];
  const leg = profile.custom_qa_cache[Profile.LEGACY_QA_SCOPE] || {};
  for (const k of blockedKeys) {
    assert.equal(profile.custom_qa_cache[k], undefined, `Expected '${k}' to be stripped`);
    assert.equal(leg[k], undefined, `Expected legacy '${k}' to be stripped`);
  }
  assert.equal(leg["how did you hear about us"].answer, "University career portal");

  // Adversarial casing and wording variations
  const sanitized = Profile.sanitizeQaCache({
    "PORTFOLIO URL": "https://evil.test",
    "UPI PIN": "1234",
    "Work Authorization Status": "H1B",
    "I HEREBY CERTIFY that all answers are accurate": "Yes",
    "Emergency Contact Phone": "999",
    "Preferred Start Date / Availability": "June 2027"
  });
  assert.deepEqual(Object.keys(sanitized[Profile.LEGACY_QA_SCOPE] || {}), ["preferred start date availability"]);
});

test("profile validation preserves legacy schemas and surfaces helpful warnings", () => {
  const { profile: bad, warnings: badWarnings } = Profile.validateAndNormalizeProfile({
    personal: { first_name: "Ada" },
    education: "not-an-array",
    experience: null,
    unknown_legacy_section: { foo: 1 }
  });
  assert.deepEqual(bad.education, []);
  assert.deepEqual(bad.experience, []);
  assert.ok(badWarnings.some((w) => /unrecognized/i.test(w)));
  assert.ok(badWarnings.some((w) => /education/i.test(w)));

  const { profile: compat, warnings: compatWarnings } = Profile.validateAndNormalizeProfile({
    personal: { full_name: "Ada Lovelace", address_line_1: "10 Downing St" },
    education: [{ institution: "Oxford", degree: "M.S. CS", cgpa_or_score: "9.2 / 10", percentage: "92%" }],
    skills: { languages: ["Python", "C++"], tools: ["Docker"] },
    standard_answers: {
      supervisor_or_advisor: "Prof. Babbage",
      years_of_experience: "2",
      requires_sponsorship: true,
      authorized_to_work: false,
      work_authorization: "Student visa"
    },
    demographics: { gender: "Female" },
    document_labels: { resume_alt: "Technical CV" }
  });
  assert.equal(compat.personal.address_line1, "10 Downing St");
  assert.equal(compat.education[0].gpa, "9.2");
  assert.equal(compat.education[0].gpa_scale, "10");
  assert.deepEqual(compat.skills, ["Python", "C++", "Docker"]);
  assert.equal(compat.preferences.supervisor_or_advisor, "Prof. Babbage");
  assert.equal(compat.preferences.years_of_experience, "2");
  assert.equal(compat.work_authorization.requires_sponsorship, true);
  assert.equal(compat.work_authorization.authorized_to_work, false);
  assert.equal(compat.demographics.gender, "Female");
  assert.equal(compat.document_labels.resume_secondary, "Technical CV");
  assert.ok(compatWarnings.some((w) => /legacy unscoped work_authorization/i.test(w)));
});

test("Indian PIN-code classification fills postal codes and skips credential PINs", () => {
  const indiaProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, postal_code: "411001" }
  }).profile;

  const pinCode = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "PIN Code" }, indiaProf);
  assert.equal(pinCode.action, "fill");
  assert.equal(pinCode.value, "411001");

  const postalPin = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Postal PIN" }, indiaProf);
  assert.equal(postalPin.action, "fill");
  assert.equal(postalPin.value, "411001");

  const pincode = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Pincode", name: "pincode" }, indiaProf);
  assert.equal(pincode.action, "fill");
  assert.equal(pincode.value, "411001");

  const upiPin = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "UPI PIN", name: "upi_pin" }, indiaProf);
  assert.equal(upiPin.action, "skip");

  const atmPin = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "ATM PIN" }, indiaProf);
  assert.equal(atmPin.action, "skip");

  const otpPin = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "One-time PIN" }, indiaProf);
  assert.equal(otpPin.action, "skip");

  const barePin = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Enter PIN" }, indiaProf);
  assert.equal(barePin.action, "skip");

  const pwPin = Matcher.matchField({ kind: "text", tag: "input", type: "password", label: "PIN Code" }, indiaProf);
  assert.equal(pwPin.action, "skip");
});

test("country-specific work authorization handles Indian, international, missing, contradictory, and legacy profiles", () => {
  const multiProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, country: "India", nationality: "Indian" },
    work_authorization: {
      by_country: {
        IN: { authorized_to_work: true, requires_sponsorship: false },
        US: { authorized_to_work: false, requires_sponsorship: true },
        de: { authorized_to_work: false, requires_sponsorship: true }
      }
    }
  }).profile;

  // Indian application
  const inAuth = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you legally authorized to work in India?"
  }, multiProf);
  assert.equal(inAuth.action, "fill");
  assert.equal(inAuth.value, "Yes");

  const inSpon = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Will you require visa sponsorship to work in India?"
  }, multiProf);
  assert.equal(inSpon.action, "fill");
  assert.equal(inSpon.value, "No");

  // International applications
  const usAuth = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you legally authorized to work in the United States?"
  }, multiProf);
  assert.equal(usAuth.action, "fill");
  assert.equal(usAuth.value, "No");

  const deSpon = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Do you require visa sponsorship?",
    sectionHeading: "Munich, Germany — Engineering Intern"
  }, multiProf);
  assert.equal(deSpon.action, "fill");
  assert.equal(deSpon.value, "Yes");

  // Unconfigured country (UK) -> manual
  const ukAuth = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Do you have the right to work in the United Kingdom?"
  }, multiProf);
  assert.equal(ukAuth.action, "none");

  // Missing / unclear country -> suggest using home-country answer when available (never auto-fill)
  const unclearAuth = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you legally authorized to work?"
  }, multiProf);
  assert.equal(unclearAuth.action, "suggest");
  assert.equal(unclearAuth.value, "Yes");
  assert.equal(unclearAuth.reason, "Based on profile country: IN");

  const unclearSpon = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Will you require sponsorship?"
  }, multiProf);
  assert.equal(unclearSpon.action, "suggest");
  assert.equal(unclearSpon.value, "No");
  assert.equal(unclearSpon.reason, "Based on profile country: IN");

  // Generic question when profile has neither home-country match nor default -> manual (none)
  const noHomeProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, country: "France", country_code: "FR" },
    work_authorization: { by_country: { IN: { authorized_to_work: true, requires_sponsorship: false } } }
  }).profile;
  assert.equal(
    Matcher.matchField({ kind: "radio_group", tag: "input", type: "radio", label: "Are you authorized to work?" }, noHomeProf).action,
    "none"
  );

  // Lowercase "us" or "in" in ordinary prose must NOT trigger US or IN jurisdiction (falls back to suggest at most)
  const prosePronoun = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you legally authorized to work with us in this role?"
  }, multiProf);
  assert.equal(prosePronoun.action, "suggest");
  assert.equal(prosePronoun.value, "Yes");

  // Contradictory jurisdiction between section and field -> manual
  const contradictory = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you legally authorized to work in India?",
    sectionHeading: "Position Location: United States"
  }, multiProf);
  assert.equal(contradictory.action, "none");

  // Multi-country ambiguous phrasing -> manual (never auto-filled or suggested)
  const multiQ = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you authorized to work in the US or India?"
  }, multiProf);
  assert.equal(multiQ.action, "none");

  const usOrCanada = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you legally authorized to work in the US or Canada?"
  }, multiProf);
  assert.equal(usOrCanada.action, "none");

  // Legacy unscoped profile must NOT auto-fill international questions, and only suggests on generic prompts
  const legacyProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    work_authorization: { authorized_to_work: true, requires_sponsorship: false }
  }).profile;
  assert.equal(legacyProf.work_authorization.authorized_to_work, true);
  assert.equal(
    Matcher.matchField({
      kind: "radio_group", tag: "input", type: "radio",
      label: "Are you legally authorized to work in Germany?"
    }, legacyProf).action,
    "none"
  );
  const legacyGeneric = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you legally authorized to work?"
  }, legacyProf);
  assert.equal(legacyGeneric.action, "suggest");
  assert.equal(legacyGeneric.value, "Yes");
  assert.match(legacyGeneric.reason, /default profile work authorization/i);
});

test("ATS permission helpers enforce least privilege", () => {
  assert.equal(
    Permissions.getAtsOriginPatternForFrameUrl("https://boards.greenhouse.io/embed/job_app", "https://company.example"),
    "https://boards.greenhouse.io/*"
  );
  assert.equal(
    Permissions.getAtsOriginPatternForFrameUrl("https://tracker.ads.example/pixel", "https://company.example"),
    null
  );
  assert.equal(
    Permissions.getAtsOriginPatternForFrameUrl("http://boards.greenhouse.io/insecure", "https://company.example"),
    null
  );
});

test("Tier 1 autocomplete tokens win and billing/sensitive tokens are excluded", () => {
  const fn = Matcher.matchField({ kind: "text", tag: "input", type: "text", autocomplete: "section-x given-name", label: "Unusual Label" }, profile);
  assert.equal(fn.action, "fill");
  assert.equal(fn.value, "Jane");

  const billing = Matcher.matchField({ kind: "text", tag: "input", type: "text", autocomplete: "billing postal-code", label: "ZIP" }, profile);
  assert.equal(billing.action, "skip");

  const otp = Matcher.matchField({ kind: "text", tag: "input", type: "text", autocomplete: "one-time-code", label: "Code" }, profile);
  assert.equal(otp.action, "skip");

  const pw = Matcher.matchField({ kind: "text", tag: "input", type: "password", label: "Password" }, profile);
  assert.equal(pw.action, "skip");
});

test("search bars are skipped without skipping research fields", () => {
  const searchBox = Matcher.matchField({ kind: "text", tag: "input", type: "search", label: "Search by city or location" }, profile);
  assert.equal(searchBox.action, "skip");

  const textSearch = Matcher.matchField({ kind: "text", tag: "input", type: "text", placeholder: "Search jobs by location", label: "" }, profile);
  assert.equal(textSearch.action, "skip");

  const research = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Research Interests" }, profile);
  assert.equal(research.action, "fill");
});

test("referee and emergency contact sections are never filled, via sectionHeading or ancestorHints", () => {
  const refEmail = Matcher.matchField({
    kind: "text", tag: "input", type: "email",
    label: "Email Address", sectionHeading: "Application > Academic Referees"
  }, profile);
  assert.equal(refEmail.action, "skip");

  const refAncestor = Matcher.matchField({
    kind: "text", tag: "input", type: "email",
    label: "Email Address", ancestorHints: "referee-1-contact"
  }, profile);
  assert.equal(refAncestor.action, "skip");

  const refCustom = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "How did you hear about us", sectionHeading: "Recommender 1"
  }, profile);
  assert.equal(refCustom.action, "skip");
});

test("demographics are skipped unless explicitly provided in profile", () => {
  const g1 = Matcher.matchField({ kind: "select", tag: "select", type: "select", label: "Gender" }, profile);
  assert.equal(g1.action, "skip");

  const withDemo = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    demographics: { gender: "Female" }
  }).profile;
  const g2 = Matcher.matchField({ kind: "select", tag: "select", type: "select", label: "Gender" }, withDemo);
  assert.equal(g2.action, "fill");
  assert.equal(g2.value, "Female");
});

test("single-line question labels match while prose prompts, employer-relation, and false positives are blocked", () => {
  const emailQ = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "What is your email?" }, profile);
  assert.equal(emailQ.action, "fill");
  assert.equal(emailQ.value, "jane.doe@example.edu");

  const stateWhy = Matcher.matchField({
    kind: "textarea", tag: "textarea", type: "textarea", name: "state",
    label: "State why you're interested in this role", helper: "Include city or state context"
  }, profile);
  assert.equal(stateWhy.action, "none");

  const stateWhySingle = Matcher.matchField({
    kind: "text", tag: "input", type: "text", name: "state",
    label: "State why you're interested"
  }, profile);
  assert.equal(stateWhySingle.action, "none");

  const prevEmployer = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Have you previously worked for this company?"
  }, profile);
  assert.equal(prevEmployer.action, "none");

  const targetProgram = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "Which program are you applying to?"
  }, profile);
  assert.equal(targetProgram.action, "none");

  const tenthGrade = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "10th Grade Percentage"
  }, profile);
  assert.equal(tenthGrade.action, "none");
});

test("CGPA adaptive formatting and degree selection handle multi-degree profiles", () => {
  const { profile: scoreProf } = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    education: [
      { institution: "IIT Delhi", degree: "M.Tech in AI", status: "In Progress", cgpa_or_score: "9.2 / 10" },
      { institution: "NIT Trichy", degree: "B.Tech in CS", status: "Completed", cgpa_or_score: "8.7 / 10" }
    ]
  });
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "CGPA" }, scoreProf).value, "9.2 / 10");
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "number", label: "CGPA" }, scoreProf).value, "9.2");
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "text", maxLength: 4, label: "CGPA" }, scoreProf).value, "9.2");
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Maximum CGPA scale" }, scoreProf).value, "10");
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "B.Tech University" }, scoreProf).value, "NIT Trichy");
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "M.Tech University" }, scoreProf).value, "IIT Delhi");
});

test("textareas return suggest (never auto-fill) and all checkboxes are skipped", () => {
  const essay = Matcher.matchField({
    kind: "textarea", tag: "textarea", type: "textarea",
    label: "Why do you want this internship?"
  }, profile);
  assert.equal(essay.action, "suggest");
  assert.equal(essay.value, "I admire Company X's compiler team.");

  const consent = Matcher.matchField({
    kind: "checkbox", tag: "input", type: "checkbox",
    label: "I agree to the Terms and Conditions and Privacy Policy"
  }, profile);
  assert.equal(consent.action, "skip");

  const optIn = Matcher.matchField({
    kind: "checkbox", tag: "input", type: "checkbox",
    label: "Send me updates"
  }, profile);
  assert.equal(optIn.action, "skip");
});

test("file field matching respects accept attribute and referee sections", () => {
  assert.equal(Matcher.matchFileField({ label: "Resume/CV", accept: ".pdf,.docx" }, "primary"), "resume_primary");
  assert.equal(Matcher.matchFileField({ label: "Resume/CV" }, "secondary"), "resume_secondary");
  assert.equal(Matcher.matchFileField({ label: "Upload your transcript" }, "primary"), "transcript");
  assert.equal(Matcher.matchFileField({ label: "Letter of intent" }, "primary"), "cover_letter");
  assert.equal(Matcher.matchFileField({ label: "Resume", accept: "image/*" }, "primary"), null);
  assert.equal(Matcher.matchFileField({ label: "Resume" }, "primary", { sectionHeading: "Referees" }), null);
});

test("date formatting handles common formats and rejects invalid dates on native inputs", () => {
  assert.equal(Matcher.formatDateForInput("05/2027", "date"), "2027-05-01");
  assert.equal(Matcher.formatDateForInput("05/2027", "month"), "2027-05");
  assert.equal(Matcher.formatDateForInput("15/04/2001", "date"), "2001-04-15");
  assert.equal(Matcher.formatDateForInput("May 2027", "month"), "2027-05");
  assert.equal(Matcher.formatDateForInput("TBD", "date"), "");
  assert.deepEqual(Matcher.extractDateParts("05/2027"), { month: "05", monthName: "May", year: "2027" });
  assert.deepEqual(Matcher.extractDateParts("15/04/2001"), { month: "04", monthName: "April", year: "2001" });
});

test("boolean prompt guard, education-scoped grade, phone dial split, and truncated PDF checks", () => {
  // Binary Yes/No radio asking about university enrollment must NOT fill university name
  const enrolledRadio = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you currently enrolled in a university?",
    options: ["Yes", "No"]
  }, profile);
  assert.equal(enrolledRadio.action, "none");

  // Concise field label with trailing question mark still matches personal email
  const emailPrompt = Matcher.matchField({ kind: "text", tag: "input", type: "email", label: "Email?" }, profile);
  assert.equal(emailPrompt.action, "fill");

  // Bare 'grade' in non-education section must not fill CGPA
  const payGrade = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Pay Grade" }, profile);
  assert.equal(payGrade.action, "none");
  const eduGrade = Matcher.matchField({
    kind: "text", tag: "input", type: "text", label: "Grade", sectionHeading: "Education 1"
  }, profile);
  assert.equal(eduGrade.action, "fill");

  // Phone dial code helpers & match
  assert.equal(Matcher.extractDialCode("+91 98765 43210"), "+91");
  assert.equal(Matcher.stripDialCode("+91 98765 43210"), "98765 43210");
  const dialRes = Matcher.matchField({
    kind: "text", tag: "input", type: "text", autocomplete: "tel-country-code", label: "Country Code"
  }, profile);
  assert.equal(dialRes.action, "fill");
  assert.equal(dialRes.value, "+1");

  // CAPTCHA fields rejected & truncated PDF rejected
  const captchaRes = Matcher.matchField({ kind: "textarea", tag: "textarea", name: "g-recaptcha-response", label: "" }, profile);
  assert.equal(captchaRes.action, "skip");
  assert.equal(Profile.isValidPdfBytes(Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n")), false);
  assert.equal(Profile.isValidPdfBytes(Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n")), true);
});

test("expected salary is strictly suggestion-only across number, text, and textarea inputs", () => {
  const salProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    work_authorization: {
      ...exampleRaw.work_authorization,
      salary_expectation: "120000"
    }
  }).profile;

  const numRes = Matcher.matchField({ kind: "text", tag: "input", type: "number", label: "Expected Salary" }, salProf);
  assert.equal(numRes.action, "suggest");
  assert.equal(numRes.value, "120000");

  const txtRes = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Salary expectation" }, salProf);
  assert.equal(txtRes.action, "suggest");
  assert.equal(txtRes.value, "120000");

  const taRes = Matcher.matchField({ kind: "textarea", tag: "textarea", type: "textarea", label: "Desired salary" }, salProf);
  assert.equal(taRes.action, "suggest");
  assert.equal(taRes.value, "120000");

  const emptySalProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    work_authorization: { ...exampleRaw.work_authorization, salary_expectation: "" }
  }).profile;
  const emptyRes = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Expected Salary" }, emptySalProf);
  assert.equal(emptyRes.action, "none");
  assert.equal(emptyRes.value, null);
});

test("custom Q&A cache scopes to host+first-path, suggests cross-scope/textarea/legacy, and migrates idempotently", () => {
  assert.equal(Profile.computeScopeKey("https://boards.greenhouse.io/Anthropic/jobs/5183"), "boards.greenhouse.io|anthropic");
  assert.equal(Profile.computeScopeKey("https://jobs.acme.com/"), "jobs.acme.com|");

  // Legacy flat entries migrate under __legacy__, never overwriting newer scoped entries
  const mixedRaw = {
    ...exampleRaw,
    custom_qa_cache: {
      "how did you hear about us": "Legacy Global Answer",
      "boards.greenhouse.io|anthropic": {
        "how did you hear about us": { answer: "Greenhouse AI Newsletter", savedAt: 2000 },
        "favorite project": { answer: "x".repeat(130), savedAt: 2000 }
      }
    }
  };
  const pass1 = Profile.validateAndNormalizeProfile(mixedRaw).profile;
  const pass2 = Profile.validateAndNormalizeProfile(pass1).profile;
  assert.deepEqual(pass1.custom_qa_cache, pass2.custom_qa_cache);
  assert.equal(pass1.custom_qa_cache["boards.greenhouse.io|anthropic"]["how did you hear about us"].answer, "Greenhouse AI Newsletter");
  assert.equal(pass1.custom_qa_cache[Profile.LEGACY_QA_SCOPE]["how did you hear about us"].answer, "Legacy Global Answer");

  // Same-scope short single-line input fills
  const sameScope = Matcher.matchField(
    { kind: "text", tag: "input", type: "text", label: "How did you hear about us?" },
    pass1,
    { pageUrl: "https://boards.greenhouse.io/anthropic/jobs/9999" }
  );
  assert.equal(sameScope.action, "fill");
  assert.equal(sameScope.value, "Greenhouse AI Newsletter");

  // Same-scope textarea only suggests
  const sameScopeTa = Matcher.matchField(
    { kind: "textarea", tag: "textarea", type: "textarea", label: "How did you hear about us?" },
    pass1,
    { pageUrl: "https://boards.greenhouse.io/anthropic/jobs/9999" }
  );
  assert.equal(sameScopeTa.action, "suggest");

  // Same-scope answer > 120 chars only suggests
  const sameScopeLong = Matcher.matchField(
    { kind: "text", tag: "input", type: "text", label: "Favorite project" },
    pass1,
    { pageUrl: "https://boards.greenhouse.io/anthropic/jobs/9999" }
  );
  assert.equal(sameScopeLong.action, "suggest");

  // Cross-scope (different host OR different first path segment) only suggests
  const diffHost = Matcher.matchField(
    { kind: "text", tag: "input", type: "text", label: "How did you hear about us?" },
    pass1,
    { pageUrl: "https://jobs.lever.co/openai/123" }
  );
  assert.equal(diffHost.action, "suggest");
  assert.equal(diffHost.value, "Greenhouse AI Newsletter");

  const diffPath = Matcher.matchField(
    { kind: "text", tag: "input", type: "text", label: "How did you hear about us?" },
    pass1,
    { pageUrl: "https://boards.greenhouse.io/stripe/jobs/123" }
  );
  assert.equal(diffPath.action, "suggest");

  // Legacy-only entry always suggests even when no scoped entry exists
  const legacyOnlyProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    custom_qa_cache: { "campus referral source": "Alumni mixer" }
  }).profile;
  const legacyHit = Matcher.matchField(
    { kind: "text", tag: "input", type: "text", label: "Campus referral source" },
    legacyOnlyProf,
    { pageUrl: "https://boards.greenhouse.io/stripe/jobs/123" }
  );
  assert.equal(legacyHit.action, "suggest");
  assert.equal(legacyHit.value, "Alumni mixer");
});

test("profile schema_version handles legacy migration, current untouched, future warning without downgrade, and template round-trip", () => {
  assert.equal(Profile.CURRENT_SCHEMA_VERSION, 2);
  assert.equal(exampleRaw.schema_version, 2);

  // 1. Legacy v1/missing version migrates old keys and stamps schema_version = 2
  const { profile: migrated, warnings: migWarns } = Profile.validateAndNormalizeProfile({
    schema_version: 1,
    personal: { full_name: "Ada", email: "ada@example.edu", address_line_1: "10 Downing" },
    education: [{ institution: "Oxford", degree: "MSc", cgpa_or_score: "9.5 / 10" }]
  });
  assert.equal(migrated.schema_version, 2);
  assert.equal(migrated.personal.address_line1, "10 Downing");
  assert.equal(migrated.education[0].gpa, "9.5");
  assert.ok(migWarns.some((w) => /migrated profile schema_version 1 to v2/i.test(w)));

  // 2. Current version passes cleanly with no schema warnings
  const { profile: current, warnings: curWarns } = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    schema_version: 2
  });
  assert.equal(current.schema_version, 2);
  assert.equal(curWarns.some((w) => /schema_version/i.test(w)), false);

  // 3. Future version warns clearly and is NOT silently downgraded
  const { profile: future, warnings: futWarns } = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    schema_version: 99
  });
  assert.equal(future.schema_version, 99);
  assert.ok(futWarns.some((w) => /newer than supported/i.test(w)));

  // 4. Bundled template round-trips cleanly
  const roundTrip = Profile.validateAndNormalizeProfile(JSON.parse(JSON.stringify(exampleRaw)));
  assert.equal(roundTrip.profile.schema_version, 2);
  assert.equal(roundTrip.warnings.some((w) => /schema_version/i.test(w)), false);
  assert.deepEqual(roundTrip.profile, Profile.validateAndNormalizeProfile(roundTrip.profile).profile);
});

test("computeScopeKey isolates embed URLs by identifying query param and ignores tokens/job IDs", () => {
  const ghAcme1 = Profile.computeScopeKey("https://boards.greenhouse.io/embed/job_app?for=Acme&gh_jid=111&token=abc");
  const ghAcme2 = Profile.computeScopeKey("https://boards.greenhouse.io/embed/job_app?for=acme&gh_jid=222&token=xyz");
  const ghOther = Profile.computeScopeKey("https://boards.greenhouse.io/embed/job_app?for=OtherCo&gh_jid=111&token=abc");
  const ghNoFor = Profile.computeScopeKey("https://boards.greenhouse.io/embed/job_app?gh_jid=999&token=secret");

  assert.equal(ghAcme1, "boards.greenhouse.io|embed:acme");
  assert.equal(ghAcme1, ghAcme2, "Same company with different gh_jid/token must share scope");
  assert.notEqual(ghAcme1, ghOther, "Different for= companies must have distinct scopes");
  assert.equal(ghOther, "boards.greenhouse.io|embed:otherco");
  assert.equal(ghNoFor, "boards.greenhouse.io|embed", "Tokens and job IDs must never enter scope key");
  assert.equal(Profile.isValidScopeKey(ghAcme1), true);
  assert.equal(Profile.isValidScopeKey("boards.greenhouse.io|embed:acme:extra"), false);

  // Also works on job-boards.greenhouse.io subdomain and other table entries
  assert.equal(
    Profile.computeScopeKey("https://job-boards.greenhouse.io/embed/job_app?for=Stripe&token=t1"),
    "job-boards.greenhouse.io|embed:stripe"
  );
  assert.equal(
    Profile.computeScopeKey("https://jobs.ashbyhq.com/embed?organization=Linear&jobId=42"),
    "jobs.ashbyhq.com|embed:linear"
  );
  assert.equal(
    Profile.computeScopeKey("https://jobs.lever.co/embed?company=Figma&token=abc"),
    "jobs.lever.co|embed:figma"
  );

  // Embed scopes survive sanitizeQaCache and isolate learned answers in matchField
  const embedProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    custom_qa_cache: {
      "boards.greenhouse.io|embed:acme": {
        "how did you hear about us": { answer: "Acme Meetup", savedAt: 1000 }
      }
    }
  }).profile;
  const acmeHit = Matcher.matchField(
    { kind: "text", tag: "input", type: "text", label: "How did you hear about us?" },
    embedProf,
    { pageUrl: "https://boards.greenhouse.io/embed/job_app?for=acme&gh_jid=999" }
  );
  assert.equal(acmeHit.action, "fill");
  assert.equal(acmeHit.value, "Acme Meetup");

  const otherHit = Matcher.matchField(
    { kind: "text", tag: "input", type: "text", label: "How did you hear about us?" },
    embedProf,
    { pageUrl: "https://boards.greenhouse.io/embed/job_app?for=otherco&gh_jid=999" }
  );
  assert.equal(otherHit.action, "suggest", "Learned answer from for=acme must not auto-fill for=otherco");
});

test("profile validation warns when personal.country and personal.country_code disagree", () => {
  const agree = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, country: "India", country_code: "IN" }
  });
  assert.equal(agree.warnings.some((w) => /country_code/i.test(w)), false);

  const disagree = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, country: "India", country_code: "US" }
  });
  assert.ok(
    disagree.warnings.some((w) => /personal\.country.*IN.*disagrees.*US/i.test(w)),
    `Expected disagreement warning, got: ${JSON.stringify(disagree.warnings)}`
  );

  const onlyCountry = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, country: "Germany", country_code: "" }
  });
  assert.equal(onlyCountry.warnings.some((w) => /country_code/i.test(w)), false);

  const onlyCode = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    personal: { ...exampleRaw.personal, country: "", country_code: "CH" }
  });
  assert.equal(onlyCode.warnings.some((w) => /country_code/i.test(w)), false);
});

test("fail-safe ATS scoping: domain parity, shared/ambiguous paths suggest-only, confirmed tenants auto-fill", () => {
  // 1. KNOWN_ATS_DOMAINS in profile.js stays 1:1 with permissions.js ATS_DOMAINS
  assert.deepEqual(
    [...Profile.KNOWN_ATS_DOMAINS].sort(),
    [...Permissions.ATS_DOMAINS].sort(),
    "profile.js KNOWN_ATS_DOMAINS must match permissions.js ATS_DOMAINS"
  );

  // 2. Confirmed tenant-specific formats auto-fill on same scope
  const confirmedCases = [
    ["https://boards.greenhouse.io/acme/jobs/1", "https://boards.greenhouse.io/acme/jobs/2"],
    ["https://boards.greenhouse.io/embed/job_app?for=acme&gh_jid=1", "https://boards.greenhouse.io/embed/job_app?for=acme&gh_jid=2"],
    ["https://jobs.lever.co/openai/111", "https://jobs.lever.co/openai/222"],
    ["https://jobs.ashbyhq.com/linear/aaa", "https://jobs.ashbyhq.com/linear/bbb"],
    ["https://acme.wd5.myworkdayjobs.com/en-US/careers/job/1", "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/2"],
    ["https://wd1.myworkdaysite.com/recruiting/acme/SAB", "https://wd1.myworkdaysite.com/recruiting/acme/External"],
    ["https://join.com/companies/acme/123", "https://join.com/companies/acme/456"],
    ["https://jobs.dayforcehcm.com/CandidatePortal/en-US/acme/CANDIDATEPORTAL/jobs/1", "https://jobs.dayforcehcm.com/CandidatePortal/en-US/acme/CANDIDATEPORTAL/jobs/2"],
    ["https://career4.successfactors.com/career?company=ACME&career_job_req_id=1", "https://career4.successfactors.com/career?company=ACME&career_job_req_id=2"],
    ["https://career2.successfactors.eu/career?company=BETA", "https://career2.successfactors.eu/career?company=BETA&lang=en_US"],
    ["https://acme.bamboohr.com/careers/12", "https://acme.bamboohr.com/careers/34"],
    ["https://careers-acme.icims.com/jobs/1", "https://careers-acme.icims.com/jobs/2"],
    ["https://company.example/careers/role-1", "https://company.example/careers/role-2"]
  ];

  for (const [url1, url2] of confirmedCases) {
    const scope1 = Profile.computeScopeKey(url1);
    const scope2 = Profile.computeScopeKey(url2);
    assert.equal(scope1, scope2, `Expected matching scope for ${url1} and ${url2}`);
    assert.equal(Profile.isScopeKeyAutoFillSafe(scope1), true, `Expected auto-fill safe scope for ${url1} (${scope1})`);
    const prof = Profile.validateAndNormalizeProfile({
      ...exampleRaw,
      custom_qa_cache: { [scope1]: { "how did you hear about us": { answer: "Employee", savedAt: 1000 } } }
    }).profile;
    const hit = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "How did you hear about us?" }, prof, { pageUrl: url2 });
    assert.equal(hit.action, "fill", `Expected fill for confirmed tenant ${url2}`);
  }

  // 3. Different employers on multi-segment/query shared-path ATS hosts NEVER auto-fill each other
  const isolatedPairs = [
    ["https://wd1.myworkdaysite.com/recruiting/acme/SAB", "https://wd1.myworkdaysite.com/recruiting/otherco/SAB"],
    ["https://join.com/companies/acme/1", "https://join.com/companies/otherco/2"],
    ["https://jobs.dayforcehcm.com/CandidatePortal/en-US/acme/CANDIDATEPORTAL/jobs/1", "https://jobs.dayforcehcm.com/CandidatePortal/en-US/otherco/CANDIDATEPORTAL/jobs/2"],
    ["https://career4.successfactors.com/career?company=ACME", "https://career4.successfactors.com/career?company=OTHER"],
    ["https://boards.greenhouse.io/embed/job_app?for=acme", "https://boards.greenhouse.io/embed/job_app?for=other"]
  ];

  for (const [urlA, urlB] of isolatedPairs) {
    const scopeA = Profile.computeScopeKey(urlA);
    const prof = Profile.validateAndNormalizeProfile({
      ...exampleRaw,
      custom_qa_cache: { [scopeA]: { "how did you hear about us": { answer: "Company A only", savedAt: 1000 } } }
    }).profile;
    const hitB = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "How did you hear about us?" }, prof, { pageUrl: urlB });
    assert.equal(hitB.action, "suggest", `Different employer ${urlB} must never auto-fill answer from ${urlA}`);
  }

  // 4. Shared / unknown / identifier-missing ATS scopes (including already-stored entries) are strictly suggest-only
  const ambiguousUrls = [
    "https://boards.greenhouse.io/embed/job_app?gh_jid=111",
    "https://jobs.lever.co/embed?token=xyz",
    "https://jobs.ashbyhq.com/embed?jobId=42",
    "https://recruiting.paylocity.com/Recruiting/Jobs/Details/12345",
    "https://recruiting.paylocity.com/Recruiting/Jobs/Details/67890",
    "https://join.com/jobs/12345",
    "https://jobs.dayforcehcm.com/CandidatePortal/en-US",
    "https://wd1.myworkdaysite.com/recruiting",
    "https://career4.successfactors.com/career?career_job_req_id=999",
    "https://www.comeet.com/jobs/acme/12.345/role/67.890",
    "https://tenant.phenompeople.com/en/glob/jobs"
  ];

  for (const url of ambiguousUrls) {
    const scope = Profile.computeScopeKey(url);
    assert.equal(Profile.isScopeKeyAutoFillSafe(scope), false, `Expected suggest-only for ambiguous/unknown ${url} (${scope})`);
    const storedProf = Profile.validateAndNormalizeProfile({
      ...exampleRaw,
      custom_qa_cache: { [scope]: { "how did you hear about us": { answer: "Stored Ambiguous Answer", savedAt: 1000 } } }
    }).profile;
    const hit = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "How did you hear about us?" }, storedProf, { pageUrl: url });
    assert.equal(hit.action, "suggest", `Already-stored ambiguous scope ${scope} must only suggest, never fill`);
    assert.equal(hit.value, "Stored Ambiguous Answer");
  }
});

test("Taleo Business Edition (tbe.taleo.net / <pod>.tbe.taleo.net) scopes by org= and blocks shared/missing-org auto-fill", () => {
  // 1. Two different org= values on tbe.taleo.net and <pod>.tbe.taleo.net must NOT share scope or auto-fill each other
  const tbePairs = [
    [
      "http://tbe.taleo.net/NA8/ats/careers/requisition.jsp?org=LANGUAGEMATE&cws=1&rid=22",
      "http://tbe.taleo.net/NA8/ats/careers/requisition.jsp?org=ANSYS&cws=1&rid=22"
    ],
    [
      "https://chm.tbe.taleo.net/chm01/ats/careers/requisition.jsp?org=ACME&cws=1&rid=10",
      "https://chm.tbe.taleo.net/chm01/ats/careers/requisition.jsp?org=OTHERCO&cws=2&rid=10"
    ]
  ];
  for (const [urlA, urlB] of tbePairs) {
    const scopeA = Profile.computeScopeKey(urlA);
    const scopeB = Profile.computeScopeKey(urlB);
    assert.notEqual(scopeA, scopeB, `Different org= on Taleo TBE must have distinct scopes: ${urlA} vs ${urlB}`);
    const prof = Profile.validateAndNormalizeProfile({
      ...exampleRaw,
      custom_qa_cache: { [scopeA]: { "how did you hear about us": { answer: "Org A Board", savedAt: 1000 } } }
    }).profile;
    const hitB = Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "How did you hear about us?" }, prof, { pageUrl: urlB });
    assert.equal(hitB.action, "suggest", `Org B (${urlB}) must NEVER auto-fill answer learned for Org A (${urlA})`);
  }

  // 2. Same org= with different cws=/rid= shares scope and auto-fills (never includes cws or rid in scopeKey)
  const lm1 = Profile.computeScopeKey("http://tbe.taleo.net/NA8/ats/careers/requisition.jsp?org=LANGUAGEMATE&cws=1&rid=22");
  const lm2 = Profile.computeScopeKey("http://tbe.taleo.net/NA8/ats/careers/requisition.jsp?org=languagemate&cws=4&rid=99");
  assert.equal(lm1, lm2);
  assert.equal(Profile.isScopeKeyAutoFillSafe(lm1), true);
  assert.equal(/\b(?:cws|rid|22|99)\b/i.test(lm1), false, "cws/rid must never enter Taleo TBE scopeKey");

  // 3. Missing org= on TBE host is suggest-only
  const noOrgUrl = "http://tbe.taleo.net/NA8/ats/careers/requisition.jsp?cws=1&rid=22";
  const noOrgScope = Profile.computeScopeKey(noOrgUrl);
  assert.equal(Profile.isScopeKeyAutoFillSafe(noOrgScope), false, `Missing org= must be suggest-only (${noOrgScope})`);
  const noOrgProf = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    custom_qa_cache: { [noOrgScope]: { "how did you hear about us": { answer: "Old Shared", savedAt: 1000 } } }
  }).profile;
  assert.equal(
    Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "How did you hear about us?" }, noOrgProf, { pageUrl: noOrgUrl }).action,
    "suggest"
  );

  // 4. Already-stored entries under old shared TBE scopes (e.g. tbe.taleo.net|na8, chm.tbe.taleo.net|chm01) are suggest-only
  for (const oldShared of ["tbe.taleo.net|na8", "chm.tbe.taleo.net|chm01"]) {
    assert.equal(Profile.isScopeKeyAutoFillSafe(oldShared), false, `Old shared TBE scope ${oldShared} must be suggest-only`);
  }

  // 5. Shared product/portal subdomains on iCIMS/BambooHR/Eightfold/etc. are suggest-only
  for (const sharedUrl of [
    "https://portal.icims.com/jobs/123",
    "https://connect.icims.com/jobs/123",
    "https://careers.eightfold.ai/careers",
    "https://jobs.workable.com/view/123",
    "https://login.taleo.net/careersection/1",
    "https://jobs.personio.de/job/123"
  ]) {
    const s = Profile.computeScopeKey(sharedUrl);
    assert.equal(Profile.isScopeKeyAutoFillSafe(s), false, `Shared product host ${sharedUrl} (${s}) must be suggest-only`);
  }
});

test("routine consent checkbox classifier ticks only privacy/terms/accuracy and blocks declarations, opt-ins, and bundled labels", () => {
  const allowed = [
    "I acknowledge the Privacy Policy",
    "I acknowledge Acme's Privacy Policy",
    "I agree to the data processing notice (GDPR)",
    "I consent to the processing of my personal data for this application",
    "I accept the Terms and Conditions",
    "I agree to the Terms of Use",
    "I agree to the terms",
    "I certify that the information I provided is true and accurate.",
    "I acknowledge the Privacy Policy. I certify that the information I provided is true and accurate."
  ];
  for (const label of allowed) {
    const on = Matcher.matchField({ kind: "checkbox", tag: "input", type: "checkbox", label }, profile, { tickConsents: true });
    assert.equal(on.action, "fill", `Expected fill for routine consent: ${label}`);
    assert.equal(on.value, true);
    assert.equal(on.source, "routine_consent");

    const off = Matcher.matchField({ kind: "checkbox", tag: "input", type: "checkbox", label }, profile, { tickConsents: false });
    assert.equal(off.action, "skip", `Expected skip when tickConsents=false: ${label}`);
  }

  const blocked = [
    // Prompt K: unknown bundled clauses & negation that blocklist-only matching previously ticked
    "I agree to the Terms of Use and authorize a background investigation",
    "I agree to the terms of service and authorize you to contact my current employer",
    "I accept the privacy policy and agree to my data being shared with partner companies",
    "I agree to the privacy policy and to receive communications about other jobs",
    "I agree to the privacy policy and consent to AI-assisted evaluation of my application",
    "I consent to the processing of my personal data to be considered for other roles",
    "I consent to my personal data being retained for 2 years for future vacancies",
    "I consent to the collection of biometric data under our privacy policy",
    "I agree to the terms and conditions of the service bond",
    "The details above are true and I am at least 18 years old",
    "I do not agree to the processing of my personal data",
    // Truncated labels must stay manual
    "I agree to the Privacy Policy...",
    "I accept the Terms and Conditions\u2026",
    // Marketing / newsletter / talent community
    "I agree to receive marketing emails",
    "Subscribe to our newsletter",
    "Join our talent community for future opportunities",
    "Send me updates",
    "Opt-in to job alerts via SMS",
    // Background / credit / drug checks
    "I authorize a background check",
    "I consent to a credit check and consumer report",
    "I agree to a pre-employment drug test",
    // Arbitration / waivers / NDAs
    "I agree to binding arbitration",
    "I waive my right to a jury trial",
    "I accept the release of liability waiver",
    "I agree to the non-disclosure agreement (NDA)",
    // Factual declarations
    "I confirm I have no criminal convictions or felony record",
    "I am not bound by a non-compete agreement",
    "I have no relatives working at this company",
    "I have not previously worked for this employer",
    "I confirm I am legally authorized to work without visa sponsorship",
    "I confirm no conflict of interest",
    // Demographics
    "I agree to the EEO gender and ethnicity disclosure",
    // Unclassified / vague
    "I acknowledge the above",
    "Confirm",
    // Bundled allowed + blocked MUST stay manual
    "I accept the Privacy Policy and agree to receive marketing emails",
    "I agree to the Terms and Conditions and authorize a background check",
    "I certify the information provided is accurate and I have no criminal record",
    "I accept the Terms and Conditions and agree to binding arbitration"
  ];
  for (const label of blocked) {
    const res = Matcher.matchField({ kind: "checkbox", tag: "input", type: "checkbox", label }, profile, { tickConsents: true });
    assert.equal(res.action, "skip", `Expected skip for blocked/bundled checkbox: ${label}`);
  }

  // Extra prose in helper text or ariaLabel must NOT be hidden from the fail-closed check
  assert.equal(
    Matcher.matchField(
      {
        kind: "checkbox",
        tag: "input",
        type: "checkbox",
        label: "I agree to the Privacy Policy",
        helper: "By checking this box we may also retain your details for future roles."
      },
      profile,
      { tickConsents: true }
    ).action,
    "skip"
  );
  assert.equal(
    Matcher.matchField(
      {
        kind: "checkbox",
        tag: "input",
        type: "checkbox",
        label: "I agree to the Privacy Policy",
        ariaLabel: "I agree to the Privacy Policy and consent to AI-assisted evaluation"
      },
      profile,
      { tickConsents: true }
    ).action,
    "skip"
  );
  // Benign helper text ("Required") still allows routine consent
  assert.equal(
    Matcher.matchField(
      {
        kind: "checkbox",
        tag: "input",
        type: "checkbox",
        label: "I agree to the Privacy Policy",
        helper: "Required"
      },
      profile,
      { tickConsents: true }
    ).action,
    "fill"
  );
});
