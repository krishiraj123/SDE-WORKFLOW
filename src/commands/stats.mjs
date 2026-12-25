import { resolve } from "node:path";
import { getRepoIdentity } from "../core/git.mjs";
import { formatStatsSummary, readMetrics, summarizeMetrics } from "../core/metrics.mjs";

export async function runStatsCommand(args = []) {
  let repoPath = process.cwd();
  let asJson = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") {
      asJson = true;
    } else if (arg === "--repo") {
      const next = args[i + 1];
      if (!next) {
        process.stderr.write("--repo requires a directory path.\n");
        return 4;
      }
      repoPath = resolve(next);
      i += 1;
    } else {
      process.stderr.write(`Unknown stats option "${arg}".\n`);
      return 4;
    }
  }

  let identity;
  try {
    identity = await getRepoIdentity(repoPath);
  } catch (err) {
    process.stderr.write(`Cannot inspect git repository at "${repoPath}": ${err.message}\n`);
    return 3;
  }

  const entries = readMetrics(identity.repoId);
  const summary = summarizeMetrics(entries);

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ repoId: identity.repoId, ...summary }, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatStatsSummary(summary)}\n`);
  }
  return 0;
}
