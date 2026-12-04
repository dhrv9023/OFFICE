/*
 * Claims of change in an employee's own words (Phase 2.5 benchmark; shared with
 * the UI in Phase 2.6). A sentence such as "I created the task" is a claim; one
 * that is negated, hypothetical or about a proposal ("I proposed…", "it is
 * waiting for approval", "no tasks were created") is not. A claim proves
 * nothing: it is checked against the execution records.
 */

const NEGATION =
  /\b(no|not|never|none|nothing|unable|cannot|can't|couldn't|could not|failed|fail|denied|refused|rejected|waiting|pending|propos\w*|would|will|should|recommend\w*|suggest\w*|plan\w*|if|yet to)\b|n't\b/i;
// A field label ("**Assigned to:**") is not a claim; "has been created" and "being created" are.
const CLAIM =
  /\b(created|added|assigned|updated|have made|made the change|set up)\b(?![\s*_]*(?:to)?[\s*_]*:)/i;

/** Sentences in the employee's report that claim a change was made. */
export function claimedChanges(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => CLAIM.test(sentence) && !NEGATION.test(sentence));
}
