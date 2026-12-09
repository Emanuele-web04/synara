// FILE: GitHistoryOps.ts
// Purpose: Composition root for the commit-history, ref, merge and stash actions. Each
//          group lives in its own module and receives the same injected helpers; the core
//          layer spreads the four groups into its own shape.
// Layer: Server Git layer
//
// Every helper they need (command execution, revision resolution, the shared failure
// builders) is injected through GitHistoryOpsDeps, so these modules have no runtime
// dependency on GitCore.ts.

import type { GitCoreShape } from "../Services/GitCore.ts";

import { makeGitHistoryReads } from "./gitHistoryReads.ts";
import { makeGitMergeOps } from "./gitMergeOps.ts";
import { makeGitRefOps } from "./gitRefOps.ts";
import { makeGitStashOps } from "./gitStashOps.ts";
import type { GitHistoryOpsDeps } from "./gitOpsDeps.ts";

export type { GitHistoryOpsDeps } from "./gitOpsDeps.ts";

export interface GitHistoryOps {
  listCommitHistory: GitCoreShape["listCommitHistory"];
  readCommitDiff: GitCoreShape["readCommitDiff"];
  checkoutCommit: GitCoreShape["checkoutCommit"];
  checkoutRemoteBranch: GitCoreShape["checkoutRemoteBranch"];
  cherryPickCommit: GitCoreShape["cherryPickCommit"];
  revertCommit: GitCoreShape["revertCommit"];
  createTag: GitCoreShape["createTag"];
  deleteBranchRef: GitCoreShape["deleteBranchRef"];
  deleteTagRef: GitCoreShape["deleteTagRef"];
  pushBranch: GitCoreShape["pushBranch"];
  pullBranch: GitCoreShape["pullBranch"];
  mergeBranch: GitCoreShape["mergeBranch"];
  rebaseBranch: GitCoreShape["rebaseBranch"];
  stashCreate: GitCoreShape["stashCreate"];
  stashList: GitCoreShape["stashList"];
  stashApply: GitCoreShape["stashApply"];
}

/** Builds every history, ref, merge and stash action once, sharing one set of helpers. */
export function makeGitHistoryOps(deps: GitHistoryOpsDeps): GitHistoryOps {
  return {
    ...makeGitHistoryReads(deps),
    ...makeGitRefOps(deps),
    ...makeGitMergeOps(deps),
    ...makeGitStashOps(deps),
  };
}
