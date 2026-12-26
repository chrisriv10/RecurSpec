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

export interface JestExpectLike {
  extend(matchers: typeof recurSpecMatchers): void;
}

export function registerRecurSpecMatchers(expectImpl?: JestExpectLike): void {
  const target = expectImpl ?? (globalThis as { expect?: JestExpectLike }).expect;
  if (!target || typeof target.extend !== "function") {
    throw new Error(
      "Could not find Jest `expect.extend`. Pass Jest's `expect` to registerRecurSpecMatchers(expect)."
    );
  }
  target.extend(recurSpecMatchers);
}

const globalExpect = (globalThis as { expect?: JestExpectLike }).expect;
if (globalExpect && typeof globalExpect.extend === "function") {
  globalExpect.extend(recurSpecMatchers);
}

/* eslint-disable @typescript-eslint/no-namespace, @typescript-eslint/no-unused-vars, @typescript-eslint/no-empty-object-type */
declare global {
  namespace jest {
    interface Matchers<R, T = {}> {
      toRecover(options?: RecoveryMatcherOptions): Promise<R>;
      toBlockRecovery(options?: BlockRecoveryMatcherOptions): Promise<R>;
      toHaveRecoveryStatus(expectedStatus: CaseStatus, options?: RecoveryMatcherOptions): Promise<R>;
    }
  }
}
/* eslint-enable @typescript-eslint/no-namespace, @typescript-eslint/no-unused-vars, @typescript-eslint/no-empty-object-type */
