import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const Profile = require("../extension/lib/profile.js");
const Matcher = require("../extension/lib/matcher.js");

const exampleRaw = JSON.parse(
  fs.readFileSync(path.resolve("extension/bundled/profile.example.json"), "utf8")
);

const { profile } = Profile.validateAndNormalizeProfile({
  ...exampleRaw,
  custom_qa_cache: {
    "why do you want this internship": "I admire Company X's compiler team.",
    "how did you hear about us": "University career portal",
    "email": "poisoned@evil.example",
    "mobile number": "555-000-0000",
    "passport number": "REDACTED-TEST-VALUE"
  }
});

test("profile validation strips sensitive/protected keys and handles malformed arrays", () => {
  assert.equal(profile.custom_qa_cache["email"], undefined);
  assert.equal(profile.custom_qa_cache["mobile number"], undefined);
  assert.equal(profile.custom_qa_cache["passport number"], undefined);
  assert.equal(profile.custom_qa_cache["how did you hear about us"], "University career portal");

  const { profile: bad, warnings } = Profile.validateAndNormalizeProfile({
    personal: { first_name: "Ada" },
    education: "not-an-array",
    experience: null
  });
  assert.deepEqual(bad.education, []);
  assert.deepEqual(bad.experience, []);
  assert.ok(warnings.length >= 1);
});

test("Tier 1 autocomplete tokens win and billing/sensitive tokens are excluded", () => {
  const fn = Matcher.matchField({ kind: "text", tag: "input", type: "text", autocomplete: "given-name", label: "Unusual Label" }, profile);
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

test("referee and emergency contact sections are never filled, even with Q&A cache", () => {
  const refEmail = Matcher.matchField({
    kind: "text", tag: "input", type: "email",
    label: "Email Address", sectionHeading: "Academic Referees"
  }, profile);
  assert.equal(refEmail.action, "skip");

  const refCustom = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "How did you hear about us", sectionHeading: "Recommender 1"
  }, profile);
  assert.equal(refCustom.action, "skip");
});

test("single-line question labels still match while prose prompts and false positives are blocked", () => {
  const emailQ = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "What is your email?"
  }, profile);
  assert.equal(emailQ.action, "fill");
  assert.equal(emailQ.value, "jane.doe@example.edu");

  const stateWhy = Matcher.matchField({
    kind: "textarea", tag: "textarea", type: "textarea",
    label: "State why you're interested in this role", helper: "Include city or state context"
  }, profile);
  assert.equal(stateWhy.action, "none");

  const stateWhySingle = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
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

test("textareas return suggest (never auto-fill) and consent checkboxes are skipped", () => {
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
});

test("multi-block education and structured work authorization match cleanly", () => {
  const block0 = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "University", sectionHeading: "Education", blockIndex: 0
  }, profile);
  const block1 = Matcher.matchField({
    kind: "text", tag: "input", type: "text",
    label: "University", sectionHeading: "Education", blockIndex: 1
  }, profile);
  assert.equal(block0.value, "Example Institute of Technology");
  assert.equal(block1.value, "State University");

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

test("chooseBestOption handles Yes/No prefixes, synonyms, and avoids substring collisions", () => {
  const sponsorOpts = [
    { value: "1", label: "Yes, I will require sponsorship" },
    { value: "0", label: "No, I will not require sponsorship" }
  ];
  assert.equal(Matcher.chooseBestOption(sponsorOpts, "No")?.value, "0");
  assert.equal(Matcher.chooseBestOption(sponsorOpts, "Yes")?.value, "1");

  const genderOpts = [{ value: "f", label: "Female" }, { value: "m", label: "Male" }];
  assert.equal(Matcher.chooseBestOption(genderOpts, "Male")?.value, "m");

  const countryOpts = [{ value: "US", label: "United States of America" }, { value: "IN", label: "India" }, { value: "A", label: "A" }];
  assert.equal(Matcher.chooseBestOption(countryOpts, "US")?.value, "US");
  assert.equal(Matcher.chooseBestOption(countryOpts, "Australia"), null);

  const degOpts = [{ value: "bs", label: "Bachelor's (B.S. / B.Tech)" }, { value: "ms", label: "Master's (M.S. / M.Tech)" }];
  assert.equal(Matcher.chooseBestOption(degOpts, "masters")?.value, "ms");
  assert.equal(Matcher.chooseBestOption(degOpts, "B.Tech")?.value, "bs");
});

test("date formatting handles common formats and rejects invalid dates on native inputs", () => {
  assert.equal(Matcher.formatDateForInput("05/2027", "date"), "2027-05-01");
  assert.equal(Matcher.formatDateForInput("05/2027", "month"), "2027-05");
  assert.equal(Matcher.formatDateForInput("15/04/2001", "date"), "2001-04-15");
  assert.equal(Matcher.formatDateForInput("May 2027", "month"), "2027-05");
  assert.equal(Matcher.formatDateForInput("TBD", "date"), "");
});
