/**
 * Populates an LNT v5 instance with development data, through its public REST API:
 *
 * - the `libcxx` project ("libc++"), with the `benchmarks` suite ("Microbenchmarks") and its real
 *   runs from server/tests/data/libcxx, the `header-sizes` suite, without runs, the `code-size`
 *   suite ("Code Size"), with a deterministic metric measured once per commit (see
 *   `codeSizeRuns`), and the `ab-experiments` suite ("A/B Experiments"), with a pull request whose
 *   runs declare their samples independent (see `abRuns`), and one whose benchmarks go to and from
 *   0 (see `abZeroRuns`);
 * - the `llvm` project ("LLVM"), with the `nts` suite and its real runs from server/tests/data/nts;
 * - the `swift` project, without a display name or suites;
 * - a synthetic history of `libcxx/benchmarks`, with regressions, profiles, machines beyond the
 *   real ones, and a release branch (see synthetic.ts);
 * - API keys of every scope, one of them revoked and some restricted to whole projects, single
 *   suites or both, for the Admin page to list. Their tokens are thrown away, so that nothing can
 *   authenticate with them.
 *
 *     node tools/seed.ts [--url URL] [--token TOKEN]
 *
 * `--url` defaults to the dev server, http://localhost:3000 unless `DEV_SERVER_PORT` in `.env`
 * moves it (see .env.example). The token needs `manage` scope covering everything to create the
 * projects and suites, `triage` for the regressions, and `admin` for the keys, which a token
 * without it skips; it defaults to `$LNT_SEED_TOKEN`. Without either, and only for the dev server,
 * an admin key is created for the dev database (the one in `.env`) with `lnt-v5 server create-key`.
 *
 * It never changes anything that exists: a project or a suite that is already there is left as it
 * is, only the missing suites of a project being added, and a key is created only under a name no
 * key has, revoked ones included. To seed a suite again, delete it first. The keys are seeded along
 * with a project or a suite, so that seeding an instance that has everything asks for no token, and
 * writes nothing.
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import createClient, { type Client } from 'openapi-fetch'
import type { components, paths } from '../client/src/api/schema.d.ts'
import type { SuiteRef } from '../client/src/api/suite-ref.ts'
import { gaussian, libcxxSynthetic, random, round, uuidFor, type Submission } from './synthetic.ts'
import { loadDotEnv, uv, V5 } from './uv.ts'

const DATA = path.join(V5, 'server', 'tests', 'data')

/** The dev server's URL, once `.env` is loaded. */
function devServer(): string {
  return `http://localhost:${process.env.DEV_SERVER_PORT || 3000}`
}

type Api = Client<paths>

type SuiteSchemaInput = components['schemas']['SuiteSchemaInput']

interface Suite {
  name: string
  display_name?: string
  /** The directory of server/tests/data holding the suite's schema and real runs, if it has any. */
  data?: string
  /** The suite's schema, but for its names, when it has no data. */
  schema?: Omit<SuiteSchemaInput, 'name' | 'display_name'>
  /** What to submit after the suite's real runs. */
  extra?: (api: Api, realRuns: Submission[]) => Promise<void>
}

interface Project {
  name: string
  display_name?: string
  suites: Suite[]
}

/** The seeded suite of the real libcxx runs and their synthetic history. */
export const BENCHMARKS: SuiteRef = { project: 'libcxx', suite: 'benchmarks' }

/** The seeded suite of the real nts runs. */
export const NTS: SuiteRef = { project: 'llvm', suite: 'nts' }

/** The seeded suite of a deterministic metric, measured once per commit. */
export const CODE_SIZE: SuiteRef = { project: 'libcxx', suite: 'code-size' }

/** The machine of `CODE_SIZE`. */
export const CODE_SIZE_MACHINE = 'linux-x86_64-clang'

/**
 * Each test's code size at each commit of `CODE_SIZE`, null where the commit did not measure it:
 * the cases an exact comparison of the first two commits has to handle (CP2 "Exact comparison"),
 * and those the chart draws off-scale (CP3). Pinned as a shadow over that comparison, the third
 * commit has off-scale points too, one of them where the first two compare to a finite bar (CP8).
 */
const CODE_SIZES: Record<string, (number | null)[]> = {
  'std::vector<int>::push_back': [1200, 1200, 1200],
  'std::sort<int*>': [4096, 3900, 3952],
  // Inlined everywhere at the third commit.
  'std::string::find': [800, 880, 0],
  // A change far below any margin, which an exact comparison still sees.
  'std::regex_match': [20000, 20010, 20010],
  // Optimized away, then back from nothing: both from or to a zero.
  'std::optional<int>::value': [64, 0, 0],
  'std::bit_cast<float>': [0, 32, 32],
  'std::monostate::operator==': [0, 0, 0],
  'std::any_cast<int>': [512, null, null],
  'std::flat_map<int,int>::find': [null, 2048, 2048],
}

/** The commits of `CODE_SIZE`, oldest first, by commit string: `r` followed by the ordinal. */
export const CODE_SIZE_COMMITS = ['r600000', 'r600100', 'r600200']

/**
 * The runs of `CODE_SIZE`: one per commit, a day apart, which measures each test's code size, and
 * the time it takes to compile, which is not deterministic, and so needs more runs to be classified.
 * A test without code takes no time to compile, so that the compile times go to and from 0 too.
 */
function codeSizeRuns(): Submission[] {
  return CODE_SIZE_COMMITS.map((commit, i) => ({
    format_version: '5',
    machine: { name: CODE_SIZE_MACHINE },
    commit: { value: commit, ordinal: Number(commit.slice(1)) },
    measured_at: new Date(Date.UTC(2026, 8, 1 + i, 12)).toISOString(),
    tests: Object.entries(CODE_SIZES).flatMap(([name, sizes]) => {
      const size = sizes[i]
      if (size === null) return []
      const compileTime = size === 0 ? 0 : 0.5 + size / 10000 + 0.01 * i
      return [{ name, samples: [{ code_size: size, compile_time: compileTime }] }]
    }),
  }))
}

/**
 * The seeded suite of A/B experiments: those of `AB_COMMITS`, whose runs mostly declare their
 * samples independent (O1), and those of `AB_ZERO_COMMITS`, whose runs do not.
 */
export const AB: SuiteRef = { project: 'libcxx', suite: 'ab-experiments' }

/** The machine of `AB`. */
export const AB_MACHINE = 'linux-x86_64-ab'

/**
 * The commits of `AB`, ad hoc ones without an ordinal (D1): a pull request's base, its first
 * revision, and its second.
 */
export const AB_COMMITS = { base: 'pr-1234-base', first: 'pr-1234', second: 'pr-1234-v2' }

/**
 * Each test of `AB`: its time at the base, the factor the pull request changes it by, and the
 * relative standard deviation of its samples. With 10 samples on each side, a change from the base
 * to the first revision is clear beyond the 5% margin, clearly within it, or straddles it.
 */
const AB_TESTS: Record<string, { time: number; change: number; noise: number }> = {
  'std::sort(vector<int>)/4096': { time: 2.1e-5, change: 0.8, noise: 0.01 },
  'std::find(vector<char>)/1024': { time: 3.2e-7, change: 0.88, noise: 0.01 },
  'std::map<int,int>::insert/1024': { time: 4.5e-5, change: 1.09, noise: 0.01 },
  'std::string::append/64': { time: 1.1e-8, change: 1.15, noise: 0.015 },
  'std::vector<int>::push_back/1024': { time: 1.8e-6, change: 1, noise: 0.005 },
  'std::unordered_map<int,int>::find/1024': { time: 9e-9, change: 1, noise: 0.005 },
  'std::to_chars(int)/1': { time: 4e-8, change: 1.04, noise: 0.05 },
  'std::stable_sort(vector<int>)/8192': { time: 3e-4, change: 1, noise: 0.08 },
}

/**
 * The commits of a second pull request measured on `AB`, ad hoc ones too: its base, and its only
 * revision.
 */
export const AB_ZERO_COMMITS = { base: 'pr-5678-base', change: 'pr-5678' }

/**
 * Each test of `AB_ZERO_COMMITS`: its time at the base and at the pull request, either the value of
 * each run, or a time which they vary around by 1%, 0 for a benchmark the compiler optimizes away.
 * With a run of 0, a test is compared from the interval of its difference (CP2): with 5 runs on
 * each side, from or to 0 entirely, or with a single run of 0 among others, the change is clear, or
 * not, at any confidence.
 */
const AB_ZERO_TESTS: Record<string, { base: number | number[]; change: number | number[] }> = {
  // The pull request keeps the compiler from optimizing the benchmark away.
  'std::fill_n(char*)/64': { base: 0, change: 2e-9 },
  // It lets the compiler see that clearing a vector of int destroys nothing.
  'std::vector<int>::clear/1024': { base: 5e-9, change: 0 },
  'std::destroy(int*)/1024': { base: 0, change: 0 },
  // Below the clock's resolution: most runs read 0, or a tick, and one more.
  'std::uninitialized_default_construct(int*)/1024': { base: 0, change: [0, 0, 1e-9, 1e-9, 6e-9] },
  // Optimized away by one of the base's builds, but not the others: doubled, then by about 4%.
  'std::iota(int*)/1024': { base: [0, 5e-9, 5e-9, 5e-9, 5e-9], change: 1e-8 },
  'std::count(int*)/1024': { base: [0, 5e-9, 5e-9, 5e-9, 5e-9], change: 5.2e-9 },
  'std::vector<int>::push_back/1024': { base: 1.8e-6, change: 1.8e-6 },
}

/**
 * The runs of `AB_ZERO_COMMITS`: 5 at the base and 5 at the pull request, interleaved, each
 * measuring each test once, so that whether they declare their samples independent makes no
 * difference, which they do not.
 */
function abZeroRuns(): Submission[] {
  return Array.from({ length: 10 }, (_, i) => {
    const commit = i % 2 === 0 ? AB_ZERO_COMMITS.base : AB_ZERO_COMMITS.change
    const run = Math.floor(i / 2)
    return abRun(commit, i, 11, false, (rand) =>
      Object.entries(AB_ZERO_TESTS).map(([name, times]) => {
        const time = commit === AB_ZERO_COMMITS.base ? times.base : times.change
        const value = Array.isArray(time) ? time[run] : time * Math.exp(0.01 * gaussian(rand))
        return { name, samples: [{ execution_time: round(value) }] }
      }),
    )
  })
}

/**
 * The `i`th run of `AB`, at `commit`, measured on the `day`th of September 2026, `i` seconds after
 * noon, whose `tests` come from a random stream of its own.
 */
function abRun(
  commit: string,
  i: number,
  day: number,
  independent: boolean,
  tests: (rand: () => number) => Submission['tests'],
): Submission {
  const key = `ab/${commit}/${i}`
  return {
    format_version: '5',
    uuid: uuidFor(key),
    measured_at: new Date(Date.UTC(2026, 8, day, 12, 0, i)).toISOString(),
    independent_samples: independent,
    machine: { name: AB_MACHINE, tracked: false },
    commit: { value: commit, delete_after_inactive_days: 365 },
    tests: tests(random(key)),
  }
}

/**
 * The runs of `AB`, measured on the same day, each repetition in a process of its own, interleaved
 * with the other side's: one at the base and one at the first revision, each with 10 samples per
 * test, which both declare independent, so that they compare with a CI from one run per side (CP2
 * "Replicates"). The second revision has two runs: one such, and one from a harness repeating each
 * test 3 times in one process, which does not declare them, so that its samples are not used.
 */
function abRuns(): Submission[] {
  const runs = [
    { commit: AB_COMMITS.base, samples: 10, independent: true },
    { commit: AB_COMMITS.first, samples: 10, independent: true },
    { commit: AB_COMMITS.second, samples: 10, independent: true },
    { commit: AB_COMMITS.second, samples: 3, independent: false },
  ]
  return runs.map(({ commit, samples, independent }, i) => {
    const changed = commit !== AB_COMMITS.base
    return abRun(commit, i, 10, independent, (rand) =>
      Object.entries(AB_TESTS).map(([name, { time, change, noise }]) => ({
        name,
        samples: Array.from({ length: samples }, () => ({
          execution_time: round(time * (changed ? change : 1) * Math.exp(noise * gaussian(rand))),
        })),
      })),
    )
  })
}

// In the order they are created in, which is the order the instance lists them in (D7): the suite
// with runs first.
export const PROJECTS: Project[] = [
  {
    name: 'libcxx',
    display_name: 'libc++',
    suites: [
      {
        name: 'benchmarks',
        display_name: 'Microbenchmarks',
        data: 'libcxx',
        async extra(api, realRuns) {
          const { runs, regressions } = libcxxSynthetic(realRuns)
          await submitAll(api, BENCHMARKS, runs)
          const params = { path: BENCHMARKS }
          for (const body of regressions) {
            const path = '/api/projects/{project}/suites/{suite}/regressions'
            check(await api.POST(path, { params, body }))
          }
        },
      },
      {
        // A suite without runs, nor a display name.
        name: 'header-sizes',
        schema: {
          metrics: [
            {
              name: 'preprocessed_size',
              type: 'integer',
              display_name: 'Preprocessed Size',
              unit: 'bytes',
              unit_abbrev: 'B',
              dashboard: true,
            },
          ],
          machine_fields: [],
          commit_fields: [],
        },
      },
      {
        name: 'code-size',
        display_name: 'Code Size',
        schema: {
          metrics: [
            {
              name: 'code_size',
              type: 'integer',
              display_name: 'Code Size',
              unit: 'bytes',
              unit_abbrev: 'B',
              deterministic: true,
            },
            {
              name: 'compile_time',
              type: 'real',
              display_name: 'Compile Time',
              unit: 'seconds',
              unit_abbrev: 's',
            },
          ],
          machine_fields: [],
          commit_fields: [],
        },
        async extra(api) {
          await submitAll(api, CODE_SIZE, codeSizeRuns())
        },
      },
      {
        name: 'ab-experiments',
        display_name: 'A/B Experiments',
        schema: {
          metrics: [
            {
              name: 'execution_time',
              type: 'real',
              display_name: 'Execution Time',
              unit: 'seconds',
              unit_abbrev: 's',
            },
          ],
          machine_fields: [],
          commit_fields: [],
        },
        async extra(api) {
          await submitAll(api, AB, [...abRuns(), ...abZeroRuns()])
        },
      },
    ],
  },
  { name: 'llvm', display_name: 'LLVM', suites: [{ name: 'nts', data: 'nts' }] },
  // A project without a display name, nor suites.
  { name: 'swift', suites: [] },
]

/**
 * The keys to seed, each never used: the Admin page shows every scope, a revoked key, and keys
 * restricted to whole projects, single suites or both. Those are created after the projects and
 * suites, since a key can only be restricted to projects and suites that exist.
 */
export const KEYS: {
  name: string
  scope: components['schemas']['KeyScope']
  // The response's type, rather than the request's, so that it compares with what the API lists.
  restricted_to?: components['schemas']['RestrictionEntry'][]
  revoked?: true
}[] = [
  { name: 'ci-submitter', scope: 'submit' },
  { name: 'triage-bot', scope: 'triage' },
  { name: 'release-manager', scope: 'manage' },
  { name: 'ops-admin', scope: 'admin' },
  { name: 'retired-bot', scope: 'submit', revoked: true },
  { name: 'libcxx-submitter', scope: 'submit', restricted_to: [BENCHMARKS] },
  { name: 'perf-triager', scope: 'triage', restricted_to: [BENCHMARKS, NTS] },
  { name: 'nts-maintainer', scope: 'manage', restricted_to: [NTS] },
  {
    name: 'libcxx-maintainer',
    scope: 'manage',
    restricted_to: [{ project: 'libcxx', suite: null }],
  },
  // A project without suites: it covers those created in it later.
  { name: 'swift-submitter', scope: 'submit', restricted_to: [{ project: 'swift', suite: null }] },
  { name: 'perf-lead', scope: 'triage', restricted_to: [{ project: 'libcxx', suite: null }, NTS] },
]

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Throw unless the API call succeeded. */
function check({ response, error }: { response: Response; error?: unknown }): void {
  if (!response.ok) {
    throw new Error(`${response.url}: HTTP ${response.status}: ${JSON.stringify(error)}`)
  }
}

/** The real runs in the directory `data` of server/tests/data, oldest commit first. */
function realRuns(data: string): Submission[] {
  const directory = path.join(DATA, data, 'runs')
  return readdirSync(directory)
    .sort()
    .map((file) => readJson(path.join(directory, file)) as Submission)
    .sort((a, b) => (a.commit.ordinal ?? 0) - (b.commit.ordinal ?? 0))
}

async function submitAll(api: Api, suite: SuiteRef, runs: Submission[]): Promise<void> {
  // One at a time, so that commits are first seen, and runs submitted, in a reproducible order.
  // Compressed, as O1 encourages, so that the end-to-end tests, which seed with this, submit runs
  // the way real clients should.
  const params = { path: suite }
  const headers = { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }
  const bodySerializer = (body: Submission) => gzipSync(JSON.stringify(body))
  for (const body of runs) {
    check(
      await api.POST('/api/projects/{project}/suites/{suite}/runs', {
        params,
        body,
        headers,
        bodySerializer,
      }),
    )
  }
}

/** The schema of `suite`, with its names. */
function schemaOf(suite: Suite): SuiteSchemaInput {
  const schema = suite.data
    ? (readJson(path.join(DATA, suite.data, 'schema.json')) as SuiteSchemaInput)
    : suite.schema!
  return { ...schema, name: suite.name, display_name: suite.display_name ?? null }
}

async function populate(api: Api, url: string, project: string, suite: Suite): Promise<void> {
  const params = { path: { project } }
  check(await api.POST('/api/projects/{project}/suites', { params, body: schemaOf(suite) }))
  try {
    const runs = suite.data ? realRuns(suite.data) : []
    await submitAll(api, { project, suite: suite.name }, runs)
    await suite.extra?.(api, runs)
  } catch (error) {
    // Otherwise every later seed would skip the suite, because it exists.
    throw new Error(
      `${messageOf(error)}\nThe suite '${project}/${suite.name}' was left incomplete. To seed it ` +
        `again, delete it first: DELETE ${url}/api/projects/${project}/suites/${suite.name}` +
        '?confirm=true',
      { cause: error },
    )
  }
}

export interface SeedOptions {
  /** Where the server is, e.g. `http://localhost:3000`. */
  url: string
  /** The token to write with. Only asked for if there is anything to seed. */
  token: () => string
  log?: (message: string) => void
}

/**
 * Seed every project and suite that does not exist yet; return the names of the projects created,
 * and the full names (`{project}/{suite}`) of the suites seeded and skipped.
 */
export async function seed({ url, token, log = console.log }: SeedOptions) {
  const anonymous = createClient<paths>({ baseUrl: url })
  const listed = await anonymous.GET('/api/projects')
  check(listed)
  const existing = new Map(listed.data!.items.map((project) => [project.name, project]))
  const created: string[] = []
  const missing: { project: string; suite: Suite }[] = []
  const skipped: string[] = []
  for (const project of PROJECTS) {
    const held = existing.get(project.name)
    if (held === undefined) created.push(project.name)
    for (const suite of project.suites) {
      if (held?.suites.some((schema) => schema.name === suite.name)) {
        skipped.push(`${project.name}/${suite.name}`)
        log(`Suite '${project.name}/${suite.name}' already exists; leaving it alone.`)
      } else {
        missing.push({ project: project.name, suite })
      }
    }
  }
  if (created.length > 0 || missing.length > 0) {
    const headers = { Authorization: `Bearer ${token()}` }
    const api = createClient<paths>({ baseUrl: url, headers })
    for (const project of PROJECTS.filter((entry) => created.includes(entry.name))) {
      const body = { name: project.name, display_name: project.display_name ?? null }
      check(await api.POST('/api/projects', { body }))
      log(`Created project '${project.name}'.`)
    }
    for (const { project, suite } of missing) {
      const started = Date.now()
      await populate(api, url, project, suite)
      const seconds = ((Date.now() - started) / 1000).toFixed(1)
      log(`Seeded suite '${project}/${suite.name}' in ${seconds}s.`)
    }
    await seedKeys(api, log)
  }
  return {
    created,
    seeded: missing.map(({ project, suite }) => `${project}/${suite.name}`),
    skipped,
  }
}

/** Create the keys of `KEYS` that no key is named after, if `api`'s token has `admin` scope. */
async function seedKeys(api: Api, log: (message: string) => void): Promise<void> {
  const auth = await api.GET('/api/auth')
  check(auth)
  if (auth.data?.key?.scope !== 'admin') {
    log('Skipping the API keys, which seeding needs a token with admin scope for.')
    return
  }
  const listed = await api.GET('/api/admin/api-keys')
  check(listed)
  const existing = new Set(listed.data!.items.map((key) => key.name))
  const wanted = KEYS.filter((key) => !existing.has(key.name))
  for (const { name, scope, restricted_to, revoked } of wanted) {
    const created = await api.POST('/api/admin/api-keys', { body: { name, scope, restricted_to } })
    check(created)
    if (revoked) {
      const params = { path: { prefix: created.data!.prefix } }
      check(await api.DELETE('/api/admin/api-keys/{prefix}', { params }))
    }
  }
}

/**
 * The token to seed `url` with. Only the dev server's database is known, the one in `.env`, so a
 * key is only created for that one: for any other server, the token has to be given.
 */
function tokenFor(url: string, given: string | undefined): string {
  if (given !== undefined) return given
  if (url !== devServer()) {
    throw new Error(`Seeding ${url} needs a token: pass --token, or set LNT_SEED_TOKEN.`)
  }
  console.log('Creating an admin key named "seed" for the database in .env.')
  const args = ['lnt-v5', 'server', 'create-key', '--name', 'seed', '--scope', 'admin']
  return uv(['--env-file', '.env', ...args]).trim()
}

if (import.meta.main) {
  // Here rather than at the top, so that importing `seed`, as the end-to-end tests do, does not
  // load .env.
  loadDotEnv()
  const { values } = parseArgs({
    options: { url: { type: 'string', default: devServer() }, token: { type: 'string' } },
  })
  const url = values.url.replace(/\/$/, '')
  try {
    await seed({ url, token: () => tokenFor(url, values.token ?? process.env.LNT_SEED_TOKEN) })
  } catch (error) {
    console.error(`seed: ${messageOf(error)}`)
    if (error instanceof TypeError) {
      console.error(`Is the server running at ${url}? Start it with \`npm run dev\`.`)
    }
    process.exitCode = 1
  }
}
