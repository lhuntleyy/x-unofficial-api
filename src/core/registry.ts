import type { GraphQLOperationName, GraphQLOperationSpec } from "../types/graphql.ts";
import {
  ALL_FEATURES,
  DEFAULT_FIELD_TOGGLES,
  DEFAULT_OPERATIONS,
  buildFeaturesForGroup,
} from "./constants.ts";

export interface SyncResult {
  updatedOps: number;
  updatedFeatures: number;
  source: "x_bundle" | "api_json";
  scannedBundles: number;
  syncedAt: string;
}

const SYNC_COOLDOWN_MS = 5 * 60_000;
const QUERY_ID_RE = /^[A-Za-z0-9_-]{10,45}$/;

export class EndpointRegistry {
  private readonly ops: Map<GraphQLOperationName, GraphQLOperationSpec>;
  private readonly exactFeatures: Map<GraphQLOperationName, Record<string, boolean>> = new Map();
  private readonly globalFeatures: Record<string, boolean>;
  private lastSyncAt = 0;

  constructor(
    queryIdOverrides: Partial<Record<GraphQLOperationName, string>> = {},
    featureOverrides: Record<string, boolean> = {},
  ) {
    this.ops = new Map(
      (Object.entries(DEFAULT_OPERATIONS) as [GraphQLOperationName, GraphQLOperationSpec][]).map(
        ([k, v]) => [k, { ...v }],
      ),
    );
    this.globalFeatures = { ...ALL_FEATURES, ...featureOverrides };
    this.overrideQueryIds(queryIdOverrides);
  }

  getOperation(name: GraphQLOperationName): GraphQLOperationSpec {
    const spec = this.ops.get(name);
    if (!spec) {
      throw new Error(`Unknown GraphQL operation: ${name}`);
    }
    return spec;
  }

  getAllOperations(): Record<GraphQLOperationName, GraphQLOperationSpec> {
    const out = {} as Record<GraphQLOperationName, GraphQLOperationSpec>;
    for (const [k, v] of this.ops.entries()) {
      out[k] = { ...v };
    }
    return out;
  }

  getFeatures(
    name: GraphQLOperationName,
    extraFeatures?: Record<string, boolean>,
  ): Record<string, boolean> | null {
    const spec = this.getOperation(name);
    const exact = this.exactFeatures.get(name);
    if (!exact && spec.featureGroup === "none" && !extraFeatures) {
      return null;
    }
    const base = exact ? { ...exact } : buildFeaturesForGroup(spec.featureGroup, this.globalFeatures);
    if (extraFeatures) {
      Object.assign(base, extraFeatures);
    }
    return Object.keys(base).length > 0 ? base : null;
  }

  getFieldToggles(
    name: GraphQLOperationName,
    override?: Record<string, boolean>,
  ): Record<string, boolean> | null {
    const spec = this.getOperation(name);
    const keys = spec.fieldToggleKeys;
    if ((!keys || keys.length === 0) && !override) {
      return null;
    }
    const out: Record<string, boolean> = {};
    if (keys) {
      for (const k of keys) {
        out[k] = DEFAULT_FIELD_TOGGLES[k] ?? false;
      }
    }
    if (override) {
      Object.assign(out, override);
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  setQueryId(name: GraphQLOperationName, queryId: string): void {
    const spec = this.ops.get(name);
    if (!spec) return;
    if (QUERY_ID_RE.test(queryId)) {
      this.ops.set(name, { ...spec, queryId });
    }
  }

  overrideQueryIds(overrides: Partial<Record<GraphQLOperationName, string>>): void {
    for (const [k, qid] of Object.entries(overrides) as [GraphQLOperationName, string | undefined][]) {
      if (qid) this.setQueryId(k, qid);
    }
  }

  overrideFeatures(overrides: Record<string, boolean>): void {
    Object.assign(this.globalFeatures, overrides);
    for (const map of this.exactFeatures.values()) {
      for (const [k, v] of Object.entries(overrides)) {
        if (k in map) map[k] = v;
      }
    }
  }

  /** Optional offline import from a local JSON object containing `{ graphql: { [op]: { url, method, features } } }`. */
  syncFromApiJson(raw: unknown): SyncResult {
    let updatedOps = 0;
    let updatedFeatures = 0;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const root = raw as Record<string, unknown>;
      const gql = root.graphql;
      if (gql && typeof gql === "object" && !Array.isArray(gql)) {
        const gqlMap = gql as Record<string, unknown>;
        for (const [name, spec] of this.ops.entries()) {
          const entry = gqlMap[name];
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
          const e = entry as Record<string, unknown>;
          const url = typeof e.url === "string" ? e.url : "";
          const qid = url.match(/\/graphql\/([A-Za-z0-9_-]{10,45})\//)?.[1];
          const method = e.method === "POST" || e.method === "GET" ? e.method : spec.method;
          if (qid && (qid !== spec.queryId || method !== spec.method)) {
            this.ops.set(name, { ...spec, queryId: qid, method });
            updatedOps++;
          }
          const feat = e.features;
          if (feat && typeof feat === "object" && !Array.isArray(feat)) {
            const parsed: Record<string, boolean> = {};
            for (const [fk, fv] of Object.entries(feat as Record<string, unknown>)) {
              if (typeof fv === "boolean") {
                parsed[fk] = fv;
                if (this.globalFeatures[fk] !== fv) {
                  this.globalFeatures[fk] = fv;
                  updatedFeatures++;
                }
              }
            }
            if (Object.keys(parsed).length > 0) {
              this.exactFeatures.set(name, parsed);
            }
          }
        }
      }
    }
    return {
      updatedOps,
      updatedFeatures,
      source: "api_json",
      scannedBundles: 0,
      syncedAt: new Date().toISOString(),
    };
  }

  /**
   * Parse GraphQL queryIds directly from X's own JS bundles.
   * Supports BOTH:
   *  - Legacy responsive-web: `queryId:"...",operationName:"..."`
   *  - Dec 2026 x-web Relay: `params:{id:`...`,metadata:{},name:`...`}`
   */
  syncFromBundle(jsText: string): SyncResult {
    let updatedOps = 0;

    const legacyRe = /queryId:["'`]([A-Za-z0-9_-]{10,45})["'`][^}]{0,80}operationName:["'`]([A-Za-z0-9_]+)["'`]/g;
    for (const m of jsText.matchAll(legacyRe)) {
      const qid = m[1];
      const name = m[2] as GraphQLOperationName | undefined;
      if (!qid || !name) continue;
      const spec = this.ops.get(name);
      if (spec && spec.queryId !== qid) {
        this.ops.set(name, { ...spec, queryId: qid });
        updatedOps++;
      }
    }

    const relayRe = /params:\{id:["'`]([A-Za-z0-9_-]{10,45})["'`],metadata:\{[^}]*\},name:["'`]([A-Za-z0-9_]+)["'`]/g;
    for (const m of jsText.matchAll(relayRe)) {
      const qid = m[1];
      const name = m[2] as GraphQLOperationName | undefined;
      if (!qid || !name) continue;
      const spec = this.ops.get(name);
      if (spec && spec.queryId !== qid) {
        this.ops.set(name, { ...spec, queryId: qid });
        updatedOps++;
      }
    }

    return {
      updatedOps,
      updatedFeatures: 0,
      source: "x_bundle",
      scannedBundles: 1,
      syncedAt: new Date().toISOString(),
    };
  }

  /** Alias kept for clarity when scanning legacy main.*.js bundles. */
  syncFromMainBundle(jsText: string): SyncResult {
    return this.syncFromBundle(jsText);
  }

  /**
   * 100% self-contained sync directly from X's own live web bundles (`x.com` + `abs.twimg.com`).
   * Zero dependency on external GitHub repositories or third-party services.
   */
  async syncFromX(
    fetchText: (url: string) => Promise<string>,
    homeUrl = "https://x.com/",
    force = false,
  ): Promise<SyncResult | null> {
    const now = Date.now();
    if (!force && now - this.lastSyncAt < SYNC_COOLDOWN_MS) {
      return null;
    }
    this.lastSyncAt = now;

    const html = await fetchText(homeUrl);
    const urls = new Set<string>();
    let updatedOps = 0;
    let scannedBundles = 0;

    // 1. Legacy responsive-web main bundle(s)
    for (const m of html.matchAll(
      /https:\/\/abs\.twimg\.com\/responsive-web\/client-web(?:-legacy)?\/main\.[0-9a-f]+a\.js/g,
    )) {
      urls.add(m[0]);
    }

    // 2. x-web entry-client & preloaded asset bundles
    for (const m of html.matchAll(
      /https:\/\/abs\.twimg\.com\/x-web\/x-web\/(?:entry-client-[a-z0-9-]+\.js|assets\/[a-z0-9-]+\.js)/g,
    )) {
      urls.add(m[0]);
    }

    // 3. Fetch discovered bundles (also follow startup-dynamic if entry-client is present)
    const queue = [...urls];
    const visited = new Set<string>();
    const MAX_BUNDLES = 25;

    while (queue.length > 0 && scannedBundles < MAX_BUNDLES) {
      const url = queue.shift();
      if (!url || visited.has(url)) continue;
      visited.add(url);
      let js = "";
      try {
        js = await fetchText(url);
      } catch {
        continue;
      }
      scannedBundles++;
      const res = this.syncFromBundle(js);
      updatedOps += res.updatedOps;

      if (url.includes("entry-client-")) {
        const dyn = js.match(/assets\/startup-dynamic-[a-z0-9-]+\.js/)?.[0];
        if (dyn) queue.push(new URL(`./${dyn}`, url).toString());
        const core = js.match(/assets\/startup-[a-f0-9]+\.js/)?.[0];
        if (core) queue.push(new URL(`./${core}`, url).toString());
      }
    }

    return {
      updatedOps,
      updatedFeatures: 0,
      source: "x_bundle",
      scannedBundles,
      syncedAt: new Date().toISOString(),
    };
  }
}
