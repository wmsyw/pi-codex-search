import type { SearchProvider } from "./types";

/** The model every search request runs on, regardless of the active chat model. */
const SEARCH_MODEL_ID = "gpt-6-luna";

type UnknownRecord = Record<string, unknown>;

type ActiveModel = UnknownRecord & {
 api?: unknown;
 id?: unknown;
 provider?: unknown;
 baseUrl?: unknown;
 headers?: unknown;
};

type ProviderAuth = UnknownRecord & {
 auth?: unknown;
 apiKey?: unknown;
 key?: unknown;
 headers?: unknown;
 baseUrl?: unknown;
};

type ApiKeyAndHeadersResult = UnknownRecord & {
 ok?: unknown;
 apiKey?: unknown;
 key?: unknown;
 headers?: unknown;
 baseUrl?: unknown;
 error?: unknown;
};

type ModelRegistry = UnknownRecord & {
 getProviderAuth?: (provider: string) => ProviderAuth | undefined | Promise<ProviderAuth | undefined>;
 getApiKeyAndHeaders?: (model: ActiveModel) => ApiKeyAndHeadersResult | Promise<ApiKeyAndHeadersResult>;
 getApiKey?: (
  model: ActiveModel,
  sessionId?: undefined,
  options?: { signal?: AbortSignal },
 ) => unknown | Promise<unknown>;
 resolveModelHeaders?: (model: ActiveModel, signal?: AbortSignal) => unknown | Promise<unknown>;
 /** Pi / OMP registry: sync catalog reads. */
 getAvailable?: () => unknown[] | undefined;
 getAll?: () => unknown[] | undefined;
};

type ExtensionContext = UnknownRecord & {
 model?: unknown;
 models?: unknown;
 modelRegistry?: unknown;
};

function isRecord(value: unknown): value is UnknownRecord {
 return typeof value === "object" && value !== null;
}

function nonemptyString(value: unknown): string | undefined {
 if (typeof value !== "string") return undefined;
 const trimmed = value.trim();
 return trimmed.length > 0 ? trimmed : undefined;
}

function applyHeaders(headers: Record<string, string>, value: unknown, source: string): void {
 if (value === undefined || value === null) return;
 if (!isRecord(value)) {
  throw new Error(`Provider credentials resolution failure: ${source} headers are not an object`);
 }

 for (const [name, headerValue] of Object.entries(value)) {
  const normalizedName = name.toLowerCase();
  if (headerValue === null) {
   delete headers[normalizedName];
  } else if (typeof headerValue === "string") {
   headers[normalizedName] = headerValue;
  } else {
   throw new Error(
    `Provider credentials resolution failure: ${source} header ${JSON.stringify(name)} is not a string`,
   );
  }
 }
}

function isAbortError(error: unknown): error is { name: "AbortError" } {
 return isRecord(error) && error.name === "AbortError";
}

function credentialsError(provider: string, stage: string): Error {
 return new Error(`Provider credentials resolution failure for ${JSON.stringify(provider)} during ${stage}`);
}

async function resolveCredentials<T>(
 provider: string,
 stage: string,
 signal: AbortSignal | undefined,
 resolve: () => T | Promise<T>,
): Promise<T> {
 signal?.throwIfAborted();
 try {
  const result = await resolve();
  signal?.throwIfAborted();
  return result;
 } catch (error) {
  signal?.throwIfAborted();
  if (isAbortError(error)) throw error;
  throw credentialsError(provider, stage);
 }
}

function getActiveModel(ctx: unknown): ActiveModel {
 if (!isRecord(ctx)) {
  throw new Error("Missing active model: extension context is unavailable");
 }

 const context = ctx as ExtensionContext;
 let candidate: unknown;
 if (isRecord(context.models) && typeof context.models.current === "function") {
  try {
   candidate = context.models.current();
  } catch {
   throw new Error("Missing active model: models.current() failed");
  }
 }
 candidate ??= context.model;

 if (!isRecord(candidate)) {
  throw new Error("Missing active model: neither models.current() nor model provided one");
 }
 return candidate as ActiveModel;
}

function getRegistry(ctx: ExtensionContext, provider: string): ModelRegistry {
 if (!isRecord(ctx.modelRegistry)) {
  throw credentialsError(provider, "model registry is unavailable");
 }
 return ctx.modelRegistry as ModelRegistry;
}

// Pi returns { auth: { apiKey, key, headers, baseUrl }, source, env }; other hosts return the fields flat.
function readProviderAuthFields(auth: ProviderAuth): ProviderAuth {
 return isRecord(auth.auth) ? (auth.auth as ProviderAuth) : auth;
}

/**
 * Pick the responses-capable model to search through when the active chat model is unusable.
 *
 * The active model wins when it already speaks `openai-responses` — even if its provider differs
 * from the one owning `gpt-6-luna` — so the search keeps riding the credentials the user has
 * configured for chat. Otherwise the host catalog is scanned: candidates with auth configured
 * first (getAvailable), then everything known (getAll) if needed. Within each catalog,
 * prefer the exact `gpt-6-luna` entry, then the active model's provider, then `openai`.
 */
function pickResponsesModel(
 activeModel: ActiveModel,
 context: ExtensionContext,
 reason: string,
): ActiveModel {
 const registry = context.modelRegistry as ModelRegistry | undefined;
 const activeProvider = nonemptyString(activeModel.provider);
 const available = pickFromCatalog(registry?.getAvailable?.(), activeProvider);
 if (available) return available;
 const known = pickFromCatalog(registry?.getAll?.(), activeProvider);
 if (known) return known;

 throw new Error(
  `No usable openai-responses model: active model ${JSON.stringify(String(activeModel.id ?? ""))} ${reason}`,
 );
}

function pickFromCatalog(list: unknown, activeProvider: string | undefined): ActiveModel | undefined {
 if (!Array.isArray(list)) return undefined;
 let best: ActiveModel | undefined;
 let bestRank = 0;
 for (const candidate of list) {
  if (!isRecord(candidate) || nonemptyString(candidate.api) !== "openai-responses") continue;
  if (candidate.id === SEARCH_MODEL_ID) return candidate;
  const rank = activeProvider && candidate.provider === activeProvider ? 3 : candidate.provider === "openai" ? 2 : 1;
  if (rank > bestRank) {
   best = candidate;
   bestRank = rank;
  }
 }
 return best;
}

export async function resolveSearchProvider(
 ctx: unknown,
 signal?: AbortSignal,
): Promise<SearchProvider> {
 signal?.throwIfAborted();
 const context = ctx as ExtensionContext;

 const activeModel = getActiveModel(ctx);
 const activeApi = nonemptyString(activeModel.api);
 let model: ActiveModel;
 if (activeApi === "openai-responses") {
  model = activeModel;
 } else {
  model = pickResponsesModel(
   activeModel,
   context,
   activeApi
    ? `uses API ${JSON.stringify(activeApi)}`
    : "has no API identifier",
  );
 }

 const modelId = nonemptyString(model.id);
 if (!modelId) {
  throw new Error("Missing search model id: codex_search requires a nonempty model id");
 }
 const providerId = nonemptyString(model.provider);
 if (!providerId) {
  throw new Error("Missing search model provider: codex_search requires a nonempty provider id");
 }

 const registry = getRegistry(context, providerId);
 let baseUrl = nonemptyString(model.baseUrl);
 let apiKey: string | undefined;
 const headers: Record<string, string> = Object.create(null);
 const { getApiKeyAndHeaders, getApiKey, getProviderAuth, resolveModelHeaders } = registry;
 const hasCombinedResolver = typeof getApiKeyAndHeaders === "function";
 const hasProviderResolver = typeof getProviderAuth === "function";

 // Pi's model-level resolver includes configured model headers. OMP's legacy
 // facade only includes provider-level headers, so resolve its model chain below.
 if (typeof resolveModelHeaders !== "function") {
  applyHeaders(headers, model.headers, "search model");
 }
 if (hasCombinedResolver) {
  const result = await resolveCredentials(providerId, "getApiKeyAndHeaders", signal, () =>
   getApiKeyAndHeaders.call(registry, model),
  );
  if (!isRecord(result) || typeof result.ok !== "boolean") {
   throw credentialsError(providerId, "getApiKeyAndHeaders returned an invalid result");
  }
  if (!result.ok) {
   throw credentialsError(providerId, "getApiKeyAndHeaders returned an unsuccessful result");
  }
  apiKey = nonemptyString(result.apiKey) ?? nonemptyString(result.key);
  applyHeaders(headers, result.headers, "resolved provider auth");
  baseUrl = nonemptyString(result.baseUrl) ?? baseUrl;
 } else if (hasProviderResolver) {
  const auth = await resolveCredentials(providerId, "getProviderAuth", signal, () =>
   getProviderAuth.call(registry, providerId),
  );
  if (auth !== undefined && !isRecord(auth)) {
   throw credentialsError(providerId, "getProviderAuth returned an invalid result");
  }
  if (auth) {
   const fields = readProviderAuthFields(auth);
   apiKey = nonemptyString(fields.apiKey) ?? nonemptyString(fields.key);
   applyHeaders(headers, fields.headers, "resolved provider auth");
   baseUrl = nonemptyString(fields.baseUrl) ?? baseUrl;
  }
 } else if (typeof getApiKey !== "function") {
  throw credentialsError(providerId, "no supported credential resolver");
 }

 if (!apiKey && typeof getApiKey === "function" && (hasCombinedResolver || !hasProviderResolver)) {
  apiKey = nonemptyString(
   await resolveCredentials(providerId, "getApiKey", signal, () =>
    getApiKey.call(registry, model, undefined, { signal }),
   ),
  );
 }
 if (typeof resolveModelHeaders === "function") {
  applyHeaders(
   headers,
   await resolveCredentials(providerId, "resolveModelHeaders", signal, () =>
    resolveModelHeaders.call(registry, model, signal),
   ),
   "resolved model",
  );
  // OMP reports an explicitly keyless provider with this sentinel.
  if (apiKey === "N/A") apiKey = undefined;
 }

 if (!baseUrl) {
  throw new Error(
   `Missing base URL for provider ${JSON.stringify(providerId)} and model ${JSON.stringify(modelId)}`,
  );
 }

 return {
  provider: providerId,
  model: SEARCH_MODEL_ID,
  baseUrl,
  apiKey,
  headers,
 };
}
