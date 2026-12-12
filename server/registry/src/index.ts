export { createRegistryAjv, collectOaeKeywords } from "./ajv.ts";
export {
  actualBump,
  bumpSatisfies,
  diffSchemas,
  maxBump,
  requiredBump,
  type BumpLevel,
  type DiffResult,
} from "./compat.ts";
export { lintRegistry, type LintIssue, type LintResult } from "./lint.ts";
export {
  loadRegistry,
  type CompiledRegistry,
  type CoreValidationResult,
  type LoadRegistryOptions,
  type RegistryPrivacyPolicy,
  type TrackValidationResult,
} from "./loader.ts";
export {
  CORE_CALLS,
  lockRegistry,
  readLock,
  sha256File,
  writeLock,
  type LockResult,
  type RegistryLock,
} from "./lock.ts";
export {
  compareSemver,
  loadPlan,
  parsePlan,
  parseSemver,
  schemaUri,
  uriToRelPath,
  type Plan,
  type PlanEvent,
  type PlanVersion,
  type Semver,
  type UnplannedMode,
  type VersionStatus,
} from "./plan.ts";
export { runCli, type CliIo } from "./cli.ts";
