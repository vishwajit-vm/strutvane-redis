/**
 * The cache wiring on framework 0.3+: the provider registers the `redis` driver in the framework's
 * `CacheDriverRegistryToken` and binds the framework's own manager, so the framework's stores
 * (the `database` store on the app's connection, from the skeleton's `config/cache.ts`), limits
 * and other packages' drivers keep working next to Redis. No Redis server: stores are created on
 * first use and these tests never touch a Redis store's data.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  Application,
  CacheDriverRegistryToken,
  CacheManagerToken,
  type ConfigFiles,
  cacheTablesMigration,
  DatabaseCacheStore,
  DatabaseConnectionToken,
  defineConfig,
  isBootError,
  MemoryCacheStore,
  ServiceProvider,
} from '@strutvane/framework'
import { LoggerToken } from '@strutvane/framework/core'
import {
  Connection,
  replayInSandbox,
  runMigrations,
  sqliteDriver,
} from '@strutvane/framework/database'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { RedisCacheStore } from '../../src/cache-store.ts'
import { redisProvider } from '../../src/provider.ts'
import { MemoryLogger } from '../support/logger.ts'

const base = mkdtempSync(join(tmpdir(), 'strutvane-redis-provider-cache-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const connections: Connection[] = []
afterEach(async () => {
  for (const connection of connections.splice(0)) await connection.close().catch(() => undefined)
})

/** A provider from another package that adds its own cache driver (like `@strutvane/redis`). */
class OtherDriverProvider extends ServiceProvider {
  override register(app: Application): void {
    app
      .make(CacheDriverRegistryToken)
      .extend('other', (_config, context) => new MemoryCacheStore({ clock: context.clock }))
  }
}

function makeApp(
  cache: unknown,
  options: { readonly extra?: readonly (new () => ServiceProvider)[] } = {},
): Application {
  const config: ConfigFiles = {
    app: defineConfig(() => ({ name: 'Cache Test', env: 'testing' })),
    cache: defineConfig(() => cache as Record<string, unknown>),
  }
  const app = Application.configure({
    basePath: base,
    env: {
      APP_NAME: 'Cache Test',
      APP_ENV: 'testing',
      APP_KEY: `base64:${randomBytes(32).toString('base64')}`,
      APP_URL: 'http://localhost',
    },
  })
    .withConfig(config)
    .withProviders([redisProvider({ env: { REDIS_PORT: '1' } }), ...(options.extra ?? [])])
    .create()
  app.container.value(LoggerToken, new MemoryLogger())
  return app
}

/** A real in-memory SQLite connection with the framework's cache tables, migrated for real. */
async function sqliteWithCacheTables(): Promise<Connection> {
  const connection = new Connection(sqliteDriver(':memory:'))
  connections.push(connection)
  const dir = join(mkdtempSync(join(base, 'mig-')), 'database', 'migrations')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '2026_11_29_000000_create_cache_tables.ts'), cacheTablesMigration())
  await runMigrations(connection, await replayInSandbox(dir, { timeoutMs: 60_000 }))
  return connection
}

describe('RedisServiceProvider cache wiring (framework 0.3+)', () => {
  it('keeps the database store working on the app connection next to Redis', async () => {
    const app = makeApp({
      default: 'database',
      stores: {
        file: { driver: 'file', path: 'storage/framework/cache' },
        database: { driver: 'database' },
        memory: { driver: 'memory' },
      },
    })
    app.container.value(DatabaseConnectionToken, await sqliteWithCacheTables())
    await app.boot()
    const manager = app.make(CacheManagerToken)
    expect(manager.storeNames).toEqual(['database', 'file', 'memory', 'redis'])
    const store = manager.store()
    expect(store).toBeInstanceOf(DatabaseCacheStore)
    await store.put('greeting', { hello: 'world' }, 60)
    expect(await store.get('greeting')).toEqual({ hello: 'world' })
    expect(manager.store('redis')).toBeInstanceOf(RedisCacheStore)
    await app.shutdown()
  }, 60_000)

  it("serves other packages' drivers and registers redis for every manager", async () => {
    const app = makeApp(
      { default: 'shared', stores: { shared: { driver: 'other' }, reports: 'redis' } },
      { extra: [OtherDriverProvider] },
    )
    await app.boot()
    expect(app.make(CacheDriverRegistryToken).factories.has('redis')).toBe(true)
    const manager = app.make(CacheManagerToken)
    expect(manager.store()).toBeInstanceOf(MemoryCacheStore)
    expect(manager.store('reports')).toBeInstanceOf(RedisCacheStore)
    await app.shutdown()
  })

  it('accepts max_value_bytes on a Redis store (the framework enforces it)', async () => {
    const app = makeApp({
      default: 'redis',
      stores: { redis: { driver: 'redis', max_value_bytes: 4096 } },
    })
    await app.boot()
    expect(app.make(CacheManagerToken).store()).toBeInstanceOf(RedisCacheStore)
    await app.shutdown()
  })

  it('stops boot for a bad Redis store before any cache call (fail closed)', async () => {
    for (const store of [
      { driver: 'redis', area: 'session' },
      { driver: 'redis', prune_odds: 10 },
    ]) {
      const app = makeApp({ default: 'memory', stores: { bad: store } })
      const caught = await app.boot().catch((error: unknown) => error)
      expect(isBootError(caught), JSON.stringify(store)).toBe(true)
      expect((caught as { code: string }).code).toBe('invalid_cache_config')
    }
  })
})
