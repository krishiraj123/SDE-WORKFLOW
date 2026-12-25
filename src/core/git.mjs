import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { runCommand } from "./exec.mjs";
import { computeRepoId, computeWorktreeId } from "./state.mjs";

export const EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const SAFE_GIT_FLAGS = [
  "-c",
  "core.quotepath=false",
  "-c",
  "core.autocrlf=false",
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
];

async function runGit(cwd, args, { envExtra = {}, timeoutMs = 30_000, maxOutputBytes } = {}) {
  return runCommand("git", [...SAFE_GIT_FLAGS, ...args], {
    cwd,
    envProfile: "base",
    envExtra,
    timeoutMs,
    maxOutputBytes,
  });
}

function assertGitOk(result, context) {
  if (result.timedOut) {
    throw new Error(`git ${context} timed out after ${result.durationMs}ms.`);
  }
  if (result.errorCode) {
    throw new Error(`git ${context} failed to launch (${result.errorCode}): ${result.errorMessage}`);
  }
  if (result.code !== 0) {
    throw new Error(`git ${context} exited ${result.code}: ${result.stderr.trim()}`);
  }
  return result;
}

export async function getRepoIdentity(cwd) {
  const topRes = assertGitOk(
    await runGit(cwd, ["rev-parse", "--show-toplevel"]),
    "rev-parse --show-toplevel"
  );
  const worktreeRoot = resolve(topRes.stdout.trim());

  const commonRes = assertGitOk(
    await runGit(worktreeRoot, ["rev-parse", "--git-common-dir"]),
    "rev-parse --git-common-dir"
  );
  const rawCommon = commonRes.stdout.trim();
  const gitCommonDir = isAbsolute(rawCommon)
    ? resolve(rawCommon)
    : resolve(worktreeRoot, rawCommon);

  return {
    worktreeRoot,
    gitCommonDir,
    repoId: computeRepoId(gitCommonDir),
    worktreeId: computeWorktreeId(worktreeRoot),
  };
}

export async function hasHeadCommit(worktreeRoot) {
  const res = await runGit(worktreeRoot, ["rev-parse", "--verify", "HEAD"]);
  return res.code === 0;
}

export async function getHeadTreeHash(worktreeRoot) {
  const res = await runGit(worktreeRoot, ["rev-parse", "--verify", "HEAD^{tree}"]);
  if (res.code === 0) return res.stdout.trim();
  return EMPTY_TREE_HASH;
}

export function readBlobAtTree(worktreeRoot, treeHash, relPosixPath) {
  const res = spawnSync(
    "git",
    [...SAFE_GIT_FLAGS, "cat-file", "-p", `${treeHash}:${relPosixPath}`],
    { cwd: worktreeRoot, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
  );
  if (res.status !== 0 || res.error) return null;
  return res.stdout;
}

export async function createTempSnapshot(worktreeRoot, { respectIgnore = true } = {}) {
  const tempDir = mkdtempSync(join(tmpdir(), "sde-index-"));
  const tempIndex = join(tempDir, "index");
  const envExtra = { GIT_INDEX_FILE: tempIndex };
  const cleanup = () => {
    rmSync(tempDir, { recursive: true, force: true });
  };

  try {
    const hasHead = await hasHeadCommit(worktreeRoot);
    if (hasHead) {
      assertGitOk(
        await runGit(worktreeRoot, ["read-tree", "HEAD"], { envExtra }),
        "read-tree HEAD"
      );
    } else {
      assertGitOk(
        await runGit(worktreeRoot, ["read-tree", "--empty"], { envExtra }),
        "read-tree --empty"
      );
    }

    const addArgs = respectIgnore ? ["add", "-A"] : ["add", "-A", "-f"];
    assertGitOk(await runGit(worktreeRoot, addArgs, { envExtra }), addArgs.join(" "));

    const treeRes = assertGitOk(
      await runGit(worktreeRoot, ["write-tree"], { envExtra }),
      "write-tree"
    );
    return {
      treeHash: treeRes.stdout.trim(),
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

export async function getUnifiedDiff(
  worktreeRoot,
  { fromTree, toTree = null, contextLines = 3, maxOutputBytes = 4 * 1024 * 1024 }
) {
  let snapshot = null;
  try {
    let targetTree = toTree;
    if (!targetTree) {
      snapshot = await createTempSnapshot(worktreeRoot);
      targetTree = snapshot.treeHash;
    }

    const diffRes = assertGitOk(
      await runGit(
        worktreeRoot,
        ["diff", "--binary", "--no-color", `-U${contextLines}`, fromTree, targetTree],
        { maxOutputBytes }
      ),
      "diff"
    );

    return {
      fromTree,
      toTree: targetTree,
      patch: diffRes.stdout,
      truncated: diffRes.truncated,
    };
  } finally {
    snapshot?.cleanup();
  }
}

function parseRawDiffZ(rawStdout) {
  const tokens = rawStdout.split("\0");
  const entries = [];
  let i = 0;

  while (i < tokens.length) {
    const header = tokens[i];
    if (!header || !header.startsWith(":")) {
      i += 1;
      continue;
    }
    const parts = header.slice(1).split(" ");
    const oldMode = parts[0];
    const newMode = parts[1];
    const oldOid = parts[2];
    const newOid = parts[3];
    const status = parts[4];
    const pathA = tokens[i + 1] ?? "";
    const statusCode = status[0];

    if (statusCode === "R" || statusCode === "C") {
      const pathB = tokens[i + 2] ?? "";
      entries.push({
        status: statusCode,
        oldMode,
        newMode,
        oldOid,
        newOid,
        oldPath: pathA,
        path: pathB,
      });
      i += 3;
    } else {
      entries.push({
        status: statusCode,
        oldMode,
        newMode,
        oldOid,
        newOid,
        oldPath: statusCode === "D" ? pathA : null,
        path: pathA,
      });
      i += 2;
    }
  }
  return entries;
}

export async function getChangedEntries(worktreeRoot, fromTree, toTree = null) {
  let snapshot = null;
  try {
    let targetTree = toTree;
    if (!targetTree) {
      snapshot = await createTempSnapshot(worktreeRoot);
      targetTree = snapshot.treeHash;
    }

    const res = assertGitOk(
      await runGit(worktreeRoot, ["diff", "--raw", "--no-renames", "-z", fromTree, targetTree]),
      "diff --raw -z"
    );

    const entries = parseRawDiffZ(res.stdout).map((e) => ({
      ...e,
      isSymlink: e.newMode === "120000" || e.oldMode === "120000",
      isSubmodule: e.newMode === "160000" || e.oldMode === "160000",
    }));

    return { fromTree, toTree: targetTree, entries };
  } finally {
    snapshot?.cleanup();
  }
}

export async function rollbackToTree(worktreeRoot, { targetTree, fromTree = null }) {
  const { entries } = await getChangedEntries(worktreeRoot, targetTree, fromTree);
  if (entries.length === 0) {
    return { restored: [], deleted: [] };
  }

  const toDelete = [];
  const toRestore = [];
  for (const entry of entries) {
    if (entry.status === "A") {
      toDelete.push(entry.path);
    } else {
      toRestore.push(entry.path);
    }
  }

  for (const relPath of toDelete) {
    const absPath = join(worktreeRoot, relPath);
    try {
      unlinkSync(absPath);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }

  if (toRestore.length > 0) {
    const tempDir = mkdtempSync(join(tmpdir(), "sde-restore-"));
    const tempIndex = join(tempDir, "index");
    const envExtra = { GIT_INDEX_FILE: tempIndex };
    try {
      assertGitOk(
        await runGit(worktreeRoot, ["read-tree", targetTree], { envExtra }),
        "read-tree target"
      );
      assertGitOk(
        await runGit(worktreeRoot, ["checkout-index", "-f", "--", ...toRestore], { envExtra }),
        "checkout-index restore"
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  return { restored: toRestore, deleted: toDelete };
}

export function inspectFileEncoding(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? "");

  let bom = "none";
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    bom = "utf8bom";
  } else if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    bom = "utf16le";
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    bom = "utf16be";
  }

  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  const isBinary = bom === "none" && sample.includes(0);

  if (isBinary) {
    return { bom, isBinary: true, eol: "none" };
  }

  let text;
  if (bom === "utf16le") {
    text = buf.subarray(2).toString("utf16le");
  } else if (bom === "utf16be") {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    text = swapped.toString("utf16le");
  } else {
    text = (bom === "utf8bom" ? buf.subarray(3) : buf).toString("utf8");
  }

  const hasCrlf = text.includes("\r\n");
  const strippedCrlf = text.replaceAll("\r\n", "");
  const hasLf = strippedCrlf.includes("\n");

  let eol = "none";
  if (hasCrlf && hasLf) eol = "mixed";
  else if (hasCrlf) eol = "crlf";
  else if (hasLf) eol = "lf";

  return { bom, isBinary: false, eol };
}
