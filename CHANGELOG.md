# @strutvane/redis

## 0.2.6

### Patch Changes

- 40e22b8: The npm package now includes CHANGELOG.md, so the upgrade steps for each version can be read in `node_modules` and on npmjs.com (strutvane-tooling#25).

## 0.2.5

### Patch Changes

- 73ab1fd: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.3.0 || ^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.2.4

### Patch Changes

- 6d7eabe: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.3.0 || ^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.

## 0.2.3

### Patch Changes

- 1ace7f0: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.3.0 || ^0.4.0 || ^0.5.0 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.2.2

### Patch Changes

- The provider now adds the English message catalog (`REDIS_MESSAGES_EN`) to the app at boot, so a `redis_unavailable` or `lock_timeout` problem has its friendly detail ("The server is busy. Please try again in a moment.") instead of a title only. The cause (host, port, server reply) still stays in the log.

## 0.2.1

### Patch Changes

- Works with `@strutvane/framework` 0.5: the peer dependency and `strutvane.compat` now accept `^0.5.0` as well, so the 0.5 CLI installs the package (`node strut add redis`, or `npm install @strutvane/redis` then `node strut install:redis`). The tests now run against framework 0.5.0. No code changes.

## 0.2.0

### Minor Changes

- 6ff2796: **Works with `@strutvane/framework` 0.3 and 0.4.** The peer dependency and `strutvane.compat` are now `^0.3.0 || ^0.4.0`. The 0.2 releases declared `^0.2.0-next.0`, which npm and the CLI (exit 7, `incompatible_package`) refuse in a 0.3 or 0.4 app.
  
  - **Cache stores:** the provider now registers the `redis` cache driver in the framework's `CacheDriverRegistryToken` and builds the cache manager with the framework's own `createCacheManager`. Before, it replaced the manager with its own copy, which on framework 0.3 broke the framework's `database` store (`cache_database_unavailable`, even with a database configured, as in the skeleton's `config/cache.ts`) and dropped cache drivers other packages registered. A `redis` store still exists without being named in `config/cache.ts`, and Redis stores still have their `area` checked at boot.
  - **`max_value_bytes`** (framework 0.3) is accepted on a Redis store; the framework enforces it. Other unknown keys (such as `prune_odds`) are still refused with `invalid_cache_config`.
  - New exports: `redisCacheDriver()`, `prepareRedisCacheConfig()`, `REDIS_CACHE_DRIVER`. `createRedisCacheManager()` takes optional `drivers` and `connection`.
  - Not yet: `Cache.lock()` on a Redis store (use `RedisLocksToken`), and a driver for the framework's 0.3 queues (the experimental `@strutvane/redis/queue` is unchanged).
- 6357d64: First implementation of `@strutvane/redis` (Redis and Valkey for Strutvane apps):
  
  - `RedisConnection` over `@redis/client`: lazy, fails fast with the 503 `redis_unavailable` problem while the server is down (circuit breaker, no offline queue), TLS always verified, ACL users, graceful shutdown, `health()`.
  - `RedisCacheStore` implementing the framework's `CacheStore` (atomic `add`/`increment`), plus `many`, `putMany`, `forever`, `decrement`, `remember`, `flexible` and `forTenant`; `createRedisCacheManager` adds `driver: 'redis'` stores to `config/cache.ts`.
  - `RedisLocks`: owner tokens, Lua compare-and-delete release and extend, `block` with `lock_timeout`, `restore` across processes.
  - `RedisRateLimiter`: atomic fixed and sliding windows on the server clock.
  - `RedisSessionStore` (hashed ids, bounded size), `RedisIdempotencyStore`, `RedisUsedSignatureStore`.
  - `KeySpace`: per-app and per-tenant prefixes with validated tenant ids and literal flush patterns.
  - `RedisServiceProvider` and the installer (`config/redis.ts`, `.env` keys, `bootstrap/providers.ts`, `config/index.ts`).
  - Experimental `QueueDriver` interface and `RedisQueueDriver` (`@strutvane/redis/queue`).
- f557d58: **Minor, not patch, because the default key prefix changes what an upgraded app reads and writes.**
  
  - **Key prefix:** the default is now `<app>:<environment>:` (the `APP_NAME` and `APP_ENV` slugs, such as `my_blog:production:`); it was `<app>:`. A custom `REDIS_PREFIX` must be exactly two parts, each ending with `:` (`blog:production:`), so no app's prefix is the start of another's and one app's flush never touches another's keys. In production, an app without `APP_NAME` stops boot with `invalid_redis_config` instead of using the shared `strutvane:` prefix. After upgrading, the app no longer sees its old keys: caches refill, users stored in Redis sessions sign in once more, and locks, rate-limit counters and idempotency records start over (README, "Upgrading").
  - **Production, Redis on another machine:** boot stops with `invalid_redis_config` unless TLS is chosen explicitly (`REDIS_TLS=true` or `rediss://`, or `REDIS_TLS=false` to accept plain text on purpose) and a password is set (or `REDIS_ALLOW_NO_PASSWORD=true`). Loopback is recognised in every spelling (`::1`, `0:0:0:0:0:0:0:1`, `[::1]`, `127.0.0.0/8`, `::ffff:127.x.y.z`).
  - **Cache stores** may not use the package's own key areas (`session`, `idempotency`, `lock`, `rate`, `queue`, `signature`) as their `area`.
  - **Queue (experimental):** an entry that is not a job is moved to `<queue>:failed` and `pop` goes on with the next one.
  - `RedisCacheStore.many()` returns an object without a prototype; a failed background refresh logs a digest of the key, not the key.

## 0.2.0-next.1

### Minor Changes

- f557d58: **Minor, not patch, because the default key prefix changes what an upgraded app reads and writes.**
  
  - **Key prefix:** the default is now `<app>:<environment>:` (the `APP_NAME` and `APP_ENV` slugs, such as `my_blog:production:`); it was `<app>:`. A custom `REDIS_PREFIX` must be exactly two parts, each ending with `:` (`blog:production:`), so no app's prefix is the start of another's and one app's flush never touches another's keys. In production, an app without `APP_NAME` stops boot with `invalid_redis_config` instead of using the shared `strutvane:` prefix. After upgrading, the app no longer sees its old keys: caches refill, users stored in Redis sessions sign in once more, and locks, rate-limit counters and idempotency records start over (README, "Upgrading").
  - **Production, Redis on another machine:** boot stops with `invalid_redis_config` unless TLS is chosen explicitly (`REDIS_TLS=true` or `rediss://`, or `REDIS_TLS=false` to accept plain text on purpose) and a password is set (or `REDIS_ALLOW_NO_PASSWORD=true`). Loopback is recognised in every spelling (`::1`, `0:0:0:0:0:0:0:1`, `[::1]`, `127.0.0.0/8`, `::ffff:127.x.y.z`).
  - **Cache stores** may not use the package's own key areas (`session`, `idempotency`, `lock`, `rate`, `queue`, `signature`) as their `area`.
  - **Queue (experimental):** an entry that is not a job is moved to `<queue>:failed` and `pop` goes on with the next one.
  - `RedisCacheStore.many()` returns an object without a prototype; a failed background refresh logs a digest of the key, not the key.

## 0.2.0-next.0

### Minor Changes

- First implementation of `@strutvane/redis` (Redis and Valkey for Strutvane apps):
  
  - `RedisConnection` over `@redis/client`: lazy, fails fast with the 503 `redis_unavailable` problem while the server is down (circuit breaker, no offline queue), TLS always verified, ACL users, graceful shutdown, `health()`.
  - `RedisCacheStore` implementing the framework's `CacheStore` (atomic `add`/`increment`), plus `many`, `putMany`, `forever`, `decrement`, `remember`, `flexible` and `forTenant`; `createRedisCacheManager` adds `driver: 'redis'` stores to `config/cache.ts`.
  - `RedisLocks`: owner tokens, Lua compare-and-delete release and extend, `block` with `lock_timeout`, `restore` across processes.
  - `RedisRateLimiter`: atomic fixed and sliding windows on the server clock.
  - `RedisSessionStore` (hashed ids, bounded size), `RedisIdempotencyStore`, `RedisUsedSignatureStore`.
  - `KeySpace`: per-app and per-tenant prefixes with validated tenant ids and literal flush patterns.
  - `RedisServiceProvider` and the installer (`config/redis.ts`, `.env` keys, `bootstrap/providers.ts`, `config/index.ts`).
  - Experimental `QueueDriver` interface and `RedisQueueDriver` (`@strutvane/redis/queue`).
