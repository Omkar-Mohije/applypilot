(function (root) {
  "use strict";
  if (typeof module === "undefined" && root.IAFPermissions) return;

  const ATS_DOMAINS = [
    "greenhouse.io",
    "lever.co",
    "ashbyhq.com",
    "workable.com",
    "myworkdayjobs.com",
    "myworkdaysite.com",
    "smartrecruiters.com",
    "icims.com",
    "bamboohr.com",
    "jobvite.com",
    "taleo.net",
    "successfactors.com",
    "successfactors.eu",
    "recruitee.com",
    "breezy.hr",
    "teamtailor.com",
    "applytojob.com",
    "dayforcehcm.com",
    "ultipro.com",
    "eightfold.ai",
    "phenompeople.com",
    "paylocity.com",
    "comeet.com",
    "personio.de",
    "personio.com",
    "join.com",
    "pinpointhq.com"
  ];

  const ATS_HOST_RE = new RegExp(
    `(^|\\.)(${ATS_DOMAINS.map((d) => d.replace(/\./g, "\\.")).join("|")})$`,
    "i"
  );

  const ATS_MANIFEST_PATTERNS = ATS_DOMAINS.map((d) => `https://*.${d}/*`);

  function isAllowedAtsHostname(hostname) {
    return Boolean(hostname) && ATS_HOST_RE.test(String(hostname).trim());
  }

  function isAllowedAtsOrigin(origin) {
    if (!origin) return false;
    try {
      const u = new URL(origin);
      return u.protocol === "https:" && isAllowedAtsHostname(u.hostname);
    } catch (_e) {
      return false;
    }
  }

  function toOriginPattern(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (!["http:", "https:"].includes(u.protocol)) return null;
      return `${u.origin}/*`;
    } catch (_e) {
      return null;
    }
  }

  function getAtsOriginPatternForFrameUrl(frameUrl, topOrigin) {
    try {
      const u = new URL(frameUrl);
      if (u.protocol !== "https:") return null;
      if (topOrigin && u.origin === topOrigin) return null;
      if (!isAllowedAtsHostname(u.hostname)) return null;
      return `${u.origin}/*`;
    } catch (_e) {
      return null;
    }
  }

  const api = {
    ATS_DOMAINS,
    ATS_HOST_RE,
    ATS_MANIFEST_PATTERNS,
    isAllowedAtsHostname,
    isAllowedAtsOrigin,
    toOriginPattern,
    getAtsOriginPatternForFrameUrl
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFPermissions = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
