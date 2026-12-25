import { createHash } from "node:crypto";

const SECRET_RULES = [
  {
    name: "private-key",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: "[REDACTED:private-key]",
  },
  {
    name: "github-token",
    regex: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replace: "[REDACTED:token]",
  },
  {
    name: "aws-access-key",
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    replace: "[REDACTED:aws-key]",
  },
  {
    name: "slack-token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replace: "[REDACTED:token]",
  },
  {
    name: "google-api-key",
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    replace: "[REDACTED:api-key]",
  },
  {
    name: "api-secret-token",
    regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g,
    replace: "[REDACTED:api-key]",
  },
  {
    name: "jwt",
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: "[REDACTED:jwt]",
  },
  {
    name: "auth-header",
    regex: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: "$1 [REDACTED:credential]",
  },
  {
    name: "uri-credential",
    regex: /\b((?:mongodb(?:\+srv)?|rediss?|postgres(?:ql)?|mysql|amqps?|sqlserver):\/\/[^:/\s@]*):([^@\s/]{1,200})@/gi,
    replace: "$1:[REDACTED:password]@",
  },
  {
    name: "kv-secret",
    regex: /\b(Password|Pwd|AccountKey|SharedAccessKey|SharedAccessSignature|ClientSecret|ApiKey|API_KEY|SECRET_KEY|ACCESS_TOKEN)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s&"']+))/gi,
    replace: "$1=[REDACTED:secret]",
  },
  {
    name: "query-secret",
    regex: /([?&](?:sig|token|access_token|api_key|key)=)([^&\s"']{8,})/gi,
    replace: "$1[REDACTED:secret]",
  },
  {
    name: "email",
    regex: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/g,
    replace: "[REDACTED:email]",
  },
];

function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findSecretHitsInAddedLines(unifiedPatch, { extraSecrets = [] } = {}) {
  const hits = [];
  let currentFile = "unknown";
  let currentLine = 0;

  for (const rawLine of String(unifiedPatch ?? "").replace(/\r\n/g, "\n").split("\n")) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice(6);
      continue;
    }
    if (rawLine.startsWith("+++ /dev/null")) {
      currentFile = "/dev/null";
      continue;
    }
    const hunkMatch = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
    if (hunkMatch) {
      currentLine = Number.parseInt(hunkMatch[1], 10);
      continue;
    }
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      const content = rawLine.slice(1);
      for (const secret of extraSecrets) {
        if (typeof secret === "string" && secret.length >= 8 && content.includes(secret)) {
          hits.push({ file: currentFile, line: currentLine, rule: "configured-secret" });
        }
      }
      for (const rule of SECRET_RULES) {
        if (rule.name === "email") continue; // PII email is redacted in artifacts, not a leaked credential
        const checkRe = new RegExp(rule.regex.source, rule.regex.flags.replace("g", ""));
        if (checkRe.test(content)) {
          hits.push({ file: currentFile, line: currentLine, rule: rule.name });
        }
      }
      currentLine += 1;
    } else if (rawLine.startsWith(" ")) {
      currentLine += 1;
    }
  }
  return hits;
}

export function normalizeAnchor(anchor) {
  return String(anchor ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .replace(/\s+/g, " ");
}

export function hashAnchor(rawAnchor) {
  const digest = createHash("sha256").update(normalizeAnchor(rawAnchor), "utf8").digest("hex");
  return `sha256:${digest}`;
}

export function redactText(input, { extraSecrets = [] } = {}) {
  let text = String(input ?? "");
  let redactions = 0;

  for (const secret of extraSecrets) {
    if (typeof secret !== "string" || secret.length < 8) continue;
    const re = new RegExp(escapeRegExp(secret), "g");
    text = text.replace(re, () => {
      redactions += 1;
      return "[REDACTED:configured-secret]";
    });
  }

  for (const rule of SECRET_RULES) {
    text = text.replace(rule.regex, (...args) => {
      redactions += 1;
      if (typeof rule.replace === "string" && rule.replace.includes("$1")) {
        return rule.replace.replace("$1", args[1]);
      }
      return rule.replace;
    });
  }

  return { text, redactions };
}

export function redactValue(value, options = {}) {
  if (typeof value === "string") {
    const redacted = redactText(value, options);
    return { value: redacted.text, redactions: redacted.redactions };
  }
  if (Array.isArray(value)) {
    let redactions = 0;
    const result = value.map((item) => {
      const next = redactValue(item, options);
      redactions += next.redactions;
      return next.value;
    });
    return { value: result, redactions };
  }
  if (value !== null && typeof value === "object") {
    let redactions = 0;
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      const next = redactValue(item, options);
      redactions += next.redactions;
      result[key] = next.value;
    }
    return { value: result, redactions };
  }
  return { value, redactions: 0 };
}

/**
 * Verifies rawAnchor exists in raw fileContent BEFORE applying redaction,
 * so findings pointing at secret-containing lines are never silently dropped.
 */
export function verifyAndRedactAnchor({
  fileContent,
  rawAnchor,
  lineHint = 1,
  extraSecrets = [],
}) {
  const normalizedTarget = normalizeAnchor(rawAnchor);
  const anchorHash = hashAnchor(rawAnchor);
  const lines = String(fileContent ?? "").replace(/\r\n/g, "\n").split("\n");

  let matchedLine = null;
  if (normalizedTarget.length > 0) {
    let bestDist = Infinity;
    for (let i = 0; i < lines.length; i += 1) {
      const normalizedLine = normalizeAnchor(lines[i]);
      if (normalizedLine.includes(normalizedTarget)) {
        const lineNo = i + 1;
        const dist = Math.abs(lineNo - lineHint);
        if (dist < bestDist) {
          bestDist = dist;
          matchedLine = lineNo;
        }
      }
    }
  }

  const redacted = redactText(rawAnchor, { extraSecrets });
  return {
    found: matchedLine !== null,
    line: matchedLine,
    anchorHash,
    redactedAnchor: redacted.text,
    redactions: redacted.redactions,
  };
}
