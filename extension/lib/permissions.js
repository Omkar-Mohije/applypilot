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

  function validateBridgeUrl(rawUrl) {
    const input = String(rawUrl || "").trim() || "http://127.0.0.1:8765";
    let parsed;
    try {
      parsed = new URL(input);
    } catch (_e) {
      return { ok: false, error: "Invalid bridge URL format" };
    }

    if (parsed.protocol !== "http:") {
      return { ok: false, error: "Bridge URL must use http://" };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: "Bridge URL must not include credentials" };
    }
    if (!["127.0.0.1", "localhost"].includes(parsed.hostname)) {
      return { ok: false, error: "Bridge URL must target 127.0.0.1 or localhost only" };
    }
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return { ok: false, error: "Bridge URL must not include a path, query, or hash" };
    }
    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        return { ok: false, error: "Bridge port must be between 1 and 65535" };
      }
    }

    const origin = parsed.origin;
    return {
      ok: true,
      url: origin,
      originPattern: `${origin}/*`,
      isDefaultPort: origin === "http://127.0.0.1:8765" || origin === "http://localhost:8765"
    };
  }

  const api = {
    ATS_DOMAINS,
    ATS_HOST_RE,
    ATS_MANIFEST_PATTERNS,
    isAllowedAtsHostname,
    isAllowedAtsOrigin,
    toOriginPattern,
    getAtsOriginPatternForFrameUrl,
    validateBridgeUrl
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.IAFPermissions = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
