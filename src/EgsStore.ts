/**
 * Where EGS records (keys, CSIDs, ICV/PIH chain) live. Swap the layer to move
 * from memory to a file, a SQL database, or your own tables.
 *
 * CONTRACT FILE: the interface is fixed; layers are implemented in
 * `src/EgsStore/*` (memory, file, sql) and re-exported here.
 */
import { Context, type Effect, type Option } from "effect"
import type { EgsNotFound, EgsStoreError } from "./Errors.js"
import type { ChainHead, Record } from "./Egs/Record.js"

export interface ListFilter {
  readonly vatNumber?: string
  readonly env?: Record["env"]
}

export interface Interface {
  readonly get: (id: string) => Effect.Effect<Option.Option<Record>, EgsStoreError>
  /** Insert or replace. Implementations must reject a stale `version` (optimistic lock). */
  readonly save: (record: Record) => Effect.Effect<void, EgsStoreError>
  readonly list: (filter?: ListFilter) => Effect.Effect<ReadonlyArray<Record>, EgsStoreError>
  readonly remove: (id: string) => Effect.Effect<void, EgsStoreError>
  /**
   * Atomically read the chain head, run `f`, and store the head `f` returns.
   * Concurrent calls for the same id MUST be serialized (row lock /
   * transaction / mutex) so no two invoices share an ICV. If `f` fails, the
   * head is unchanged.
   */
  readonly advance: <A, E, R>(
    id: string,
    f: (head: ChainHead) => Effect.Effect<{ readonly value: A; readonly head: ChainHead }, E, R>
  ) => Effect.Effect<A, E | EgsStoreError | EgsNotFound, R>
}

export class EgsStore extends Context.Service<EgsStore, Interface>()("zatca-effect/EgsStore") {}
