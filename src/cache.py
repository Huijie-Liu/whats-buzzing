"""TTL+LRU cache and sliding-window rate limiter."""

import json
import threading
import time
import urllib.request
from collections import OrderedDict


class TTLLRU:
    """Tiny TTL + LRU cache.  Evicts the oldest entry when full and drops
    expired entries on read.  Stored values may be anything — including
    empty strings — since ``None`` is reserved as the miss sentinel."""

    def __init__(self, ttl, maxsize):
        self.ttl = ttl
        self.maxsize = maxsize
        self._store: OrderedDict = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key, now):
        with self._lock:
            item = self._store.get(key)
            if item is None:
                return None
            ts, value = item
            if now - ts > self.ttl:
                del self._store[key]
                return None
            self._store.move_to_end(key)
            return value

    def set(self, key, value, now):
        with self._lock:
            self._store[key] = (now, value)
            self._store.move_to_end(key)
            while len(self._store) > self.maxsize:
                self._store.popitem(last=False)


class RateLimiter:
    """Sliding-window per-key limiter backed by an in-process dict.  Good
    enough to deter abuse on a single instance; state is not shared across
    serverless replicas.  Thread-safe via an internal lock so concurrent
    requests in the thread pool can't drop updates."""

    def __init__(self, max_calls, period):
        self.max_calls = max_calls
        self.period = period
        self._hits: dict = {}
        self._sweep_at = 0.0
        self._lock = threading.Lock()

    def allow(self, key, now=None):
        now = now if now is not None else time.time()
        with self._lock:
            hits = [t for t in self._hits.get(key, []) if now - t < self.period]
            blocked = len(hits) >= self.max_calls
            if not blocked:
                hits.append(now)
            self._hits[key] = hits
            # Sweep stale keys once per period so the dict can't grow unboundedly
            # under low-rate traffic from many distinct clients.
            if now >= self._sweep_at:
                self._hits = {
                    k: v for k, v in self._hits.items()
                    if v and now - v[-1] < self.period
                }
                self._sweep_at = now + self.period
            return not blocked


class RedisUnavailable(RuntimeError):
    pass


class RedisREST:
    """Redis commands over the Upstash REST API."""

    def __init__(self, url, token):
        self.url = url.rstrip("/")
        self.token = token

    def execute(self, *command):
        if not self.url.startswith("https://") or not self.token:
            raise RedisUnavailable("Redis REST configuration is incomplete")
        request = urllib.request.Request(
            self.url,
            data=json.dumps(command, ensure_ascii=False).encode("utf-8"),
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                data = json.loads(response.read(500_000))
            return data["result"]
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise RedisUnavailable("Redis REST request failed") from exc
