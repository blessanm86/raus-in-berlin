// Identity-only maintenance history must not claim a source attempt or refresh collection timestamps.
export function latestCollectionRun(master) {
  return [...master.runs].reverse().find((run) => run.results.length > 0);
}
