/**
 * The synthetic part of the seed data: a libcxx history long enough for the Dashboard and the Graph
 * to draw something meaningful, and the variety the UI has to handle.
 *
 * It continues the history of the real libcxx machines after their newest real commit, starting
 * from the values they measured there, with noise and a few deliberate changes (`EFFECTS`), which
 * the regressions it creates describe. A fleet of synthetic machines (`FLEET`) measures a few of
 * its commits too, so that the suite has as many machines as a busy instance. A release branch
 * (`RELEASE_BRANCH`) forks from it a few commits before its newest, so that the suite has a branch
 * besides the commits without one. Everything is derived from fixed seeds, so every run of the seed
 * tool submits exactly the same data.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import type { components } from '../client/src/api/schema.d.ts'

type Schemas = components['schemas']
export type Submission = Schemas['RunSubmission']
export type RegressionCreate = Schemas['RegressionCreate']
type ProfileDocument = Schemas['ProfileDocument']

// The real machines (see server/tests/data/libcxx/README.md).
export const LINUX = 'linux-x86_64-20260812'
export const MACOS = 'macos-26.5-arm64-20260812'
export const HARDENED = 'macos-26.5-arm64-hardenedfast-20260821'
const TRACKED = [LINUX, MACOS, HARDENED]

/** A configuration of the macOS machine kept out of the Dashboard: `tracked: false` (D5). */
export const UNTRACKED = 'macos-26.5-arm64-O3'

/** A synthetic machine of `FLEET`. */
interface FleetMachine {
  name: string
  /** The real machine whose values it measures, times `speed`. */
  like: string
  speed: number
  clockGhz: number
  fields: Record<string, string>
  /** How the web UI names it, if not by its name (D5). */
  displayName?: string
  /** False for a retired machine, kept for its history (D5). */
  tracked: boolean
  /** The synthetic commits it measured, each once. */
  commits: number[]
}

/**
 * Machines beyond the real ones, so that the suite has as many as a busy instance, which the pages
 * listing or picking machines have to handle. Each measured a few commits, never the tagged one
 * nor the last ten, so that the real machines stay the ones most recently measured. Some are
 * retired, and so untracked.
 */
const FLEET: FleetMachine[] = [
  {
    name: 'linux-x86_64-gcc15-20260812',
    like: LINUX,
    speed: 1.04,
    clockGhz: 3.0,
    fields: { hardware: 'AMD EPYC 9454', os: 'Ubuntu 24.04', compiler: 'gcc 15.1' },
    tracked: true,
    commits: [1, 9, 17, 25, 29],
  },
  {
    name: 'linux-x86_64-clang20-20260601',
    like: LINUX,
    speed: 1.02,
    clockGhz: 3.0,
    fields: { hardware: 'AMD EPYC 7763', os: 'Ubuntu 22.04', compiler: 'clang 20.1' },
    tracked: false,
    commits: [0, 4, 8],
  },
  {
    name: 'linux-aarch64-graviton4-20260812',
    like: MACOS,
    speed: 1.18,
    clockGhz: 2.8,
    fields: { hardware: 'AWS Graviton4', os: 'Amazon Linux 2023', compiler: 'clang 22.1' },
    tracked: true,
    commits: [2, 10, 18, 26],
  },
  {
    name: 'linux-aarch64-ampere-20260515',
    like: MACOS,
    speed: 1.35,
    clockGhz: 3.0,
    fields: { hardware: 'Ampere Altra', os: 'Ubuntu 22.04', compiler: 'clang 20.1' },
    tracked: false,
    commits: [0, 3, 6],
  },
  {
    name: 'macos-15.6-arm64-20260520',
    like: MACOS,
    speed: 1.08,
    clockGhz: 4.05,
    fields: { hardware: 'Apple M3', os: 'macOS 15.6', compiler: 'Apple clang 17.0' },
    tracked: false,
    commits: [1, 5],
  },
  {
    name: 'macos-26.5-x86_64-20260812',
    like: LINUX,
    speed: 0.92,
    clockGhz: 3.6,
    fields: { hardware: 'Intel Core i9-9980HK', os: 'macOS 26.5', compiler: 'Apple clang 21.0' },
    tracked: true,
    commits: [3, 11, 23, 28],
  },
  {
    name: 'windows-x86_64-clang-cl-20260812',
    // A display name holds what a name cannot, such as a '/' (I1).
    displayName: 'Windows / clang-cl',
    like: LINUX,
    speed: 1.12,
    clockGhz: 3.0,
    fields: { hardware: 'AMD EPYC 9454', os: 'Windows Server 2025', compiler: 'clang-cl 22.1' },
    tracked: true,
    commits: [4, 12, 20, 27],
  },
  {
    name: 'freebsd-x86_64-20260812',
    like: LINUX,
    speed: 1.06,
    clockGhz: 3.0,
    fields: { hardware: 'AMD EPYC 9454', os: 'FreeBSD 14.3', compiler: 'clang 19.1' },
    tracked: true,
    commits: [5, 13, 21],
  },
  {
    name: 'linux-x86_64-asan-20260812',
    displayName: 'Linux x86-64 (ASan)',
    like: LINUX,
    speed: 2.4,
    clockGhz: 3.0,
    fields: { hardware: 'AMD EPYC 9454', os: 'Ubuntu 24.04', compiler: 'clang 22.1, ASan' },
    tracked: true,
    commits: [6, 14, 22, 29],
  },
  {
    name: 'linux-riscv64-20260901',
    like: LINUX,
    speed: 3.1,
    clockGhz: 1.5,
    fields: { hardware: 'SiFive P550', os: 'Ubuntu 24.04', compiler: 'clang 22.1' },
    tracked: true,
    commits: [24, 28],
  },
  {
    name: 'linux-x86_64-modules-20260812',
    like: LINUX,
    speed: 0.98,
    clockGhz: 3.0,
    fields: { hardware: 'AMD EPYC 9454', os: 'Ubuntu 24.04', compiler: 'clang 22.1, modules' },
    tracked: true,
    commits: [7, 15, 23],
  },
]

const COMMITS = 40
/** The distance between the ordinals of consecutive synthetic commits. */
const ORDINAL_STEP = 37
const TAGGED_COMMIT = 19
export const TAG = 'seed-milestone'
/**
 * A release branch, forked after the synthetic commit `RELEASE_FORK`: its `k`th commit has the
 * fork's ordinal plus `k`, as `git rev-list --count` gives it, so that its ordinals fall between
 * those of the commits without a branch, without taking any of theirs. Its commits are not in
 * llvm-project, so their repository links lead nowhere.
 */
export const RELEASE_BRANCH = 'release/22.x'
const RELEASE_FORK = 33
const RELEASE_COMMITS = 6
/** The machines that measure the release branch. */
const RELEASE_MACHINES = [LINUX, MACOS]
/** Every test of the release branch is this much faster, so that its lines visibly differ. */
const RELEASE_FACTOR = 0.93

/** An ad-hoc A/B experiment on the newest commit: a commit with no ordinal (D1). */
export const EXPERIMENT = 'experiment-faster-format'

/**
 * The llvm-project `main` commits that the synthetic commits stand for, so that the suite
 * repository's links to them work: for each synthetic ordinal N, the one with N commits in its
 * history, with its subject. Generated in an llvm-project checkout, where main is linear after the
 * newest real commit, with `$LNT` the root of this repository:
 *
 *     base=45c41247f82e newest=554973 step=37 commits=40
 *     main=$(git rev-list --first-parent --reverse $base..origin/main)
 *     for i in $(seq 1 $commits); do
 *       n=$((newest + step * i))
 *       c=$(echo "$main" | sed -n "$((step * i))p")
 *       test "$(git rev-list --count $c)" = $n || echo "r$n: no such commit on main" >&2
 *       git log -1 --format=%s $c |
 *         jq -R --argjson n $n --arg c $c '{ordinal: $n, commit: $c, subject: .}'
 *     done | jq -s . > "$LNT/v5/tools/llvm-commits.json"
 *
 * `base` and `newest` are the newest real commit and its ordinal, `step` is `ORDINAL_STEP` and
 * `commits` is `COMMITS`.
 */
const LLVM_COMMITS: { ordinal: number; commit: string; subject: string }[] = JSON.parse(
  readFileSync(path.join(import.meta.dirname, 'llvm-commits.json'), 'utf8'),
)

/** The tagged commit's `commit_info`. */
export const TAGGED_INFO = LLVM_COMMITS[TAGGED_COMMIT].subject

/** A change to some tests' values from commit `from` on, until commit `until` (excluded). */
interface Effect {
  tests: RegExp
  machines?: string[]
  from: number
  until?: number
  factor: number
}

const FORMAT_TESTS = /^std::format\(/
const COPY_TESTS = /operator=\(const_Self&\)|::ctor\(const_Self&/
const PATH_TESTS = /^filesystem::path/
const SORT_TESTS = /make_heap|stable_sort/
const ALL_TESTS = /./

// Most change a few tests, which hardly moves a run's geomean; the one on every test of the
// hardened machine is the step that the Dashboard shows.
const EFFECTS: Effect[] = [
  { tests: PATH_TESTS, machines: [MACOS], from: 6, until: 9, factor: 1.25 },
  { tests: FORMAT_TESTS, from: 12, factor: 1.15 },
  { tests: ALL_TESTS, machines: [HARDENED], from: 22, factor: 1.06 },
  { tests: COPY_TESTS, machines: [LINUX], from: 26, factor: 1.1 },
  { tests: SORT_TESTS, from: 33, factor: 0.88 },
]

const NOISE = 0.015
const NOISY_TEST = 'dynamic_cast_(Chain,_1_level)'
const NOISY_TEST_NOISE = 0.06
const SAMPLES_PER_RUN = 3
const CLOCK_GHZ: Record<string, number> = {
  [LINUX]: 3.0,
  [MACOS]: 4.4,
  [HARDENED]: 4.4,
  [UNTRACKED]: 4.4,
  ...Object.fromEntries(FLEET.map((machine) => [machine.name, machine.clockGhz])),
}

/** A deterministic stream of numbers in [0, 1) (mulberry32), seeded by `name`. */
export function random(name: string): () => number {
  let state = createHash('sha256').update(name).digest().readUInt32LE(0)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A standard normal deviate (Box-Muller). */
export function gaussian(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand())
}

/** A UUID derived from `name`, in the standard format and marked as version 4. */
export function uuidFor(name: string): string {
  const h = createHash('sha256').update(name).digest('hex')
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)
  const groups = [h.slice(0, 8), h.slice(8, 12), `4${h.slice(13, 16)}`, variant + h.slice(17, 20)]
  return [...groups, h.slice(20, 32)].join('-')
}

/** `value` to 6 significant digits, as a harness would report it. */
export function round(value: number): number {
  return Number(value.toPrecision(6))
}

/**
 * Each tracked machine's mean `execution_time` per test at the newest real commit that has any,
 * and that commit's ordinal.
 */
function baselines(realRuns: Submission[]) {
  const measured = realRuns.filter((run) => run.tests.length > 0)
  const newest = Math.max(...measured.map((run) => run.commit.ordinal ?? 0))
  const tests = new Map<string, Map<string, number>>()
  for (const machine of TRACKED) {
    const runs = measured.filter(
      (run) => run.commit.ordinal === newest && run.machine.name === machine,
    )
    if (runs.length === 0) throw new Error(`No real libcxx runs of ${machine} to start from`)
    const values = new Map<string, number[]>()
    for (const test of runs.flatMap((run) => run.tests)) {
      const times = test.samples.map((sample) => sample.execution_time as number)
      values.set(test.name, [...(values.get(test.name) ?? []), ...times])
    }
    const mean = (v: number[]) => v.reduce((a, b) => a + b) / v.length
    tests.set(machine, new Map([...values].map(([test, v]) => [test, mean(v)])))
  }
  return { newest, tests }
}

/**
 * The test entries of one run of `machine`: each test's baseline, times `factor(test)`, plus noise.
 * There is deliberately no `peak_memory`, which no run ever reports, so that one Dashboard card has
 * no data at all.
 */
function testEntries(
  machine: string,
  tests: Map<string, number>,
  factor: (test: string) => number,
  seed: string,
): Submission['tests'] {
  return [...tests].map(([test, baseline]) => {
    const rand = random(`${seed}/${test}`)
    const noise = test === NOISY_TEST ? NOISY_TEST_NOISE : NOISE
    const level = baseline * factor(test)
    const value = level * (1 + 0.5 * noise * gaussian(rand))
    const times = Array.from(
      { length: SAMPLES_PER_RUN },
      () => value * (1 + noise * gaussian(rand)),
    )
    const hashed = random(test)
    const ipc = 1.5 + 2.5 * hashed()
    const rss = 1.5 + 38 * hashed()
    const clock = CLOCK_GHZ[machine]
    const instructions = round(level * clock * ipc * (1 + 0.002 * gaussian(rand)))
    const maxRss = round(rss * (1 + 0.01 * gaussian(rand)))
    return {
      name: test,
      samples: times.map((time) => ({
        execution_time: round(time),
        cycles: round(time * clock * (1 + 0.005 * gaussian(rand))),
        instructions,
        max_rss: maxRss,
      })),
    }
  })
}

function effectsAt(i: number, machine: string, test: string): number {
  return EFFECTS.filter(
    (effect) =>
      effect.tests.test(test) &&
      (effect.machines === undefined || effect.machines.includes(machine)) &&
      i >= effect.from &&
      (effect.until === undefined || i < effect.until),
  ).reduce((factor, effect) => factor * effect.factor, 1)
}

/** When run `run` at commit `i` was measured, `minutes` after the commit's first runs were. */
function measuredAt(i: number, run: number, minutes = 0): string {
  const time = Date.UTC(2026, 8, 1, 4, 25) + (i * 12 + run) * 3600_000 + minutes * 60_000
  return new Date(time).toISOString().slice(0, 19) + 'Z'
}

/** The synthetic runs to submit, in order, and the regressions to create once they are stored. */
export function libcxxSynthetic(realRuns: Submission[]): {
  runs: Submission[]
  regressions: RegressionCreate[]
} {
  const { newest, tests } = baselines(realRuns)
  const ordinalOf = (i: number) => newest + ORDINAL_STEP * (i + 1)
  if (
    LLVM_COMMITS.length !== COMMITS ||
    LLVM_COMMITS.some((commit, i) => commit.ordinal !== ordinalOf(i))
  ) {
    throw new Error('llvm-commits.json does not match the synthetic ordinals: regenerate it')
  }
  const commitOf = (i: number) => LLVM_COMMITS[i].commit
  const macosFields = realRuns.find((run) => run.machine.name === MACOS)?.machine.fields
  const runs: Submission[] = []

  /** Add a run of `machine`, measuring like `measured` does, times `factor`. */
  function addRun(
    machine: string,
    commit: Submission['commit'],
    seed: string,
    factor: (test: string) => number,
    options: {
      measured?: string
      profile?: { isa: Isa; speedup: number }
      measuredAt: string
      parameters?: Record<string, string>
      /** The machine as submitted, by name only unless given. */
      submitted?: Submission['machine']
    },
  ) {
    const entries = testEntries(machine, tests.get(options.measured ?? machine)!, factor, seed)
    if (options.profile) addProfiles(entries, options.profile.isa, options.profile.speedup, seed)
    runs.push({
      format_version: '5',
      uuid: uuidFor(seed),
      measured_at: options.measuredAt,
      machine: options.submitted ?? { name: machine },
      commit,
      run_parameters: options.parameters,
      tests: entries,
    })
  }

  for (let i = 0; i < COMMITS; i++) {
    const commit: Submission['commit'] = {
      value: commitOf(i),
      ordinal: ordinalOf(i),
      tag: i === TAGGED_COMMIT ? TAG : null,
      fields: {
        svn_revision: `r${ordinalOf(i)}`,
        commit_info: LLVM_COMMITS[i].subject,
      },
    }
    // Before the real machines, so that those stay the ones submitted and measured last.
    for (const fleet of FLEET.filter((machine) => machine.commits.includes(i))) {
      const factor = (test: string) => fleet.speed * effectsAt(i, fleet.name, test)
      addRun(fleet.name, commit, `libcxx/${fleet.name}/${i}`, factor, {
        measured: fleet.like,
        measuredAt: measuredAt(i, 0, -60),
        submitted: {
          name: fleet.name,
          display_name: fleet.displayName,
          tracked: fleet.tracked,
          fields: fleet.fields,
        },
      })
    }
    // The release branch's `i - RELEASE_FORK`th commit, if any: submitted after the fleet's runs,
    // and measured half an hour before the real machines' runs at `i`, so that those stay the ones
    // submitted and measured last.
    const k = i - RELEASE_FORK
    if (k >= 1 && k <= RELEASE_COMMITS) {
      const ordinal = ordinalOf(RELEASE_FORK) + k
      const release: Submission['commit'] = {
        value: createHash('sha1').update(`${RELEASE_BRANCH}/${k}`).digest('hex'),
        ordinal,
        branch: RELEASE_BRANCH,
        fields: {
          svn_revision: `r${ordinal}`,
          commit_info: `[${RELEASE_BRANCH}] Cherry-pick ${k} of ${RELEASE_COMMITS}`,
        },
      }
      for (const [index, machine] of RELEASE_MACHINES.entries()) {
        const factor = (test: string) => RELEASE_FACTOR * effectsAt(RELEASE_FORK, machine, test)
        addRun(machine, release, `libcxx/${machine}/${RELEASE_BRANCH}/${k}`, factor, {
          measuredAt: measuredAt(i, 0, index * 5 - 30),
        })
      }
    }
    // Some commits are measured twice, so that runs need aggregating.
    const repetitions = i % 5 === 0 ? 2 : 1
    const machines = [...TRACKED, ...(i >= COMMITS - 10 ? [UNTRACKED] : [])]
    for (const [index, machine] of machines.entries()) {
      // The untracked configuration builds with -O3: the macOS machine's values, a little faster.
      const measured = machine === UNTRACKED ? MACOS : machine
      const base = machine === UNTRACKED ? 0.94 : 1
      for (let run = 0; run < repetitions; run++) {
        const profiled = i === COMMITS - 1 && run === 0 && (machine === LINUX || machine === MACOS)
        const isa = machine === LINUX ? 'x86-64' : 'aarch64'
        const factor = (test: string) => base * effectsAt(i, measured, test)
        addRun(machine, commit, `libcxx/${machine}/${i}/${run}`, factor, {
          measured,
          profile: profiled ? { isa, speedup: 1 } : undefined,
          // A few minutes apart, so that no two machines were measured at the same instant.
          measuredAt: measuredAt(i, run, index * 5),
          submitted:
            machine === UNTRACKED
              ? { name: machine, tracked: false, fields: macosFields }
              : undefined,
        })
      }
    }
  }

  // The experiment: the newest commit's Linux build, with a faster std::format. Both of its runs
  // have profiles, which differ a little, as two measurements do: the second run's hottest function
  // is a little faster again.
  // Like a real experiment, it cleans up after itself once nothing has been submitted for it in a
  // while (O10), generously enough that a development database keeps it.
  const experiment: Submission['commit'] = {
    value: EXPERIMENT,
    delete_after_inactive_days: 365,
    fields: { commit_info: 'A/B experiment: a faster floating-point path for std::format' },
  }
  for (let run = 0; run < 2; run++) {
    const factor = (test: string) =>
      effectsAt(COMMITS - 1, LINUX, test) * (FORMAT_TESTS.test(test) ? 0.8 : 1)
    addRun(LINUX, experiment, `libcxx/${LINUX}/${EXPERIMENT}/${run}`, factor, {
      profile: { isa: 'x86-64', speedup: run === 0 ? 0.8 : 0.76 },
      measuredAt: measuredAt(COMMITS, run),
      parameters: { experiment: 'faster-format' },
    })
  }

  return { runs, regressions: regressions(tests, commitOf) }
}

function regressions(
  tests: Map<string, Map<string, number>>,
  commitOf: (i: number) => string,
): RegressionCreate[] {
  const matching = (pattern: RegExp, machine = LINUX) =>
    [...tests.get(machine)!.keys()].filter((test) => pattern.test(test))
  const indicators = (machines: string[], names: string[], metrics = ['execution_time']) =>
    machines.flatMap((machine) =>
      names.flatMap((test) => metrics.map((metric) => ({ machine, test, metric }))),
    )
  return [
    {
      uuid: uuidFor('libcxx/regression/format'),
      title: 'std::format slowdown',
      state: 'confirmed',
      commit: commitOf(12),
      bug: 'https://example.com/bugs/1001',
      // Markdown, as the Regression Detail page renders notes (DT4).
      notes: [
        'About 15% slower on every machine, std::format only.',
        '',
        '## Findings',
        '',
        '| Machine | Change |',
        '| :------ | -----: |',
        ...TRACKED.map((machine) => `| \`${machine}\` | +15% |`),
        '',
        '- [x] Reproduced locally[^quiet]',
        '- [ ] Fix under review: https://example.com/reviews/1001',
        '',
        '[^quiet]: On an otherwise idle machine, with the same flags.',
      ].join('\n'),
      indicators: indicators(TRACKED, matching(FORMAT_TESTS), ['execution_time', 'cycles']),
    },
    {
      uuid: uuidFor('libcxx/regression/hardened'),
      title: 'Everything slower in hardened mode',
      state: 'confirmed',
      commit: commitOf(22),
      notes: 'About 6% slower on every test, on the hardened machine only.',
      indicators: indicators([HARDENED], matching(ALL_TESTS, HARDENED)),
    },
    {
      uuid: uuidFor('libcxx/regression/copy'),
      title: 'Copy operations slower on Linux',
      state: 'detected',
      commit: commitOf(26),
      indicators: indicators([LINUX], matching(COPY_TESTS)),
    },
    {
      uuid: uuidFor('libcxx/regression/path'),
      title: 'filesystem::path construction regressed on macOS',
      state: 'fixed',
      commit: commitOf(6),
      notes: 'Back to its usual level three commits later.',
      indicators: indicators([MACOS], matching(PATH_TESTS, MACOS)),
    },
    {
      uuid: uuidFor('libcxx/regression/noise'),
      title: `${NOISY_TEST} jumps around`,
      state: 'false_positive',
      commit: commitOf(17),
      notes: 'This benchmark is noisy on every machine; the change is within its usual spread.',
      indicators: indicators(TRACKED, [NOISY_TEST]),
    },
    {
      uuid: uuidFor('libcxx/regression/hardening'),
      title: 'Hardening overhead in std::find_if',
      state: 'not_to_be_fixed',
      commit: commitOf(0),
      notes: 'The cost of the bounds checks that hardened mode adds. Expected.',
      indicators: indicators([HARDENED], matching(/^std::find_if/, HARDENED)),
    },
    {
      // No title, no commit and no indicators: the least a regression can be.
      uuid: uuidFor('libcxx/regression/untitled'),
      state: 'detected',
      notes: 'Spotted on the dashboard; not investigated yet.',
    },
  ]
}

// ---------------------------------------------------------------------------------------------
// Profiles (O7)
// ---------------------------------------------------------------------------------------------

type Isa = 'x86-64' | 'aarch64'

/** Instructions in one ISA, in llvm-objdump's style. `{target}` is a branch target. */
interface Code {
  base: number
  prologue: string[]
  body: string[]
  skip: string[]
  loop: string[]
  epilogue: string[]
}

const CODE: Record<Isa, Code> = {
  'x86-64': {
    base: 0x401000,
    prologue: ['push   rbp', 'mov    rbp, rsp', 'push   rbx', 'sub    rsp, 0x18'],
    body: [
      'mov    rax, qword ptr [rdi + 0x8]',
      'mov    ecx, dword ptr [rax + 4*rdx]',
      'add    ecx, esi',
      'imul   ecx, ecx, 0x2d',
      'mov    dword ptr [rbx + 4*rdx], ecx',
      'movsd  xmm0, qword ptr [rbp - 0x10]',
      'mulsd  xmm0, xmm1',
      'inc    rdx',
    ],
    skip: ['test   rax, rax', 'je     0x{target}'],
    loop: ['cmp    rdx, r8', 'jne    0x{target}'],
    epilogue: ['add    rsp, 0x18', 'pop    rbx', 'pop    rbp', 'ret'],
  },
  aarch64: {
    base: 0x100004000,
    prologue: ['stp    x29, x30, [sp, #-16]!', 'mov    x29, sp'],
    body: [
      'ldr    x8, [x0, #8]',
      'ldr    w9, [x8, x2, lsl #2]',
      'add    w9, w9, w1',
      'mul    w9, w9, w10',
      'str    w9, [x3, x2, lsl #2]',
      'fmul   d0, d0, d1',
      'ldrb   w8, [x0], #1',
      'add    x2, x2, #1',
    ],
    skip: ['cbz    x8, 0x{target}'],
    loop: ['cmp    x2, x4', 'b.ne   0x{target}'],
    epilogue: ['ldp    x29, x30, [sp], #16', 'ret'],
  },
}

/** One of the tests that carry a profile (see FUNCTIONS). */
export const PROFILED_TEST = 'std::stable_sort(vector<int>)_(heap)/8192'

/** The other test that carries a profile, and its hottest function (see FUNCTIONS). */
export const FORMAT_TEST = 'std::format(double)_(value:_-inf,_fmt:_{:0^17500_0})'
export const FORMAT_HOTTEST =
  'std::__1::__formatter::__format_floating_point<double, char>(double, context&)'

/**
 * The tests that carry a profile on the newest commit and in the experiment, with their
 * functions, hottest first: each one's share of the counters, and the length of its loop.
 */
const FUNCTIONS: Record<string, [name: string, share: number, body: number][]> = {
  [FORMAT_TEST]: [
    [FORMAT_HOTTEST, 0.52, 14],
    ['std::__1::__to_chars_floating_point<double>(char*, char*, double, chars_format)', 0.24, 10],
    ['std::__1::__formatter::__write_using_trailing_zeros<char>(char const*, char*)', 0.11, 6],
    // `/` in a function name: it is why function names travel in a query parameter (I1).
    ['std::__1::chrono::operator/<long long, nano, long>(duration const&, long)', 0.05, 3],
    ['memcpy', 0.04, 4],
    ['main', 0.01, 2],
  ],
  [PROFILED_TEST]: [
    ['std::__1::__stable_sort<_ClassicAlgPolicy, __less<>&, int*>(int*, int*, long)', 0.47, 12],
    ['std::__1::__merge_move_assign<_ClassicAlgPolicy, __less<>&, int*>(int*, int*)', 0.31, 10],
    ['std::__1::__insertion_sort<_ClassicAlgPolicy, __less<>&, int*>(int*, int*)', 0.12, 6],
    ['operator new(unsigned long)', 0.03, 3],
    ['main', 0.01, 2],
  ],
}

/** Each counter's total over the listed functions, before a function's `speedup`. */
const TOTALS = { cycles: 3.2e9, instructions: 7.4e9, 'branch-misses': 4.1e6 }
type Counter = keyof typeof TOTALS
const COUNTERS = Object.keys(TOTALS) as Counter[]

/** Give each profiled test among `entries` a profile; `speedup` scales the hottest function. */
function addProfiles(entries: Submission['tests'], isa: Isa, speedup: number, seed: string): void {
  for (const entry of entries) {
    if (entry.name in FUNCTIONS) {
      const document = profileOf(entry.name, isa, speedup, `${seed}/${entry.name}`)
      entry.profile = gzipSync(JSON.stringify(document)).toString('base64')
    }
  }
}

function profileOf(test: string, isa: Isa, speedup: number, seed: string): ProfileDocument {
  const rand = random(seed)
  const code = CODE[isa]
  const functions = FUNCTIONS[test].map(([name, share, bodyLength], f) => {
    // An entry block with an early exit, a loop, and an exit block.
    const body = Array.from({ length: bodyLength }, (_, j) => code.body[j % code.body.length])
    const texts = [...code.prologue, ...code.skip, ...body, ...code.loop, ...code.epilogue]
    const loopStart = code.prologue.length + code.skip.length
    const loopEnd = loopStart + body.length + code.loop.length
    let address = code.base + f * 0x1000
    const addresses = texts.map((_, j) => {
      const at = address
      address += isa === 'aarch64' ? 4 : 2 + ((j * 7) % 5)
      return at
    })
    const isBranch = (j: number) => j === loopStart - 1 || j === loopEnd - 1
    const weights: Record<Counter, number[]> = { cycles: [], instructions: [], 'branch-misses': [] }
    for (let j = 0; j < texts.length; j++) {
      const cycles = j >= loopStart && j < loopEnd ? 10 + 30 * rand() : 0.5 + rand()
      weights.cycles.push(cycles)
      weights.instructions.push(Math.sqrt(cycles))
      weights['branch-misses'].push(j === loopEnd - 1 ? 8 : isBranch(j) ? 2 : 0)
    }
    const scale = f === 0 ? share * speedup : share
    const counts = Object.fromEntries(
      COUNTERS.map((counter) => {
        const sum = weights[counter].reduce((a, b) => a + b, 0)
        const total = TOTALS[counter] * scale
        return [counter, weights[counter].map((weight) => Math.round((total * weight) / sum))]
      }),
    ) as Record<Counter, number[]>
    return {
      name,
      instructions: texts.map((text, j) => {
        const target = j === loopStart - 1 ? addresses[loopEnd] : addresses[loopStart]
        return {
          address: addresses[j],
          counters: Object.fromEntries(COUNTERS.map((counter) => [counter, counts[counter][j]])),
          text: text.replace('{target}', target.toString(16)),
        }
      }),
    }
  })
  // The top-level counters cover the whole program, including the functions not listed.
  const counters = Object.fromEntries(
    COUNTERS.map((counter) => {
      const listed = functions
        .flatMap((fn) => fn.instructions)
        .reduce((sum, instruction) => sum + instruction.counters[counter], 0)
      return [counter, Math.round(listed / 0.9)]
    }),
  )
  return { disassembly_format: 'llvm-objdump', counters, functions }
}
