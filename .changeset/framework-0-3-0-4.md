---
"@strutvane/redis": minor
---

**Works with `@strutvane/framework` 0.3 and 0.4.** The peer dependency and `strutvane.compat` are now `^0.3.0 || ^0.4.0`. The 0.2 releases declared `^0.2.0-next.0`, which npm and the CLI (exit 7, `incompatible_package`) refuse in a 0.3 or 0.4 app.

- **Cache stores:** the provider now registers the `redis` cache driver in the framework's `CacheDriverRegistryToken` and builds the cache manager with the framework's own `createCacheManager`. Before, it replaced the manager with its own copy, which on framework 0.3 broke the framework's `database` store (`cache_database_unavailable`, even with a database configured, as in the skeleton's `config/cache.ts`) and dropped cache drivers other packages registered. A `redis` store still exists without being named in `config/cache.ts`, and Redis stores still have their `area` checked at boot.
- **`max_value_bytes`** (framework 0.3) is accepted on a Redis store; the framework enforces it. Other unknown keys (such as `prune_odds`) are still refused with `invalid_cache_config`.
- New exports: `redisCacheDriver()`, `prepareRedisCacheConfig()`, `REDIS_CACHE_DRIVER`. `createRedisCacheManager()` takes optional `drivers` and `connection`.
- Not yet: `Cache.lock()` on a Redis store (use `RedisLocksToken`), and a driver for the framework's 0.3 queues (the experimental `@strutvane/redis/queue` is unchanged).
