// Convert Jest's JSON output into the compact summary that the backend ingests
// from the CI test-reports artifact. Safe to run when Jest produced no file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const inputPath = resolve(process.argv[2] || "test-results/jest.json");
const outputPath = resolve(process.argv[3] || "test-results/summary.json");

mkdirSync(dirname(outputPath), { recursive: true });

let summary;
try {
  const raw = JSON.parse(readFileSync(inputPath, "utf8"));
  const passed = Number(raw.numPassedTests) || 0;
  const failed = Number(raw.numFailedTests) || 0;
  const skipped = (Number(raw.numPendingTests) || 0) + (Number(raw.numTodoTests) || 0);
  const results = Array.isArray(raw.testResults) ? raw.testResults : [];
  let durationMs = 0;
  for (const result of results) {
    const start = Number(result.startTime);
    const end = Number(result.endTime);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      durationMs += end - start;
    }
  }
  summary = {
    name: "Backend tests",
    total: passed + failed + skipped,
    passed,
    failed,
    skipped,
    durationMs,
    generatedAt: new Date().toISOString(),
  };
} catch (err) {
  console.warn(`Could not read Jest JSON output (${err.message}); writing an empty summary.`);
  summary = {
    name: "Backend tests",
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    durationMs: null,
    generatedAt: new Date().toISOString(),
    note: "Jest JSON output was not produced",
  };
}

writeFileSync(outputPath, `${JSON.stringify(summary, null, 2)}\n`);
console.log(`Test summary written to ${outputPath}: ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped.`);
