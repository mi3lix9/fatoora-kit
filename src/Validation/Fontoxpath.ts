/**
 * fontoxpath ships CommonJS (`main`) and ESM (`module`) builds. Node's native ESM loader
 * only exposes the CommonJS build as `default`, bundlers expose named exports; this works in both.
 */
import * as fx from "fontoxpath"

const api: typeof fx = (fx as unknown as { readonly default?: typeof fx }).default ?? fx

export const evaluateXPath = api.evaluateXPath
export const evaluateXPathToNodes = api.evaluateXPathToNodes
export const registerCustomXPathFunction = api.registerCustomXPathFunction
