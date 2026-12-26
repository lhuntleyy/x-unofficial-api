import { XHttpEngine } from "./core/http.ts";
import { EndpointRegistry, type SyncResult } from "./core/registry.ts";
import { XApiError } from "./core/errors.ts";
import { AccountService } from "./services/account.ts";
import { AuthService } from "./services/auth.ts";
import { DiscoveryService } from "./services/discovery.ts";
import { DMService } from "./services/dm.ts";
import { ListService } from "./services/lists.ts";
import { MediaService } from "./services/media.ts";
import { OnboardingService } from "./services/onboarding.ts";
import { SearchService } from "./services/search.ts";
import { TimelineService } from "./services/timelines.ts";
import { TweetService } from "./services/tweets.ts";
import { UserService } from "./services/users.ts";
import type {
  AccountRuntimeStatus,
  ExportedAccountCookies,
  RateLimitState,
  XAccountCredentials,
  XClientOptions,
} from "./types/common.ts";

export class XClient {
  readonly registry: EndpointRegistry;
  readonly http: XHttpEngine;
  readonly onboarding: OnboardingService;
  readonly auth: AuthService;
  readonly account: AccountService;
  readonly search: SearchService;
  readonly users: UserService;
  readonly tweets: TweetService;
  readonly timelines: TimelineService;
  readonly lists: ListService;
  readonly discovery: DiscoveryService;
  readonly dm: DMService;
  readonly media: MediaService;

  constructor(opts: XClientOptions = {}) {
    this.registry = new EndpointRegistry(opts.queryIds, opts.features);
    this.http = new XHttpEngine(opts, this.registry);
    this.onboarding = new OnboardingService(this.http);
    this.auth = new AuthService(this.http, this.onboarding);
    this.search = new SearchService(this.http);
    this.users = new UserService(this.http);
    this.account = new AccountService(this.http, this.users, this.onboarding);
    this.tweets = new TweetService(this.http, this.search);
    this.timelines = new TimelineService(this.http);
    this.lists = new ListService(this.http);
    this.discovery = new DiscoveryService(this.http);
    this.dm = new DMService(this.http, this.users);
    this.media = new MediaService(this.http);
  }

  static fromEnv(env: Record<string, string | undefined> = process.env): XClient {
    const accountsJson = env.X_ACCOUNTS_JSON?.trim();
    let accounts: XAccountCredentials[] | undefined;
    if (accountsJson) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(accountsJson);
      } catch {
        throw new XApiError("INVALID_INPUT", "X_ACCOUNTS_JSON must be valid JSON array");
      }
      if (!Array.isArray(parsed)) {
        throw new XApiError("INVALID_INPUT", "X_ACCOUNTS_JSON must be a JSON array");
      }
      accounts = parsed.map((item, i) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          throw new XApiError("INVALID_INPUT", `Invalid account entry at index ${i}`);
        }
        const rec = item as Record<string, unknown>;
        return {
          label: typeof rec.label === "string" ? rec.label : `account-${i + 1}`,
          authToken: typeof rec.authToken === "string" ? rec.authToken : "",
          ct0: typeof rec.ct0 === "string" ? rec.ct0 : "",
          proxy: typeof rec.proxy === "string" ? rec.proxy : undefined,
          userId: typeof rec.userId === "string" ? rec.userId : undefined,
        };
      });
    }

    const autoSyncEndpoints = env.X_AUTO_SYNC_ENDPOINTS?.toLowerCase() === "true";
    const parseNonNegInt = (val: string | undefined): number | undefined => {
      if (!val || val.trim() === "") return undefined;
      const n = Number(val);
      return Number.isInteger(n) && n >= 0 ? n : undefined;
    };

    return new XClient({
      accounts,
      authToken: accounts ? undefined : env.X_AUTH_TOKEN?.trim() || undefined,
      ct0: accounts ? undefined : env.X_CT0?.trim() || undefined,
      proxy: accounts ? undefined : env.X_PROXY?.trim() || undefined,
      autoSyncEndpoints,
      minRequestIntervalMs: parseNonNegInt(env.X_MIN_REQUEST_INTERVAL_MS),
      jitterMs: parseNonNegInt(env.X_JITTER_MS),
      retryBaseDelayMs: parseNonNegInt(env.X_RETRY_BASE_DELAY_MS),
    });
  }

  addAccount(creds: XAccountCredentials): AccountRuntimeStatus {
    return this.http.addAccount(creds);
  }

  removeAccount(label: string): boolean {
    return this.http.removeAccount(label);
  }

  exportCookies(label?: string): ExportedAccountCookies {
    return this.http.exportCookies(label);
  }

  exportAllCookies(): ExportedAccountCookies[] {
    return this.http.exportAllCookies();
  }

  syncEndpoints(force = false): Promise<SyncResult | null> {
    return this.http.syncEndpoints(force);
  }

  getRateLimits(): Record<string, RateLimitState> {
    return this.http.getRateLimits();
  }

  getAccountStatuses(): AccountRuntimeStatus[] {
    return this.http.getAccountStatuses();
  }

  healthCheck(): {
    ok: boolean;
    accountCount: number;
    guestReady: boolean;
    selfContained: true;
    accounts: AccountRuntimeStatus[];
    operationCount: number;
  } {
    const accounts = this.getAccountStatuses();
    return {
      ok: true,
      accountCount: accounts.length,
      guestReady: true,
      selfContained: true,
      accounts,
      operationCount: Object.keys(this.registry.getAllOperations()).length,
    };
  }
}
