/**
 * `RedisServiceProvider`: wires Redis into a Strutvane app. The installer adds it to
 * `bootstrap/providers.ts`; nothing else is needed.
 *
 * **What it binds** (in `register()`, so it wins over the framework's defaults):
 * - `RedisConnectionToken`: one lazily opened connection for the whole app (closed on shutdown);
 * - `RedisKeySpaceToken`, `RedisLocksToken`, `RedisRateLimiterToken`;
 * - the `redis` cache driver, in the framework's `CacheDriverRegistryToken`, so any store in
 *   `config/cache.ts` can say `{ driver: 'redis' }`;
 * - `CacheManagerToken`: the framework's own manager (`memory`, `file`, `database` and every
 *   registered driver) plus an implicit `redis` store. With `CACHE_STORE=redis`, `Cache` and the
 *   `throttle` middleware count in Redis, so limits hold across every server;
 * - `SessionStoreToken`: the Redis session store, when `SESSION_DRIVER=redis`;
 * - `IdempotencyStoreToken`: the Redis idempotency store, when the default cache store is a Redis
 *   store (the app has declared Redis its shared state; a memory store would let a retry that
 *   reaches another server run twice).
 *
 * **Fails closed at boot:** a bad `REDIS_*` value stops the app (`invalid_redis_config`). It does
 * not connect at boot: commands that never touch Redis keep working while it is down, and a
 * request that needs it gets a 503 `redis_unavailable` (see `connection.ts`).
 *
 * In production it warns (once, in the log) about a plain-text connection to a non-local host
 * and about a server without a password.
 *
 * @module
 */
import {
  type Application,
  CacheDriverRegistryToken,
  CacheManagerToken,
  DatabaseConnectionToken,
  IdempotencyStoreToken,
  ServiceProvider,
  SessionStoreToken,
} from '@strutvane/framework'
import type { Logger } from '@strutvane/framework/contracts'
import {
  ClockToken,
  defineMessages,
  ErrorRegistryToken,
  LoggerToken,
} from '@strutvane/framework/core'
import { INTERNAL_AREAS } from './areas.ts'
import {
  createRedisCacheManager,
  prepareRedisCacheConfig,
  REDIS_CACHE_DRIVER,
  redisCacheDriver,
} from './cache-manager.ts'
import { describeSettings, type RedisSettings, resolveRedisSettings } from './config.ts'
import { RedisConnection } from './connection.ts'
import { loadRedisEnv } from './env.ts'
import { PACKAGE_NAME, REDIS_ERRORS, REDIS_MESSAGES_EN } from './errors.ts'
import { RedisIdempotencyStore } from './idempotency-store.ts'
import { KeySpace } from './keys.ts'
import { lazyLogger } from './lazy-logger.ts'
import { RedisLocks } from './lock.ts'
import { isLoopbackHost } from './loopback.ts'
import { RedisRateLimiter } from './rate-limiter.ts'
import { RedisSessionStore } from './session-store.ts'
import {
  RedisConnectionToken,
  RedisKeySpaceToken,
  RedisLocksToken,
  RedisRateLimiterToken,
} from './tokens.ts'

/**
 * Options for {@link redisProvider} (tests and unusual setups; apps normally list the plain
 * {@link RedisServiceProvider}).
 *
 * @example
 * redisProvider({ env: { REDIS_URL: 'redis://127.0.0.1:6380' } })
 */
export interface RedisProviderOptions {
  /** The environment to read `REDIS_*` from. Default: `<app>/.env` under `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Passed to the connection: how long shutdown waits for pending replies. Default 2000 ms. */
  readonly closeTimeoutMs?: number
}

/**
 * The Redis service provider.
 *
 * @example
 * // bootstrap/providers.ts
 * import { RedisServiceProvider } from '@strutvane/redis/provider'
 * const providers: readonly AnyProvider[] = [AppServiceProvider, RedisServiceProvider]
 */
export class RedisServiceProvider extends ServiceProvider {
  readonly #options: RedisProviderOptions
  #connection: RedisConnection | undefined
  #settings: RedisSettings | undefined

  constructor(options: RedisProviderOptions = {}) {
    super()
    this.#options = options
  }

  override register(app: Application): void {
    const config = app.configRepository
    const read = (path: string): unknown => (config.has(path) ? config.get(path) : undefined)
    const env = this.#options.env ?? loadRedisEnv(app.basePath)
    const appName = read('app.name')
    // `app.environment` is only readable after boot; the config tree holds the same value.
    const environment = read('app.env')
    const settings = resolveRedisSettings({
      config: read('redis') ?? read('database.redis'),
      env,
      ...(typeof appName === 'string' ? { appName } : {}),
      ...(typeof environment === 'string' && environment !== '' ? { environment } : {}),
    })
    this.#settings = settings
    const root = KeySpace.root(settings.prefix)
    const container = app.container
    const logger = (): Logger => container.make(LoggerToken).child({ component: 'redis' })
    const connection = (): RedisConnection => {
      this.#connection ??= new RedisConnection(settings, {
        logger: logger(),
        ...(this.#options.closeTimeoutMs === undefined
          ? {}
          : { closeTimeoutMs: this.#options.closeTimeoutMs }),
      })
      return this.#connection
    }

    container.singleton(RedisConnectionToken, connection)
    container.value(RedisKeySpaceToken, root)
    container.singleton(
      RedisLocksToken,
      () => new RedisLocks({ driver: connection(), space: root.area(INTERNAL_AREAS.lock) }),
    )
    container.singleton(
      RedisRateLimiterToken,
      () => new RedisRateLimiter({ driver: connection(), space: root.area(INTERNAL_AREAS.rate) }),
    )

    const cacheConfig = read('cache')
    // Checked now, so a bad Redis store stops the boot (fail closed), not the first cache call.
    const { defaultIsRedis } = prepareRedisCacheConfig(cacheConfig)
    const drivers = app.make(CacheDriverRegistryToken)
    drivers.extend(
      REDIS_CACHE_DRIVER,
      redisCacheDriver({ driver: connection, root, logger: lazyLogger(logger) }),
    )
    container.singleton(CacheManagerToken, () => {
      // Like the framework's own binding: no driver may be added once the manager exists.
      drivers.seal()
      return createRedisCacheManager({
        basePath: app.basePath,
        clock: { now: () => app.make(ClockToken).now() },
        config: cacheConfig,
        driver: connection,
        root,
        logger: lazyLogger(logger),
        drivers: drivers.factories,
        // The app's connection, looked up (and so opened) only when a `database` store is used.
        connection: () => app.make(DatabaseConnectionToken),
      })
    })

    if (read('session.driver') === 'redis') {
      const lifetimeMinutes = read('session.lifetime')
      container.singleton(
        SessionStoreToken,
        () =>
          new RedisSessionStore({
            driver: connection(),
            space: root.area(INTERNAL_AREAS.session),
            ...(typeof lifetimeMinutes === 'number'
              ? { lifetimeSeconds: lifetimeMinutes * 60 }
              : {}),
          }),
      )
    }

    if (defaultIsRedis)
      container.singleton(
        IdempotencyStoreToken,
        () =>
          new RedisIdempotencyStore({
            driver: connection(),
            space: root.area(INTERNAL_AREAS.idempotency),
          }),
      )
  }

  override boot(app: Application): void {
    const registry = app.make(ErrorRegistryToken)
    for (const definition of REDIS_ERRORS)
      if (registry.get(definition.code) === undefined) registry.register(definition)
    // The client-facing title and detail of each code. Registering the codes alone gave a
    // problem with a title and no detail. `addMessages` is looked up at run time because older
    // framework lines lack it.
    const addMessages: unknown = Reflect.get(app, 'addMessages')
    if (typeof addMessages === 'function')
      Reflect.apply(addMessages, app, [defineMessages('en', { ...REDIS_MESSAGES_EN })])
    const settings = this.#settings
    if (settings === undefined || app.environment !== 'production') return
    const logger = app.make(LoggerToken).child({ component: 'redis' })
    if (!settings.tls && !isLoopbackHost(settings.host))
      logger.warn('redis.plaintext', {
        ...describeSettings(settings),
        hint: 'Use rediss:// or REDIS_TLS=true for a Redis server on another machine.',
      })
    if (settings.password === undefined)
      logger.warn('redis.no_password', {
        ...describeSettings(settings),
        hint: 'Set REDIS_PASSWORD (and an ACL user with REDIS_USERNAME) in production.',
      })
  }

  override async shutdown(): Promise<void> {
    await this.#connection?.close()
  }
}

/**
 * A provider class with fixed options (for `bootstrap/providers.ts`, which lists classes).
 *
 * @example
 * const providers = [AppServiceProvider, redisProvider({ closeTimeoutMs: 5000 })]
 */
export function redisProvider(options: RedisProviderOptions): new () => RedisServiceProvider {
  return class ConfiguredRedisServiceProvider extends RedisServiceProvider {
    constructor() {
      super(options)
    }
  }
}

/** The package name, as `node strut doctor` shows it. */
export const name: string = PACKAGE_NAME
