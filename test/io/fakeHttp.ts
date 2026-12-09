/**
 * In-process fake FATOORA: an `HttpClient` built from a handler. Records every
 * request (method, url, lower-cased headers, decoded JSON body).
 */
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http"

export interface Recorded {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

export interface Reply {
  readonly status: number
  /** String is sent as is, anything else as JSON. */
  readonly body?: unknown
}

export type Handler = (request: Recorded, attempt: number) => Reply | "transport-error" | "hang"

const decode = (body: { readonly _tag: string }): unknown => {
  if (body._tag === "Uint8Array") {
    const text = new TextDecoder().decode((body as unknown as { body: Uint8Array }).body)
    return text === "" ? undefined : JSON.parse(text)
  }
  return undefined
}

export const fakeHttp = (handler: Handler) => {
  const requests: Array<Recorded> = []
  const client = HttpClient.make((request) =>
    Effect.gen(function*() {
      const recorded: Recorded = {
        method: request.method,
        url: request.url,
        headers: { ...request.headers } as Record<string, string>,
        body: decode(request.body)
      }
      requests.push(recorded)
      const reply = handler(recorded, requests.length)
      if (reply === "transport-error") {
        return yield* new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: "connection refused" })
        })
      }
      if (reply === "hang") return yield* Effect.never
      const text = reply.body === undefined ? "" : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body)
      return HttpClientResponse.fromWeb(
        request,
        new Response(text, { status: reply.status, headers: { "content-type": "application/json" } })
      )
    })
  )
  return { requests, layer: Layer.succeed(HttpClient.HttpClient, client) }
}
