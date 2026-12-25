import { redactText } from "./redact.mjs";

const DEFAULT_MAX_TOKENS = 1500;
const CHARS_PER_TOKEN = 4;
const MAX_STACK_LINES = 15;

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B\[[0-9;]*[A-Za-z]/g;

const BOILERPLATE_PATTERNS = [
  /^\s*Determining projects to restore\.\.\.\s*$/i,
  /^\s*All projects are up-to-date for restore\.\s*$/i,
  /^\s*Restored .+ in \d+(\.\d+)?\s*(ms|sec|s)\.\s*$/i,
  /^\s*Build succeeded\.\s*$/i,
  /^\s*\S+\s*->\s*\S+\.(dll|exe)\s*$/i,
  /^\s*Time Elapsed \d+:\d+:\d+(\.\d+)?\s*$/i,
  /^\s*Copyright \(C\) Microsoft Corporation/i,
  /^\s*MSBuild version /i,
  /^\s*Welcome to \.NET /i,
  /^\s*dotnet test --/i,
];

const ERROR_LINE_RE =
  /(error\s+[A-Z]+\d+|:\s*error\b|\bFAIL(?:ED)?\b|\bAssertionError\b|Expected:|Actual:|Received:|Unhandled exception|^\s*x\s+)/i;
const WARNING_LINE_RE = /(warning\s+[A-Z]+\d+|:\s*warning\b|\bWARN\b)/i;
const STACK_LINE_RE = /^\s*(at\s+|in\s+.+:line\s+\d+)/;
const TEST_HEADER_RE = /^\s*(?:Failed|FAIL|●|×|✗)\s+/;

export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / CHARS_PER_TOKEN);
}

function isBoilerplate(line) {
  return BOILERPLATE_PATTERNS.some((re) => re.test(line));
}

function dedupeSequential(lines) {
  const out = [];
  let prev = null;
  let count = 0;

  const flush = () => {
    if (prev === null) return;
    out.push(count > 1 ? `${prev} (x${count})` : prev);
  };

  for (const line of lines) {
    if (line === prev) {
      count += 1;
    } else {
      flush();
      prev = line;
      count = 1;
    }
  }
  flush();
  return out;
}

function filterTestLines(lines) {
  const kept = [];
  let stackCount = 0;
  let inFailure = false;

  for (const line of lines) {
    if (TEST_HEADER_RE.test(line) || ERROR_LINE_RE.test(line)) {
      if (TEST_HEADER_RE.test(line)) {
        stackCount = 0;
        inFailure = true;
      }
      kept.push(line);
      continue;
    }

    if (STACK_LINE_RE.test(line)) {
      if (stackCount < MAX_STACK_LINES) {
        kept.push(line);
        stackCount += 1;
      }
      continue;
    }

    if (inFailure && line.trim().length > 0 && kept.length < 300) {
      kept.push(line);
      if (/^\s*Total tests:/i.test(line) || /^\s*Test Run Failed/i.test(line)) {
        inFailure = false;
      }
    }
  }
  return kept.length > 0 ? kept : lines;
}

export function digestOutput(
  rawText,
  {
    kind = "auto",
    maxTokens = DEFAULT_MAX_TOKENS,
    redact = true,
    extraSecrets = [],
  } = {}
) {
  const maxChars = Math.max(100, maxTokens * CHARS_PER_TOKEN);
  let cleaned = String(rawText ?? "").replace(ANSI_RE, "").replace(/\r\n/g, "\n");
  if (redact) {
    cleaned = redactText(cleaned, { extraSecrets }).text;
  }

  const rawLines = cleaned.split("\n");
  const stripped = [];
  let droppedLines = 0;

  for (const line of rawLines) {
    const trimmedRight = line.replace(/\s+$/, "");
    if (trimmedRight.length === 0) {
      if (stripped.length > 0 && stripped[stripped.length - 1] !== "") {
        stripped.push("");
      } else {
        droppedLines += 1;
      }
      continue;
    }
    if (isBoilerplate(trimmedRight)) {
      droppedLines += 1;
      continue;
    }
    stripped.push(trimmedRight);
  }

  let selected = stripped;
  const effectiveKind =
    kind === "auto"
      ? /Failed\s+\S+|Test Run Failed|AssertionError/i.test(cleaned)
        ? "test"
        : "generic"
      : kind;

  if (effectiveKind === "test") {
    const filtered = filterTestLines(stripped);
    droppedLines += Math.max(0, stripped.length - filtered.length);
    selected = filtered;
  }

  const ordered =
    effectiveKind === "test"
      ? selected
      : (() => {
          const errors = [];
          const warnings = [];
          const rest = [];
          for (const line of dedupeSequential(selected)) {
            if (ERROR_LINE_RE.test(line) || TEST_HEADER_RE.test(line)) {
              errors.push(line);
            } else if (WARNING_LINE_RE.test(line)) {
              warnings.push(line);
            } else {
              rest.push(line);
            }
          }
          return errors.length > 0 ? [...errors, ...warnings, ...rest] : [...warnings, ...rest];
        })();

  const errorLineCount = ordered.filter((l) => ERROR_LINE_RE.test(l) || TEST_HEADER_RE.test(l)).length;
  let result = (effectiveKind === "test" ? dedupeSequential(ordered) : ordered).join("\n").trim();
  let truncated = false;

  if (result.length > maxChars) {
    truncated = true;
    const sampleNotice = `\n... [digest truncated: 9999999 chars omitted]`;
    const budget = Math.max(32, maxChars - sampleNotice.length);
    const slice = result.slice(0, budget);
    const omitted = result.length - slice.length;
    result = `${slice}\n... [digest truncated: ${omitted} chars omitted]`;
  }

  return {
    text: result,
    estimatedTokens: estimateTokens(result),
    maxTokens,
    truncated,
    droppedLines,
    errorLines: errorLineCount,
  };
}
