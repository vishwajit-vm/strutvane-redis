/**
 * The cache manager with Redis stores: the framework's own manager (`createCacheManager`, with
 * every built-in store: `memory`, `file` and `database`) plus the `redis` cache driver. The
 * provider registers the driver in the framework's `CacheDriverRegistryToken` and binds this
 * manager as `CacheManagerToken`, so `Cache`, `node strut cache:clear --store=redis` and (with
 * `CACHE_STORE=redis`) the `throttle` middleware all use Redis.
 *
 * ```ts
 * // config/cache.ts
 * stores: {
 *   file: { driver: 'file', path: 'storage/framework/cache' },
 *   database: { driver: 'database' },
 *   redis: { driver: 'redis' },                      // keys: <prefix>cache:…
 *   reports: { driver: 'redis', area: 'reports' },   // keys: <prefix>reports:…
 * }
 * ```
 *
 * **Why the framework's manager does the work:** since framework 0.3 the manager also builds
 * `database` stores (on the app's connection), checks `max_value_bytes` and the prune settings,
 * and knows the drivers other packages registered. Re-implementing it here dropped all of that
 * (a `database` store failed with `cache_database_unavailable`). This module only adds what Redis
 * needs on top:
 *
 * - a `redis` store always exists (like `memory` and `file`), so `CACHE_STORE=redis` works without
 *   editing `config/cache.ts`; an app can still repoint the name to another driver;
 * - each Redis store's `area` is checked when the app boots: a short lowercase name, and not one of
 *   the areas this package uses for itself (`session`, `lock`, `rate`, `idempotency`, `queue`,
 *   `signature`; see `areas.ts`), because `cache:clear` on such a store would wipe sessions or
 *   locks. A Redis store takes `driver`, `area` and `max_value_bytes`, nothing else.
 *
 * Stores are created on first use, so the connection opens only when a Redis store is used.
 *
 * @module
 */
import {
  BootError,
  type CacheDriverFactory,
  type CacheManager,
  type CacheManagerOptions,
  createCacheManager,
} from '@strutvane/framework'
import type { Logger } from '@strutvane/framework/contracts'
import type { Clock } from '@strutvane/framework/core'
import { RESERVED_AREAS } from './areas.ts'
import { RedisCacheStore } from './cache-store.ts'
import type { RedisDriver } from './driver.ts'
import type { KeySpace } from './keys.ts'

/** The cache driver name this package registers. */
export const REDIS_CACHE_DRIVER = 'redis'

/** The area of a Redis store that names none. */
const DEFAULT_AREA = 'cache'

/** The keys a Redis store entry may have (`max_value_bytes` is checked by the framework). */
const STORE_KEYS: ReadonlySet<string> = new Set(['driver', 'area', 'max_value_bytes'])

const AREA = /^[a-z][a-z0-9_-]{0,31}$/

/**
 * One Redis store in `config/cache.ts`.
 *
 * @example
 * const store: RedisCacheStoreConfig = { driver: 'redis', area: 'reports' }
 */
export interface RedisCacheStoreConfig {
  readonly driver: 'redis'
  /** The key area after the app prefix. Default `cache`. Not one of the reserved areas (`RESERVED_AREAS`). */
  readonly area?: string
  /** The largest value `Cache` stores here, in bytes (the framework's limit; default 1 MiB). */
  readonly max_value_bytes?: number
}

/**
 * What {@link redisCacheDriver} needs.
 *
 * @example
 * redisCacheDriver({ driver: () => redis, root: KeySpace.root('blog:prod:') })
 */
export interface RedisCacheDriverOptions {
  /** The shared connection (resolved on first use of a Redis store). */
  readonly driver: () => RedisDriver
  /** The app's root key space (`REDIS_PREFIX`). */
  readonly root: KeySpace
  readonly logger?: Logger
}

/**
 * What {@link createRedisCacheManager} needs.
 *
 * @example
 * createRedisCacheManager({ basePath, clock, config: app.config('cache'), driver: () => redis, root })
 */
export interface RedisCacheManagerOptions extends RedisCacheDriverOptions {
  readonly basePath: string
  readonly clock: Clock
  /** The `cache` config tree (unchecked). */
  readonly config?: unknown
  /**
   * The cache drivers registered in the app (`CacheDriverRegistry.factories`). The `redis` driver
   * is added when it is missing.
   */
  readonly drivers?: CacheManagerOptions['drivers']
  /** The app's database connection, for `database` stores (resolved on first use). */
  readonly connection?: CacheManagerOptions['connection']
}

/**
 * The `config/cache.ts` tree as the framework's manager should see it, after the Redis checks.
 *
 * @example
 * const { config, defaultIsRedis } = prepareRedisCacheConfig({ default: 'redis' })
 */
export interface PreparedCacheConfig {
  /** The config with the implicit `redis` store added when the app defines no store of that name. */
  readonly config: { readonly default?: string; readonly stores: Record<string, unknown> }
  /** Is the default store a Redis store? */
  readonly defaultIsRedis: boolean
}

/**
 * The `redis` cache driver for the framework's `CacheDriverRegistry`: builds a
 * {@link RedisCacheStore} under the store's `area` (default `cache`).
 *
 * @example
 * app.make(CacheDriverRegistryToken).extend('redis', redisCacheDriver({ driver, root }))
 */
export function redisCacheDriver(options: RedisCacheDriverOptions): CacheDriverFactory {
  return (config, context) => {
    // Checked again here: another manager (or a test) may call the factory without the boot check.
    const area = redisAreaOf(context.store, config)
    return new RedisCacheStore({
      driver: options.driver(),
      space: options.root.area(area),
      ...(options.logger === undefined ? {} : { logger: options.logger }),
    })
  }
}

/**
 * Check the Redis parts of the `cache` config tree and add the implicit `redis` store. Throws a
 * `BootError` (`invalid_cache_config`) for a shape the framework would refuse too, a bad `area`,
 * a reserved area, or an unknown key on a Redis store. Everything else (other drivers, the
 * default store's name, limits) is the framework manager's to check.
 *
 * @example
 * prepareRedisCacheConfig(undefined).config // { stores: { redis: { driver: 'redis' } } }
 */
export function prepareRedisCacheConfig(value: unknown): PreparedCacheConfig {
  if (value === undefined || value === null)
    return { config: { stores: { redis: { driver: REDIS_CACHE_DRIVER } } }, defaultIsRedis: false }
  if (typeof value !== 'object' || Array.isArray(value))
    throw invalid('config/cache.ts must export an object such as { default, stores }.')
  const record = value as Record<string, unknown>
  const name = record['default']
  if (name !== undefined && typeof name !== 'string')
    throw invalid('cache.default must be a store name.')
  const raw = record['stores'] ?? {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw invalid('cache.stores must map store names to { driver }.')
  const stores: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
  for (const [store, entry] of Object.entries(stores))
    if (driverOf(entry) === REDIS_CACHE_DRIVER) redisAreaOf(store, entry)
  if (!Object.hasOwn(stores, 'redis')) stores['redis'] = { driver: REDIS_CACHE_DRIVER }
  const defaultStore = name ?? 'memory'
  return {
    config: { ...(name === undefined ? {} : { default: name }), stores },
    defaultIsRedis:
      Object.hasOwn(stores, defaultStore) && driverOf(stores[defaultStore]) === REDIS_CACHE_DRIVER,
  }
}

/**
 * Build the cache manager with Redis stores: the framework's manager over the prepared config,
 * with the `redis` driver added to the app's drivers.
 *
 * @example
 * const cache = createRedisCacheManager(options)
 * await cache.store('redis').put('k', 1, 60)
 */
export function createRedisCacheManager(options: RedisCacheManagerOptions): CacheManager {
  const { config } = prepareRedisCacheConfig(options.config)
  const drivers = new Map(options.drivers ?? [])
  if (!drivers.has(REDIS_CACHE_DRIVER)) drivers.set(REDIS_CACHE_DRIVER, redisCacheDriver(options))
  return createCacheManager({
    basePath: options.basePath,
    clock: options.clock,
    config,
    drivers,
    ...(options.connection === undefined ? {} : { connection: options.connection }),
  })
}

/** A store entry's driver: `{ driver }`, or just the driver's name (the framework accepts both). */
function driverOf(entry: unknown): unknown {
  return typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'driver') : entry
}

/** The area of the Redis store `store`, checked (a `BootError` names the fix). */
function redisAreaOf(store: string, entry: unknown): string {
  const options: object = typeof entry === 'object' && entry !== null ? entry : {}
  const area: unknown = Reflect.get(options, 'area') ?? DEFAULT_AREA
  if (typeof area !== 'string' || !AREA.test(area))
    throw invalid(
      `cache.stores.${store}.area must be a short lowercase name (letters, digits, _ and -, starting with a letter).`,
    )
  if (RESERVED_AREAS.has(area))
    throw invalid(
      `cache.stores.${store}.area "${area}" is used by Redis sessions, locks, rate limits, idempotency, queues or signatures; choose another name (reserved: ${[...RESERVED_AREAS].join(', ')}).`,
    )
  for (const key of Object.keys(options))
    if (!STORE_KEYS.has(key))
      throw invalid(
        `cache.stores.${store} has an unknown key "${key}" (a redis store takes driver, area and max_value_bytes).`,
      )
  return area
}

function invalid(message: string): BootError {
  return new BootError(
    'invalid_cache_config',
    message,
    "Example: stores: { redis: { driver: 'redis' }, file: { driver: 'file' } } and CACHE_STORE=redis in .env.",
  )
}
