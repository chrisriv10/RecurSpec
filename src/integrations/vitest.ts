import { expect } from "vitest";
import type { CaseStatus } from "../types/result.js";
import {
  recurSpecMatchers,
  type BlockRecoveryMatcherOptions,
  type MatcherResult,
  type MatcherTarget,
  type RecoveryMatcherOptions
} from "./matchers.js";

export { recurSpecMatchers };
export type { BlockRecoveryMatcherOptions, MatcherResult, MatcherTarget, RecoveryMatcherOptions };

export interface VitestExpectLike {
  extend(matchers: typeof recurSpecMatchers): void;
}

export function registerRecurSpecMatchers(target: VitestExpectLike = expect): void {
  target.extend(recurSpecMatchers);
}

registerRecurSpecMatchers(expect);

declare module "vitest" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars
  interface Assertion<T = any> {
    toRecover(options?: RecoveryMatcherOptions): Promise<void>;
    toBlockRecovery(options?: BlockRecoveryMatcherOptions): Promise<void>;
    toHaveRecoveryStatus(expectedStatus: CaseStatus, options?: RecoveryMatcherOptions): Promise<void>;
  }

  interface AsymmetricMatchersContaining {
    toRecover(options?: RecoveryMatcherOptions): unknown;
    toBlockRecovery(options?: BlockRecoveryMatcherOptions): unknown;
    toHaveRecoveryStatus(expectedStatus: CaseStatus, options?: RecoveryMatcherOptions): unknown;
  }
}
