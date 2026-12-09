/** What can be said about a failure of unknown type: its tag and its message. Shared by the Outbox and the Promise API. */
import { Predicate } from "effect"

/** The `_tag` of a tagged error, when `error` has a string one. */
export const tagOf = (error: unknown): string | undefined =>
  Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : undefined

/** The `message` of an error, when `error` has a string one. */
export const messageOf = (error: unknown): string | undefined =>
  Predicate.hasProperty(error, "message") && Predicate.isString(error.message) ? error.message : undefined

/** `Tag: message`, or whichever of the two exists, or the value as text. */
export const describeError = (error: unknown): string => {
  const tag = tagOf(error)
  const message = messageOf(error)
  return tag !== undefined && message !== undefined ? `${tag}: ${message}` : message ?? tag ?? String(error)
}
