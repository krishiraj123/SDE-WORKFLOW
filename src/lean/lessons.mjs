import { join } from "node:path";
import { redactText } from "../core/redact.mjs";
import { atomicWriteJson, getRepoStateDir, readJsonSafe, withLock } from "../core/state.mjs";

const MAX_ENTRIES = 20;
const MAX_TEXT_CHARS = 140;

const EXT_TO_TAG = Object.freeze({
  cs: "dotnet",
  csproj: "dotnet",
  sln: "dotnet",
  slnx: "dotnet",
  ts: "angular",
  html: "angular",
  scss: "angular",
  sql: "mssql",
  js: "node",
  mjs: "node",
  json: "config",
});

export function getLessonsPath(repoId, stateRoot) {
  return join(getRepoStateDir(repoId, stateRoot), "lessons.json");
}

function emptyStore() {
  return { version: 1, entries: [] };
}

function normalizeText(text) {
  return String(text ?? "").trim().replace(/\s+/g, " ");
}

function normalizeTags(tags = []) {
  const seen = new Set();
  const out = [];
  for (const tag of tags) {
    const clean = String(tag ?? "").trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function nextLessonId(entries) {
  let max = 0;
  for (const e of entries) {
    const m = /^L-(\d+)$/.exec(e.id ?? "");
    if (m) max = Math.max(max, Number.parseInt(m[1], 10));
  }
  return `L-${String(max + 1).padStart(3, "0")}`;
}

export function loadLessons(repoId, { stateRoot } = {}) {
  const data = readJsonSafe(getLessonsPath(repoId, stateRoot), null);
  if (!data || !Array.isArray(data.entries)) return emptyStore();
  return data;
}

export async function addLesson(
  repoId,
  text,
  { tags = [], source = "user", templateId = null, stateRoot } = {}
) {
  const redacted = redactText(normalizeText(text)).text;
  const trimmed = redacted.slice(0, MAX_TEXT_CHARS).trim();
  if (!trimmed) {
    throw new Error("Lesson text cannot be empty.");
  }

  const cleanTags = normalizeTags(tags);
  const path = getLessonsPath(repoId, stateRoot);
  const lockPath = `${path}.lock`;
  const now = new Date().toISOString();

  return withLock(lockPath, () => {
    const store = loadLessons(repoId, { stateRoot });
    const keyLower = trimmed.toLowerCase();

    const existing = store.entries.find(
      (e) =>
        (templateId && e.templateId === templateId) ||
        e.text.toLowerCase() === keyLower
    );

    if (existing) {
      existing.count = (existing.count ?? 1) + 1;
      existing.lastSeenAt = now;
      existing.tags = normalizeTags([...(existing.tags ?? []), ...cleanTags]);
      if (source === "user") existing.source = "user";
      atomicWriteJson(path, store);
      return { action: "updated", entry: existing, evicted: null };
    }

    let evicted = null;
    if (store.entries.length >= MAX_ENTRIES) {
      // Never auto-evict user lessons; evict lowest-count oldest auto lesson first.
      const autoIdx = store.entries
        .map((e, idx) => ({ e, idx }))
        .filter((x) => x.e.source === "auto")
        .sort((a, b) => (a.e.count - b.e.count) || a.e.lastSeenAt.localeCompare(b.e.lastSeenAt))[0];
      if (!autoIdx) {
        throw new Error(
          `lessons.json is full (${MAX_ENTRIES} user lessons). Remove an old one with "sde lessons --rm <id>" first.`
        );
      }
      evicted = store.entries.splice(autoIdx.idx, 1)[0];
    }

    const entry = {
      id: nextLessonId(store.entries),
      text: trimmed,
      tags: cleanTags,
      count: 1,
      source: source === "auto" ? "auto" : "user",
      ...(templateId ? { templateId } : {}),
      addedAt: now,
      lastSeenAt: now,
    };
    store.entries.push(entry);
    atomicWriteJson(path, store);
    return { action: "added", entry, evicted };
  });
}

export async function removeLesson(repoId, id, { stateRoot } = {}) {
  const path = getLessonsPath(repoId, stateRoot);
  const lockPath = `${path}.lock`;
  return withLock(lockPath, () => {
    const store = loadLessons(repoId, { stateRoot });
    const idx = store.entries.findIndex((e) => e.id.toLowerCase() === String(id).toLowerCase());
    if (idx === -1) return null;
    const [removed] = store.entries.splice(idx, 1);
    atomicWriteJson(path, store);
    return removed;
  });
}

export function matchLessons(entries, { changedFiles = [], goal = "", limit = 8 } = {}) {
  const activeTags = new Set();
  const goalLower = String(goal ?? "").toLowerCase();

  for (const file of changedFiles) {
    const lower = String(file).toLowerCase();
    const dot = lower.lastIndexOf(".");
    if (dot !== -1) {
      const ext = lower.slice(dot + 1);
      if (EXT_TO_TAG[ext]) activeTags.add(EXT_TO_TAG[ext]);
    }
    for (const part of lower.split(/[/_.-]+/)) {
      if (part.length >= 3) activeTags.add(part);
    }
  }

  const scored = [];
  for (const entry of entries) {
    const tags = entry.tags ?? [];
    let score = 0;
    if (tags.length === 0) {
      // Untagged lessons are global repo rules.
      score = 1;
    } else {
      for (const tag of tags) {
        if (activeTags.has(tag) || goalLower.includes(tag)) {
          score += 2;
        }
      }
    }
    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.entry.count ?? 1) - (a.entry.count ?? 1) ||
      String(b.entry.lastSeenAt).localeCompare(String(a.entry.lastSeenAt))
  );
  return scored.slice(0, limit).map((x) => x.entry);
}
