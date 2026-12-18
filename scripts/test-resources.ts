// The resource meter's own test: run a load whose cost is known and check the
// meter reads it back. A published CPU or memory figure is only worth what the
// meter that took it is, and this is what says it reads the kernel's counters
// right on the machine the benchmark runs on.
//
//   node scripts/test-resources.ts
//
// Needs cgroups it may create (root, or `sudo` without a password, as GitHub's
// runners have). The container half needs Docker, and is skipped without it.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { containerRole, ResourceMeter } from "../cases/lib/resources.ts";
import { kill, measureStarted, sleep, start } from "../cases/lib/process.ts";

const MB = 1024 * 1024;

/**
 * Busy for `cpuSeconds` of CPU, holding `megabytes` of written memory the
 * whole time, then idle until killed - so the meter's last reading sees the
 * memory still held and the CPU already spent.
 */
function load(cpuSeconds: number, megabytes: number): [string, string[]] {
  const script =
    `const held = Buffer.alloc(${megabytes} * 1024 * 1024, 1);` +
    `const t0 = process.cpuUsage();` +
    `while ((process.cpuUsage(t0).user + process.cpuUsage(t0).system) / 1e6 < ${cpuSeconds}) {}` +
    `setInterval(() => held[0]++, 1000);`;
  return ["node", ["-e", script]];
}

function near(actual: number, expected: number, tolerance: number, what: string) {
  assert.ok(
    Math.abs(actual - expected) <= expected * tolerance,
    `${what}: read ${actual.toFixed(2)}, expected ${expected} ± ${tolerance * 100}%`
  );
}

/** CPU-seconds a container has spent, read inside it from its own cgroup (v2 or v1). */
function containerCpuSeconds(container: string): number {
  const read = execFileSync("docker", [
    "exec", container, "sh", "-c",
    "cat /sys/fs/cgroup/cpu.stat 2>/dev/null || echo usage_usec $(( $(cat /sys/fs/cgroup/cpuacct/cpuacct.usage) / 1000 ))",
  ]).toString();
  const usage = /^usage_usec (\d+)$/m.exec(read);
  assert.ok(usage, `the container's cpu.stat has usage_usec: ${read}`);
  return Number(usage[1]) / 1e6;
}

// ── Which containers count as the database ────────────────────────────

assert.deepEqual(
  [
    ["postgres:17-alpine", ""],
    ["clickhouse/clickhouse-server:26.2.15.4", ""],
    ["subquery-postgres", "postgres"],
    ["ghcr.io/foo/bar", "db"],
    ["subquerynetwork/subql-node-ethereum:latest", "subquery-node"],
    ["ghcr.io/graphprotocol/graph-node", ""],
    ["node:24-alpine", "processor"],
  ].map(([image, service]) => containerRole(image, service)),
  ["database", "database", "database", "database", "indexer", "indexer", "indexer"]
);
console.log("✓ containers are told apart by the engine they run");

// ── A process the harness starts ──────────────────────────────────────

const meter = ResourceMeter.create({ since: Date.now(), databasePort: null });
if (!meter) {
  console.error("Cannot create cgroups on this machine; the meter cannot be tested.");
  process.exit(1);
}
await meter.start();
measureStarted(meter);
const [cmd, args] = load(2, 300);
const proc = start(cmd, args, process.cwd());
measureStarted(null);
await sleep(4_000);
const usage = await meter.stop();
await kill(proc);
meter.close();

assert.ok(usage, "every process was moved into the group");
near(usage.cpuSeconds.indexer, 2, 0.2, "CPU-seconds of a 2s busy loop");
near(usage.peakMemoryBytes.indexer / MB, 300 + 45, 0.2, "MB held by a 300 MB buffer in Node");
assert.equal(usage.cpuSeconds.database, null, "no database was there to measure");
console.log(
  `✓ a started process: ${usage.cpuSeconds.indexer.toFixed(2)} CPU-s, ` +
    `${(usage.peakMemoryBytes.indexer / MB).toFixed(0)} MB`
);

// ── A container, read where Docker put it ─────────────────────────────

let docker = true;
try {
  execFileSync("docker", ["info"], { stdio: "ignore" });
} catch {
  docker = false;
}

if (!docker) {
  console.log("- containers: skipped, no Docker on this machine");
} else {
  const name = `open-indexer-benchmark-meter-test-${process.pid}`;
  const containerMeter = ResourceMeter.create({ since: Date.now(), databasePort: null })!;
  await containerMeter.start();
  // Busy for two CPU-seconds, holding 200 MB of written memory, the way the
  // Node load above does - in shell, so the image is tiny.
  execFileSync("docker", [
    "run", "-d", "--name", name, "--shm-size=256m", "postgres:17-alpine", "sh", "-c",
    "head -c 209715200 /dev/zero > /dev/shm/held; " +
      // timeout bounds the busy loop at 2 s exactly; a loop polling
      // `date +%s` forks each pass and ends on a whole-second boundary.
      "timeout 2 sh -c 'while :; do :; done'; sleep 60",
  ], { stdio: "ignore" });
  await sleep(6_000);
  const containerUsage = await containerMeter.stop();
  // What the container's own cgroup says it spent. A shell load's CPU time
  // varies with the runner (scheduling, page zeroing, container start), so
  // the meter is checked against the kernel's figure for the same container:
  // that it found the container's cgroup and read it, not that the load
  // cost a round number.
  const ownCpuSeconds = containerCpuSeconds(name);
  execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  containerMeter.close();

  assert.ok(containerUsage);
  // The postgres image makes it the database, which is what is asserted:
  // a container is found, classified, and read.
  assert.ok(containerUsage.cpuSeconds.database !== null, "the container was found");
  assert.ok(ownCpuSeconds >= 1.5, `the container's load ran: it spent ${ownCpuSeconds.toFixed(2)} CPU-s`);
  near(containerUsage.cpuSeconds.database, ownCpuSeconds, 0.1, "CPU-seconds of a busy container, against its own cgroup");
  near(containerUsage.peakMemoryBytes.database! / MB, 200, 0.25, "MB a container holds in /dev/shm");
  console.log(
    `✓ a container: ${containerUsage.cpuSeconds.database.toFixed(2)} CPU-s (its own cgroup: ${ownCpuSeconds.toFixed(2)}), ` +
      `${(containerUsage.peakMemoryBytes.database! / MB).toFixed(0)} MB`
  );

  // A container that restarts mid-window, as SubQuery's node does when it
  // exits: its cgroup counter starts over, and what its first run used must
  // still be counted.
  const restarting = `${name}-restarting`;
  const restartMeter = ResourceMeter.create({ since: Date.now(), databasePort: null })!;
  await restartMeter.start();
  execFileSync("docker", [
    "run", "-d", "--name", restarting, "postgres:17-alpine", "sh", "-c",
    "timeout 1.5 sh -c 'while :; do :; done'; sleep 60",
  ], { stdio: "ignore" });
  await sleep(4_000);
  const firstRun = containerCpuSeconds(restarting);
  execFileSync("docker", ["restart", "-t", "0", restarting], { stdio: "ignore" });
  await sleep(4_000);
  const restartUsage = await restartMeter.stop();
  const secondRun = containerCpuSeconds(restarting);
  execFileSync("docker", ["rm", "-f", restarting], { stdio: "ignore" });
  restartMeter.close();

  assert.ok(restartUsage && restartUsage.cpuSeconds.database !== null, "the restarting container was found");
  assert.ok(firstRun >= 1 && secondRun >= 1, `both runs spent their load: ${firstRun.toFixed(2)} and ${secondRun.toFixed(2)} CPU-s`);
  // Where the restart kept the cgroup, its counter still holds the first run.
  const counterStartedOver = secondRun < firstRun + 1;
  const bothRuns = counterStartedOver ? firstRun + secondRun : secondRun;
  near(
    restartUsage.cpuSeconds.database,
    bothRuns,
    0.1,
    "CPU-seconds of a container across a restart, against both runs' own cgroups"
  );
  console.log(
    `✓ a restarted container: ${restartUsage.cpuSeconds.database.toFixed(2)} CPU-s ` +
      `(its own cgroup: ${bothRuns.toFixed(2)}, ${counterStartedOver ? "counter started over" : "counter kept"})`
  );
}
