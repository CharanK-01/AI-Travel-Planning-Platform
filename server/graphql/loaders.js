const User = require('../models/User');

/**
 * High-performance, zero-dependency DataLoader implementation.
 * Eliminates the GraphQL N+1 problem by batching individual load requests
 * occurring within a single event loop tick into a single bulk database query,
 * and caching results per-request.
 */
class DataLoader {
  constructor(batchFn, options = {}) {
    if (typeof batchFn !== 'function') {
      throw new TypeError('DataLoader requires a batch loading function.');
    }
    this._batchFn = batchFn;
    this._cache = options.cache !== false ? new Map() : null;
    this._queue = [];
  }

  load(key) {
    if (key === null || key === undefined) {
      return Promise.resolve(null);
    }
    const stringKey = String(key);

    if (this._cache && this._cache.has(stringKey)) {
      return this._cache.get(stringKey);
    }

    const promise = new Promise((resolve, reject) => {
      this._queue.push({ key, stringKey, resolve, reject });
      if (this._queue.length === 1) {
        process.nextTick(() => this._dispatchQueue());
      }
    });

    if (this._cache) {
      this._cache.set(stringKey, promise);
    }

    return promise;
  }

  loadMany(keys) {
    if (!Array.isArray(keys)) {
      throw new TypeError('loadMany expects an array of keys.');
    }
    return Promise.all(keys.map((k) => this.load(k)));
  }

  async _dispatchQueue() {
    const queue = this._queue;
    this._queue = [];
    if (queue.length === 0) return;

    const keys = queue.map((item) => item.key);

    try {
      const values = await this._batchFn(keys);
      if (!Array.isArray(values) || values.length !== keys.length) {
        throw new TypeError(
          `DataLoader batch function returned ${values?.length} items for ${keys.length} keys.`
        );
      }

      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        const val = values[i];
        if (val instanceof Error) {
          item.reject(val);
        } else {
          item.resolve(val);
        }
      }
    } catch (error) {
      for (const item of queue) {
        item.reject(error);
      }
    }
  }

  clear(key) {
    if (this._cache && key) {
      this._cache.delete(String(key));
    }
    return this;
  }

  clearAll() {
    if (this._cache) {
      this._cache.clear();
    }
    return this;
  }
}

/**
 * Creates request-scoped DataLoaders.
 * Must be instantiated fresh inside Apollo Server's context per request
 * so caching is isolated between different incoming HTTP requests.
 */
function createLoaders() {
  return {
    userLoader: new DataLoader(async (userIds) => {
      // 1. Deduplicate IDs for minimal query payload
      const uniqueIds = Array.from(new Set(userIds.map((id) => String(id))));

      // 2. Single batch MongoDB query using $in
      const users = await User.find({ _id: { $in: uniqueIds } }).select('_id name email');

      // 3. Map records by String ID for O(1) lookup
      const userMap = new Map();
      for (const user of users) {
        userMap.set(String(user._id), {
          id: String(user._id),
          name: user.name,
          email: user.email,
        });
      }

      // 4. Return results in the EXACT order of the requested userIds array
      return userIds.map((id) => userMap.get(String(id)) || null);
    }),
  };
}

module.exports = {
  DataLoader,
  createLoaders,
};
