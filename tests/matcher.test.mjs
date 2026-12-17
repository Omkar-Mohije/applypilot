import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const Profile = require("../extension/lib/profile.js");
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
    "i agree to terms": "yes"
  }
});

test("profile validation strips sensitive, identity, consent, and demographic keys and handles malformed arrays", () => {
  assert.equal(profile.custom_qa_cache["email"], undefined);
  assert.equal(profile.custom_qa_cache["mobile number"], undefined);
  assert.equal(profile.custom_qa_cache["passport number"], undefined);
  assert.equal(profile.custom_qa_cache["gender"], undefined);
  assert.equal(profile.custom_qa_cache["i agree to terms"], undefined);
  assert.equal(profile.custom_qa_cache["how did you hear about us"], "University career portal");

  const { profile: bad, warnings } = Profile.validateAndNormalizeProfile({
    personal: { first_name: "Ada" },
    education: "not-an-array",
    experience: null
  });
  assert.deepEqual(bad.education, []);
  assert.deepEqual(bad.experience, []);
  assert.ok(warnings.length >= 1);

  const { profile: compat } = Profile.validateAndNormalizeProfile({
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
  assert.equal(compat.demographics.gender, "Female");
  assert.equal(compat.document_labels.resume_secondary, "Technical CV");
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

test("single-line question labels still match while prose prompts and false positives are blocked", () => {
  const emailQ = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "What is your email?"
  }, profile);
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

  const mentionSkills = Matcher.matchField({
    kind: "textarea", tag: "textarea", type: "textarea",
    label: "Mention relevant skills and project outcomes"
  }, profile);
  assert.equal(mentionSkills.action, "none");

  const jobLoc = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "Preferred job location"
  }, profile);
  assert.equal(jobLoc.action, "none");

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

  const avgGrade = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "Average Grade"
  }, profile);
  assert.equal(avgGrade.action, "fill");
  assert.equal(avgGrade.value, "3.9");
});

test("CGPA adaptive formatting handles numeric vs raw score strings", () => {
  const { profile: scoreProf } = Profile.validateAndNormalizeProfile({
    ...exampleRaw,
    education: [{ institution: "IIT", degree: "B.Tech", cgpa_or_score: "9.2 / 10" }]
  });
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "CGPA" }, scoreProf).value, "9.2 / 10");
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "number", label: "CGPA" }, scoreProf).value, "9.2");
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "text", maxLength: 4, label: "CGPA" }, scoreProf).value, "9.2");
  assert.equal(Matcher.matchField({ kind: "text", tag: "input", type: "text", label: "Maximum CGPA scale" }, scoreProf).value, "10");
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

test("multi-block education, degree-level hints, and structured work authorization match cleanly", () => {
  const block0 = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "University", sectionHeading: "Education", blockIndex: 0
  }, profile);
  const block1 = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "University", sectionHeading: "Education", blockIndex: 1
  }, profile);
  const byLevel = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "Bachelor's degree university"
  }, profile);
  assert.equal(block0.value, "Example Institute of Technology");
  assert.equal(block1.value, "State University");
  assert.equal(byLevel.value, "State University");

  const sponsor = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Will you now or in the future require visa sponsorship?"
  }, profile);
  assert.equal(sponsor.value, "No");

  const auth = Matcher.matchField({
    kind: "radio_group", tag: "input", type: "radio",
    label: "Are you legally authorized to work?"
  }, profile);
  assert.equal(auth.value, "Yes");
});

test("chooseBestOption handles Yes/No prefixes, degree levels, country aliases, and avoids collisions", () => {
  const sponsorOpts = [
    { value: "1", label: "Yes, I will require sponsorship" },
    { value: "0", label: "No, I will not require sponsorship" },
    { value: "np", label: "No preference" }
  ];
  assert.equal(Matcher.chooseBestOption(sponsorOpts, "No")?.value, "0");
  assert.equal(Matcher.chooseBestOption(sponsorOpts, "Yes")?.value, "1");

  const genderOpts = [{ value: "f", label: "Female" }, { value: "m", label: "Male" }];
  assert.equal(Matcher.chooseBestOption(genderOpts, "Male")?.value, "m");

  const countryOpts = [
    { value: "US", label: "United States of America" },
    { value: "IN", label: "IN" },
    { value: "A", label: "A" }
  ];
  assert.equal(Matcher.chooseBestOption(countryOpts, "US")?.value, "US");
  assert.equal(Matcher.chooseBestOption(countryOpts, "India")?.value, "IN");
  assert.equal(Matcher.chooseBestOption(countryOpts, "Australia"), null);

  const degOpts = [{ value: "bs", label: "Bachelor's" }, { value: "ms", label: "Master's" }];
  assert.equal(Matcher.chooseBestOption(degOpts, "M.Tech in Computer Science")?.value, "ms");
  assert.equal(Matcher.chooseBestOption(degOpts, "B.Tech")?.value, "bs");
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
});
