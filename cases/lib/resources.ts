// What a tool costs to run: the CPU time and memory of everything it runs - its
// own processes and its containers, its database included - over the window its
// rate is measured on.
//
// Read from the kernel's cgroups rather than by sampling processes. A sampler
// misses processes that live between two samples and the CPU they used, and
// adding up resident memory counts every page that forked processes share once
// per process. A cgroup counts each CPU-second and each page exactly once,
// whichever process in it used them and whenever, and a container is a cgroup
// already. So the tool's own processes are moved into a cgroup of their own
// before they run their first instruction (see `start` in ./process.ts), and
// its containers are read where Docker put them.
//
// Memory is the working set: what the group holds minus the page cache it could
// give back without noticing (`inactive_file`). That is the figure Docker and
// Kubernetes report and the one an out-of-memory kill is decided on. Raw usage
// counts files the kernel happened to cache, and would charge a tool for
// reading more of its own database files rather than for holding anything.
//
// CPU is exact over the window: the group's counter at the end minus the one
// at the start. Memory is a peak, sampled every half second - a spike shorter
// than that can be missed, which only ever understates it.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { execCapture } from "./process.ts";

/** What one window cost, split between the tool and the database it writes to. */
export interface ResourceUsage {
  /** Seconds the meter ran. The window's own length, launch to last reading. */
  seconds: number;
  /** CPU-seconds used over the window. */
  cpuSeconds: Split;
  /**
   * Peak working set over the window, in bytes. `total` is the peak of the
   * two together, which is not their peaks added up: the two rarely peak in
   * the same half second.
   */
  peakMemoryBytes: Split & { total: number };
}

export interface Split {
  /** The tool's own processes and containers. */
  indexer: number;
  /**
   * Its database's container. Null when no database container was found to
   * measure - a local run against a PostgreSQL installed on the machine - which
   * is not the same as a database that cost nothing.
   */
  database: number | null;
}

type Role = "indexer" | "database";

/** One cgroup, under whichever version of the interface the machine runs. */
interface Group {
  cpuSeconds(): number;
  workingSetBytes(): number;
}

const ROOT = "/sys/fs/cgroup";
const V2 = existsSync(join(ROOT, "cgroup.controllers"));
const SAMPLE_MS = 500;
const DISCOVER_MS = 2_000;

function readNumber(path: string): number {
  return Number(readFileSync(path, "utf8").trim());
}

function statField(path: string, field: string): number {
  const line = readFileSync(path, "utf8")
    .split("\n")
    .find((l) => l.startsWith(`${field} `));
  return line ? Number(line.slice(field.length + 1)) : 0;
}

/**
 * A cgroup by its directories: one under cgroup v2, where every controller
 * shares it, and one per controller under v1, where CPU and memory live in
 * different trees.
 */
function groupAt(dirs: { cpu: string; memory: string }): Group {
  return V2
    ? {
        cpuSeconds: () => statField(join(dirs.cpu, "cpu.stat"), "usage_usec") / 1e6,
        workingSetBytes: () =>
          Math.max(
            0,
            readNumber(join(dirs.memory, "memory.current")) -
              statField(join(dirs.memory, "memory.stat"), "inactive_file")
          ),
      }
    : {
        cpuSeconds: () => readNumber(join(dirs.cpu, "cpuacct.usage")) / 1e9,
        workingSetBytes: () =>
          Math.max(
            0,
            readNumber(join(dirs.memory, "memory.usage_in_bytes")) -
              statField(join(dirs.memory, "memory.stat"), "total_inactive_file")
          ),
      };
}

/** The cgroup a running process is in, read from /proc. */
function groupOfPid(pid: number): Group | null {
  let lines: string[];
  try {
    lines = readFileSync(`/proc/${pid}/cgroup`, "utf8").trim().split("\n");
  } catch {
    return null;
  }
  if (V2) {
    const path = lines.find((l) => l.startsWith("0::"))?.slice(3);
    if (!path) return null;
    const dir = join(ROOT, path);
    return groupAt({ cpu: dir, memory: dir });
  }
  // "4:memory:/docker/<id>" - the middle field names the hierarchy's
  // controllers, and is also the name of the directory it is mounted at.
  const dirOf = (controller: string) => {
    const line = lines.find((l) => l.split(":")[1]?.split(",").includes(controller));
    if (!line) return null;
    const [, controllers, path] = line.split(":");
    return join(ROOT, controllers, path);
  };
  const cpu = dirOf("cpuacct");
  const memory = dirOf("memory");
  return cpu && memory ? groupAt({ cpu, memory }) : null;
}

/**
 * Run a command as root, for the two writes a non-root harness cannot make:
 * creating a cgroup, and moving a process into one. Moving a process needs
 * write access to the cgroup it leaves as well as the one it joins, so a
 * cgroup handed over to the harness's user is not enough. GitHub's runners
 * allow `sudo` without a password; a machine that does not is reported and
 * measured as nothing, never as zero.
 */
function asRoot(script: string) {
  const isRoot = process.getuid?.() === 0;
  execFileSync(isRoot ? "sh" : "sudo", isRoot ? ["-c", script] : ["-n", "sh", "-c", script], {
    stdio: ["ignore", "ignore", "pipe"],
  });
}

let groupCount = 0;

/**
 * A cgroup of the harness's own, that processes can be moved into before they
 * start. Removed with `close`, once everything in it has exited.
 */
class OwnGroup {
  readonly dirs: { cpu: string; memory: string };
  readonly group: Group;

  constructor() {
    const name = `open-indexer-benchmark-${process.pid}-${++groupCount}`;
    this.dirs = V2
      ? { cpu: join(ROOT, name), memory: join(ROOT, name) }
      : { cpu: join(ROOT, "cpuacct", name), memory: join(ROOT, "memory", name) };
    const dirs = [...new Set([this.dirs.cpu, this.dirs.memory])];
    // Under v2 the memory figures only exist once the parent hands its
    // children the memory controller, which some machines do not by default.
    const enable = V2 ? `echo +memory > ${ROOT}/cgroup.subtree_control 2>/dev/null; ` : "";
    asRoot(`${enable}mkdir -p ${dirs.join(" ")}`);
    this.group = groupAt(this.dirs);
    // Read once now, so a machine without the memory controller fails here
    // and is reported as unmeasured, rather than halfway through a window.
    this.group.cpuSeconds();
    this.group.workingSetBytes();
  }

  /** Move a process in. Its children are born in the group from then on. */
  adopt(pid: number) {
    const targets = [...new Set([this.dirs.cpu, this.dirs.memory])];
    asRoot(targets.map((dir) => `echo ${pid} > ${join(dir, "cgroup.procs")}`).join(" && "));
  }

  close() {
    for (const dir of new Set([this.dirs.cpu, this.dirs.memory])) {
      try {
        rmdirSync(dir);
      } catch {
        // Still holding a process that outlived its stop, or not ours to
        // remove without root. Either way it holds nothing the next window
        // reads: each window has a group of its own.
        try {
          asRoot(`rmdir ${dir}`);
        } catch {}
      }
    }
  }
}

/** A container the meter has seen, and what it counted against it. */
interface Tracked {
  role: Role;
  group: Group;
  /** Its main process, which a restart replaces. */
  pid: number;
  /** CPU-seconds already on its counter when the window began. */
  baseline: number;
  /** Its counter at the last reading, kept for a container removed mid-window. */
  last: number;
  /**
   * CPU-seconds its earlier runs used in the window. A restarted container
   * (SubQuery's compose file restarts its node when it exits) gets a fresh
   * cgroup under the same path, so its counter starts over at zero.
   */
  banked: number;
}

/** CPU a container has used in the window, across its restarts. */
function cpuUsed(tracked: Tracked): number {
  return tracked.banked + tracked.last - tracked.baseline;
}

/**
 * Which part of the stack a container is. A database is told apart by its
 * image or its compose service name, which every tool here names after the
 * engine it runs; everything else - a node, an indexer - is the tool.
 */
export function containerRole(image: string, service: string): Role {
  const names = [image, service].flatMap((name) => name.toLowerCase().split(/[-_/:.\s]+/));
  return names.some((word) => /^(postgres(ql)?|pg|clickhouse|timescaledb|db|database)$/.test(word))
    ? "database"
    : "indexer";
}

/** Docker's view of one container, as much of it as the meter needs. */
interface ContainerInfo {
  id: string;
  pid: number;
  created: number;
  role: Role;
  hostPorts: string[];
}

interface InspectedContainer {
  Id: string;
  Created: string;
  State: { Pid: number };
  Config: { Image: string; Labels?: Record<string, string> };
  NetworkSettings: { Ports?: Record<string, { HostPort: string }[] | null> };
}

async function listContainers(): Promise<ContainerInfo[]> {
  let ids: string;
  try {
    ids = (await execCapture("docker", ["ps", "-q", "--no-trunc"])).trim();
  } catch {
    // No Docker on this machine: nothing to measure there.
    return [];
  }
  if (!ids) return [];
  let inspected: InspectedContainer[];
  try {
    inspected = JSON.parse(await execCapture("docker", ["inspect", ...ids.split("\n")]));
  } catch {
    // A container that exited after `docker ps` fails the whole inspect, and
    // one that is gone has nothing left to measure: inspect the rest alone.
    inspected = [];
    for (const id of ids.split("\n")) {
      try {
        inspected.push(...JSON.parse(await execCapture("docker", ["inspect", id])));
      } catch {
        continue;
      }
    }
  }
  return inspected.map((c) => ({
    id: c.Id,
    pid: c.State.Pid,
    created: Date.parse(c.Created),
    role: containerRole(c.Config.Image, c.Config.Labels?.["com.docker.compose.service"] ?? ""),
    hostPorts: Object.values(c.NetworkSettings.Ports ?? {})
      .flatMap((bindings) => bindings ?? [])
      .map((b) => b.HostPort),
  }));
}

/** The host port in a database URL, which is how its container is found. */
export function databasePort(url: string): string | null {
  try {
    return new URL(url).port || null;
  } catch {
    return null;
  }
}

export interface ResourceMeterOptions {
  /**
   * When the tool's run began. Containers created after it belong to the tool;
   * one created before it is somebody else's - a service the CI job runs for
   * every tool - unless it is the tool's own database, see `databasePort`.
   */
  since: number;
  /**
   * The host port the tool's database listens on. A database that outlives
   * the tool's run - the PostgreSQL the job starts for HyperIndex, which every
   * HyperIndex phase reuses - is still the tool's database, and found by the
   * port the tool is pointed at.
   */
  databasePort: string | null;
}

/**
 * Measures one window. `start` launches nothing itself: it creates the group
 * the tool's processes are moved into and reads every counter's starting
 * value, and `stop` reads them again.
 */
export class ResourceMeter {
  private readonly own: OwnGroup;
  private readonly containers = new Map<string, Tracked>();
  private readonly options: ResourceMeterOptions;
  private began = 0;
  /** Wall-clock time of `start`, to compare with a container's creation time. */
  private beganAt = 0;
  private ownBaseline = 0;
  private ownLast = 0;
  private peak = { indexer: 0, database: 0, total: 0 };
  private sawDatabase = false;
  private missed = false;
  private sampler: ReturnType<typeof setInterval> | null = null;
  private discoverer: ReturnType<typeof setInterval> | null = null;
  private discovering: Promise<void> = Promise.resolve();

  /**
   * Null when this machine cannot measure - no cgroups, or no way to write
   * them - with the reason logged once, so a run without figures says why.
   */
  static create(options: ResourceMeterOptions): ResourceMeter | null {
    try {
      return new ResourceMeter(new OwnGroup(), options);
    } catch (err) {
      if (!warned) {
        warned = true;
        const reason = String((err as Error)?.message ?? err).split("\n")[0];
        console.log(`  Resource usage is not measured on this machine: ${reason}`);
      }
      return null;
    }
  }

  private constructor(own: OwnGroup, options: ResourceMeterOptions) {
    this.own = own;
    this.options = options;
  }

  /**
   * Move a process into the tool's group. Called by `start` before it runs.
   * A process that could not be moved runs unmeasured, so the window's figures
   * would be short by whatever it used: the window then reports none at all.
   */
  adopt(pid: number) {
    try {
      this.own.adopt(pid);
    } catch (err) {
      this.missed = true;
      throw err;
    }
  }

  async start() {
    this.began = performance.now();
    this.beganAt = Date.now();
    this.ownBaseline = this.own.group.cpuSeconds();
    await this.discoverOrMiss(true);
    this.sampler = setInterval(() => this.sample(), SAMPLE_MS);
    this.discoverer = setInterval(() => {
      this.discovering = this.discovering.then(() => this.discoverOrMiss(false));
    }, DISCOVER_MS);
  }

  /**
   * Read every counter once more and hand back the window's usage, or null
   * when one of the tool's processes escaped the measurement.
   */
  async stop(): Promise<ResourceUsage | null> {
    if (this.sampler) clearInterval(this.sampler);
    if (this.discoverer) clearInterval(this.discoverer);
    await this.discovering;
    await this.discoverOrMiss(false);
    this.sample();
    const seconds = (performance.now() - this.began) / 1_000;
    if (this.missed) return null;

    let indexer = this.ownLast - this.ownBaseline;
    let database = 0;
    for (const tracked of this.containers.values()) {
      const used = cpuUsed(tracked);
      if (tracked.role === "database") database += used;
      else indexer += used;
    }
    return {
      seconds,
      cpuSeconds: { indexer, database: this.sawDatabase ? database : null },
      peakMemoryBytes: {
        indexer: this.peak.indexer,
        database: this.sawDatabase ? this.peak.database : null,
        total: this.peak.total,
      },
    };
  }

  /** Remove the group. Call once the tool's processes have exited. */
  close() {
    this.own.close();
  }

  /**
   * Look for the tool's containers. A look that fails may have missed one,
   * so the window then reports nothing rather than an undercount, and the
   * benchmark goes on.
   */
  private async discoverOrMiss(atStart: boolean) {
    try {
      await this.discover(atStart);
    } catch (error) {
      if (!this.missed) console.log(`  Could not look for the tool's containers: ${(error as Error).message}`);
      this.missed = true;
    }
  }

  /**
   * A container restarted under a new process. What it used so far is banked
   * and its cgroup found again, in case the restart put it somewhere new;
   * where the path is the same, this only moves the baseline to now.
   */
  private restarted(tracked: Tracked, pid: number) {
    const group = groupOfPid(pid);
    if (!group) return;
    let now: number;
    try {
      now = group.cpuSeconds();
    } catch {
      return;
    }
    tracked.banked = cpuUsed(tracked);
    tracked.group = group;
    tracked.pid = pid;
    tracked.baseline = now;
    tracked.last = now;
  }

  private async discover(atStart: boolean) {
    const since = this.options.since;
    for (const container of await listContainers()) {
      const known = this.containers.get(container.id);
      if (known) {
        if (known.pid !== container.pid && container.pid > 0) this.restarted(known, container.pid);
        continue;
      }
      const ours =
        container.created >= since ||
        (this.options.databasePort !== null &&
          container.hostPorts.includes(this.options.databasePort));
      if (!ours) continue;
      const group = groupOfPid(container.pid);
      if (!group) continue;
      let now: number;
      try {
        now = group.cpuSeconds();
      } catch {
        continue;
      }
      // A container already running when the window began is counted from
      // then. One that appeared later is counted whole: everything it used,
      // it used during the window, including before it was first seen.
      const baseline = atStart || container.created < this.beganAt ? now : 0;
      this.containers.set(container.id, {
        role: container.role,
        group,
        pid: container.pid,
        baseline,
        last: now,
        banked: 0,
      });
      if (container.role === "database") this.sawDatabase = true;
    }
  }

  private sample() {
    let indexer = 0;
    let database = 0;
    try {
      this.ownLast = this.own.group.cpuSeconds();
      indexer += this.own.group.workingSetBytes();
    } catch {}
    for (const tracked of this.containers.values()) {
      try {
        const now = tracked.group.cpuSeconds();
        // Lower than last time: the container restarted and its counter
        // started over. What it used up to the last reading is banked; what it
        // used between that reading and its exit is lost, at most one sample.
        if (now < tracked.last) {
          tracked.banked = cpuUsed(tracked);
          tracked.baseline = 0;
        }
        tracked.last = now;
        const bytes = tracked.group.workingSetBytes();
        if (tracked.role === "database") database += bytes;
        else indexer += bytes;
      } catch {
        // Removed since the last reading: its CPU is kept from then, and it
        // holds no memory any more.
      }
    }
    this.peak.indexer = Math.max(this.peak.indexer, indexer);
    this.peak.database = Math.max(this.peak.database, database);
    this.peak.total = Math.max(this.peak.total, indexer + database);
  }
}

let warned = false;
